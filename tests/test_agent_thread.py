import tempfile
import unittest
from html import unescape
from pathlib import Path
from unittest.mock import Mock, patch

from src import agent_task_runner as runner, markdowns as db


class ThreadTest(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.multiple(db, DB_PATH=Path(tmp) / 'test.db', _schema_ready=False))
        self.worker = runner.AgentTaskRunner()
        self.enterContext(patch.object(runner.AgentTaskRunner, '_instance', self.worker))
        self.enterContext(patch('src.slack_client.get_bot_token', return_value='fake'))
        self.post = self.enterContext(patch('requests.post'))
        self.parent = Mock()
        self.parent.json.return_value = {'ok': True, 'ts': '1700000000.000007'}
        self.reply = Mock()
        self.reply.json.return_value = {'ok': True, 'ts': '1700000001.000008'}
        self.post.side_effect = [self.parent, self.reply]
        self.md = db.create_markdown('Private note', 'old')
        self.task = db.create_agent_task('Zoo check', self.md.id, 'C12345678', 1, 'once',
                                         'U12345678', run_at='2020-01-01T00:00:00Z')

    def payloads(self):
        return [call.kwargs['json'] for call in self.post.call_args_list]

    def test_multiple_targets_one_reply(self):
        ids = ['U12345678', 'W87654321', 'U12345679', 'U12345680', 'U12345681']
        self.assertEqual(db.get_agent_task(self.task.id).slack_user_ids, ids[:1])
        db.update_agent_task(self.task.id, self.task.title, self.md.id, self.task.channel,
                             1, 'once', run_at=self.task.run_at, slack_user_ids=ids + [' u12345678 '])
        saved = db.get_agent_task(self.task.id)
        self.assertEqual(saved.slack_user_ids, ids)
        self.assertEqual(saved.slack_user_id, ids[0])
        self.assertEqual(saved.run_at, self.task.run_at)
        db.update_markdown(self.md.id, 'Private note', '<@U99999999>')
        runner.run_agent_task(saved.id)
        parent, reply = self.payloads()
        self.assertEqual(parent['text'], 'Initiating Zoo check')
        self.assertEqual(reply['thread_ts'], '1700000000.000007')
        header = ' '.join(f'<@{uid}>' for uid in ids)
        self.assertEqual(reply['blocks'][0]['text']['text'], header)
        self.assertEqual(reply['text'], header + '\n&lt;@U99999999&gt;')

    def test_manual(self):
        body = 'New\n\n``` <@U87654321> <!here> <!channel> <!everyone> @channel & <@U12345678>'
        db.update_markdown(self.md.id, 'Private note', body)
        runner.send_agent_task_message_now(self.task.id)
        parent, reply = self.payloads()
        self.assertEqual(parent['text'], 'Initiating Zoo check')
        self.assertNotIn('thread_ts', parent)
        self.assertEqual(parent['channel'], 'C12345678')
        self.assertEqual(reply['channel'], parent['channel'])
        self.assertEqual(reply['thread_ts'], '1700000000.000007')
        self.assertEqual(unescape(reply['text']), '<@U12345678>\n' + body)
        self.assertEqual(reply['text'].count('<'), 1)
        self.assertFalse(reply['link_names'])
        self.assertEqual(reply['blocks'][1]['text'], {'type': 'plain_text', 'text': body, 'emoji': False})
        self.assertTrue(db.get_agent_task(self.task.id).last_run_at)
        with self.assertRaises(runner.ChannelCooldownError):
            runner.run_agent_task(self.task.id)

    def test_retry_after_rejection(self):
        rejected = Mock()
        rejected.json.return_value = {'ok': False, 'error': 'not_in_channel'}
        self.post.side_effect = [self.parent, rejected, self.reply]
        with self.assertRaisesRegex(RuntimeError, '1700000000.000007.*not_in_channel'):
            runner.run_agent_task(self.task.id)
        self.assertIsNone(db.get_agent_task(self.task.id).last_run_at)
        self.worker._channel_last_send.clear()
        db.update_markdown(self.md.id, 'Private note', 'edited')
        runner.run_agent_task(self.task.id)
        self.assertEqual(len(self.payloads()), 3)
        self.assertEqual(self.payloads()[-1]['thread_ts'], '1700000000.000007')
        self.assertEqual(self.payloads()[-1]['text'], '<@U12345678>\nedited')

    def test_missing_parent_timestamp(self):
        self.parent.json.return_value = {'ok': True}
        for _ in range(2):
            self.worker._channel_last_send.clear()
            with self.assertRaisesRegex(RuntimeError, 'parent'):
                runner.run_agent_task(self.task.id)
        self.assertEqual(self.post.call_count, 1)

    def test_unknown_reply_not_replayed(self):
        self.post.side_effect = [self.parent, TimeoutError()]
        for _ in range(2):
            self.worker._channel_last_send.clear()
            with self.assertRaisesRegex(RuntimeError, '1700000000.000007'):
                runner.run_agent_task(self.task.id)
        self.assertEqual(self.post.call_count, 2)
        self.assertIsNone(db.get_agent_task(self.task.id).last_run_at)

    def test_long(self):
        body = ('<@U87654321> & 🐘\n' * 3000) + 'done'
        db.update_markdown(self.md.id, 'Private note', body)
        self.post.side_effect = [self.parent] + [self.reply] * 20
        runner.run_agent_task(self.task.id)
        replies = self.payloads()[1:]
        self.assertGreater(len(replies), 1)
        self.assertEqual(''.join(b['text']['text'] for r in replies for b in r['blocks']
                                 if b['text']['type'] == 'plain_text'), body)
        for r in replies:
            self.assertEqual(r['thread_ts'], '1700000000.000007')
            self.assertLess(len(r['text'].encode('utf-16-le')), 80000)
            self.assertTrue(all(len(b['text']['text']) <= 3000 for b in r['blocks']))
            self.assertEqual(r['text'].count('<'), int(r is replies[-1]))
        self.assertIn('<@U12345678>', replies[-1]['text'])

    def test_rate_limit_resume(self):
        from requests import HTTPError
        limited = Mock(status_code=429)
        limited.raise_for_status.side_effect = HTTPError(response=limited)
        self.post.side_effect = [self.parent, limited, self.reply]
        with self.assertRaisesRegex(RuntimeError, 'rejected'):
            runner.run_agent_task(self.task.id)
        self.worker._channel_last_send.clear()
        runner.run_agent_task(self.task.id)
        self.assertEqual(self.payloads()[-1]['thread_ts'], '1700000000.000007')

    def test_too_long(self):
        db.update_markdown(self.md.id, 'Private note', '&' * 200000)
        with self.assertRaisesRegex(ValueError, '20 Slack replies'):
            runner.run_agent_task(self.task.id)
        self.post.assert_not_called()

    def test_scheduled(self):
        self.worker._tick()
        self.worker._tick()
        self.assertEqual(len(self.payloads()), 2)
        self.assertEqual(self.payloads()[1]['text'], '<@U12345678>\nold')
        self.assertEqual(db.get_agent_task(self.task.id).schedule_mode, 'manual')
