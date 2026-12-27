import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from fastmcp import Client
from src import dashboard, markdowns


class ColumnActionTest(unittest.IsolatedAsyncioTestCase):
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
                self.assertEqual(tools, {f'{verb}_dashboard_column_action' for verb in ('get', 'set', 'clear')})
                await client.call_tool('set_dashboard_column_action', {**scope, **config})
                result = await client.call_tool('get_dashboard_column_action', scope)
                self.assertEqual(result.data['label'], 'Check')
                action = api.get('/api/dashboard/column-actions?universe_id=1').json()['2']
                payload = {**scope, 'revision': action['revision']}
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
                await client.call_tool('clear_dashboard_column_action', scope)
                self.assertEqual(api.post(url, json=payload).status_code, 409)
                send.assert_called_once()
                self.assertEqual(dashboard.get_dashboard_markdown_link(1, link.id), link)
