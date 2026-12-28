import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from fastmcp import Client
from src import dashboard, markdowns


class ColumnActionTest(unittest.IsolatedAsyncioTestCase):
    def test_upgrade(self):
        import sqlite3
        from importlib import import_module
        with sqlite3.connect(':memory:') as db:
            import_module('src.migrations.058_dashboard_column_actions').up(db)
            original = (1, 2, 'Analyze', '#3794ff', 'C12345678', 'U12345678', 'WorkStack', 'rev')
            db.execute('INSERT INTO dashboard_column_actions VALUES (?,?,?,?,?,?,?,?)', original)
            upgrade = import_module('src.migrations.059_multiple_column_actions').up
            upgrade(db)
            upgrade(db)
            self.assertEqual(db.execute('SELECT universe_id, column_index, label, color, channel, '
                                        'slack_user_id, prefix, revision, sort_order FROM dashboard_column_actions').fetchall(),
                             [(*original, 0)])

    async def test_manual_only(self):
        from src.agent_task_runner import AgentTaskRunner

        with patch.object(AgentTaskRunner, '_instance', AgentTaskRunner()), tempfile.TemporaryDirectory() as tmp, patch.multiple(
            markdowns, DB_PATH=Path(tmp) / 'test.db', _schema_ready=False
        ), patch('src.slack_client.send_messages') as send:
            from src.api import app
            from src.mcp_server import mcp

            api = TestClient(app)
            md = markdowns.create_markdown('Draft', 'old')
            link = dashboard.create_dashboard_markdown_link(1, md.id, 2)
            scope = dict(universe_id=1, column_index=2)
            config = dict(label='Check', color='#227755', channel='C12345678',
                          slack_user_id='U12345678', prefix='Review this')
            url = f'/api/dashboard/markdown-links/{link.id}/action'
            async with Client(mcp) as client:
                tools = {t.name for t in await client.list_tools() if 'column_action' in t.name}
                self.assertIn('list_dashboard_column_actions', tools)
                await client.call_tool('set_dashboard_column_action', {**scope, **config})
                result = await client.call_tool('get_dashboard_column_action', scope)
                self.assertEqual(result.data['label'], 'Check')
                action = api.get('/api/dashboard/column-actions?universe_id=1').json()['2']
                payload = {**scope, 'revision': action['revision']}
                second = dict(label='Analyze', color='#3794ff', channel='C87654321',
                              slack_user_id='U87654321', prefix='Analyze this')
                added = (await client.call_tool('set_dashboard_column_action',
                         {**scope, **second, 'append': True})).data
                settings = '/api/dashboard/column-actions/2?universe_id=1'
                self.assertEqual(api.delete(settings).status_code, 400)
                self.assertEqual(api.put(settings, json=config).status_code, 400)
                edited = api.put(settings + f"&action_id={added['action_id']}&position=0", json=second).json()
                self.assertEqual(edited['action_id'], added['action_id'])
                ordered = (await client.call_tool('list_dashboard_column_actions', scope)).data
                self.assertEqual([a['label'] for a in ordered], ['Analyze', 'Check'])
                markdowns.update_markdown(md.id, 'Draft', 'current')
                for wrong in [dict(universe_id=2), dict(column_index=1), dict(revision='stale')]:
                    self.assertEqual(api.post(url, json={**payload, **wrong}).status_code, 409)
                send.assert_not_called()
                self.assertEqual(api.post(url, json=payload).status_code, 200)
                send.assert_called_once()
                self.assertEqual(send.call_args.args[0], config['channel'])
                self.assertEqual(send.call_args.kwargs['mention_user_id'], config['slack_user_id'])
                text = '\n'.join(send.call_args.args[1])
                self.assertTrue(text.startswith('Review this'))
                for value in ['current', 'universe_id=1', 'column_index=2', f'markdown_id={md.id}', f'link_id={link.id}']:
                    self.assertIn(value, text)
                click = {**scope, 'action_id': edited['action_id'], 'revision': edited['revision']}
                self.assertEqual(api.post(url, json={**click, 'revision': action['revision']}).status_code, 409)
                self.assertEqual(api.post(url, json=click).status_code, 200)
                self.assertEqual(send.call_count, 2)
                self.assertEqual(send.call_args.args[0], second['channel'])
                self.assertEqual(send.call_args.kwargs['mention_user_id'], second['slack_user_id'])
                text = '\n'.join(send.call_args.args[1])
                self.assertTrue(text.startswith('Analyze this'))
                self.assertIn(f"action_id={edited['action_id']}", text)
                self.assertIn('current', text)
                await client.call_tool('clear_dashboard_column_action', {**scope, 'action_id': action['action_id']})
                self.assertEqual(api.post(url, json=payload).status_code, 409)
                remaining = api.get('/api/dashboard/column-actions?universe_id=1&multiple=true').json()
                self.assertEqual(remaining['2'], [edited])
                await client.call_tool('clear_dashboard_column_action', scope)
                self.assertEqual(send.call_count, 2)
                self.assertEqual(dashboard.get_dashboard_markdown_link(1, link.id), link)
