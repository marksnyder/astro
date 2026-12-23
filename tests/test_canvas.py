import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from src import markdowns as db
from src.api import app


class CanvasTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.enterContext(patch.multiple(db, DB_PATH=Path(tmp.name) / 'astro.db', _schema_ready=False))
        self.uid = db.create_universe('Work').id
        self.url = f'/api/canvas?universe_id={self.uid}'
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def post(self, action, **fields):
        response = self.client.post(self.url, json=dict(action=action, **fields))
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_custom_widget_is_scoped_and_independent(self):
        dashboard = f'/api/dashboard/widgets?universe_id={self.uid}'
        before = self.client.get(dashboard).json()
        self.post('upsert', tag='widget-A', title='Plan', body='**now**', visible=False)
        state = self.post('upsert', tag='widget-A', title='Later')
        self.assertEqual(state['widgets'][2:], [dict(tag='widget-A', title='Later', body='**now**',
                                                    visible=False, builtin=False)])
        self.assertFalse(state['initialized'])
        self.assertEqual(self.client.get(self.url).json(), state)
        self.assertEqual(len(self.client.get('/api/canvas?universe_id=1').json()['widgets']), 2)
        self.assertEqual(self.client.get(dashboard).json(), before)

    def test_extended_palette(self):
        for color in 'graphite coral amber lime emerald cyan indigo violet rose'.split():
            state = self.post('upsert', tag='palette', bg_color=color)
            self.assertEqual(state['widgets'][-1]['bg_color'], color)

    def test_widget_palette(self):
        self.post('upsert', tag='news', bg_color='blue', create_only=True)
        for fields in (dict(bg_color='bad'), dict(create_only=True, body='duplicate')):
            self.assertEqual(self.client.post(self.url, json=dict(action='upsert', tag='news', **fields)).status_code, 422)
        self.assertEqual(self.post('upsert', tag='news', body='changed')['widgets'][-1]['bg_color'], 'blue')
        self.assertIsNone(self.post('upsert', tag='news', bg_color='default')['widgets'][-1].get('bg_color'))

    def test_invalid_custom_tags(self):
        for tag in ('', ' ', '123', 'uncategorized', 'stars', 'views', 'changes', ' bad'):
            with self.subTest(tag=tag):
                self.assertEqual(self.client.post(self.url, json=dict(action='upsert', tag=tag)).status_code, 422)

    def test_visibility(self):
        self.post('upsert', tag='widget-B')
        self.post('visibility', tag='views', visible=False)
        state = self.post('visibility', tag='widget-B', visible=False)
        self.assertEqual([w['visible'] for w in state['widgets']], [False, True, False])
        self.assertFalse(state['initialized'])
        self.assertTrue(self.post('visibility', tag='views', visible=True)['widgets'][0]['visible'])

    def test_move_and_remove(self):
        self.post('upsert', tag='widget-X')
        point = dict(x=-1.25, y=0)
        for tag in ['42', 'views', 'uncategorized', 'widget-X']:
            state = self.post('move', tag=tag, **point)
            self.assertTrue(state['initialized'])
            self.assertEqual(state['positions'][tag], point)
        state = self.post('remove', tag='widget-X')
        self.assertEqual(len(state['widgets']), 2)
        self.assertEqual(state['positions'], dict.fromkeys(['42', 'views', 'uncategorized'], point))
        self.assertEqual(self.client.get(self.url).json(), state)

    def test_legacy_import_once(self):
        positions = dict(stars=dict(x=1, y=2), uncategorized=dict(x=3, y=4))
        state = self.post('import', positions=positions)
        self.assertTrue(state['initialized'])
        self.assertEqual(state['positions'], {'uncategorized':positions['uncategorized']})
        self.assertEqual(self.post('import', positions={}), state)

    def test_reset_prevents_import(self):
        self.post('visibility', tag='views', visible=False)
        state = self.post('reset')
        self.assertTrue(state['initialized'])
        self.assertFalse(state['widgets'][0]['visible'])
        self.assertEqual(self.post('import', positions={'1': dict(x=2, y=4)}), state)
        self.post('move', tag='1', x=2, y=4)
        self.assertEqual(self.post('reset'), state)

    def test_bad_changes_are_atomic(self):
        initial = self.client.get(self.url).json()
        point = dict(x=2, y=3)
        for payload in [dict(action='move', tag='unknown', **point),
                        dict(action='move', tag='views', x=True, y=1),
                        dict(action='remove', tag='views'),
                        dict(action='visibility', tag='views', visible='false'),
                        dict(action='import', positions={'1': point, 'unknown': point})]:
            with self.subTest(payload=payload):
                self.assertEqual(self.client.post(self.url, json=payload).status_code, 422)
                self.assertEqual(self.client.get(self.url).json(), initial)

    def test_overflow_cannot_poison_saved_positions(self):
        response = self.client.post(self.url, headers={'content-type': 'application/json'},
                                    content='{"action":"move","tag":"stars","x":1e999,"y":0}')
        self.assertEqual(response.status_code, 422)
        self.assertFalse(self.client.get(self.url).json()['initialized'])

    def test_real_mcp_registration_and_scope(self):
        from fastmcp import Client
        from src.mcp_server import mcp

        async def exercise():
            async with Client(mcp) as client:
                names = {t.name for t in await client.list_tools()}
                required = {'list_canvas_widgets', 'upsert_canvas_widget', 'set_canvas_widget_visibility',
                            'remove_canvas_widget', 'move_canvas_item', 'reset_canvas_positions',
                            'import_canvas_positions'}
                self.assertFalse(required - names, required - names)

                async def call(name, **args):
                    result = await client.call_tool(name, {'universe_id': self.uid, **args})
                    return result.data

                tag = 'widget-MCP'
                await call('upsert_canvas_widget', tag=tag, body='hello', bg_color='red')
                await call('upsert_canvas_widget', tag=tag, title='Test')
                await call('set_canvas_widget_visibility', tag=tag, visible=False)
                await call('import_canvas_positions', positions={tag: dict(x=4, y=5)})
                state = await call('list_canvas_widgets')
                self.assertEqual(state, self.client.get(self.url).json())
                self.assertEqual(state['widgets'][-1]['bg_color'], 'red')
                self.assertFalse(state['widgets'][-1]['visible'])
                self.assertEqual(state['positions'][tag]['x'], 4)
                other = await call('list_canvas_widgets', universe_id=1)
                self.assertFalse(other['initialized'])
                self.assertEqual(len(other['widgets']), 2)
                moved = await call('move_canvas_item', tag=tag, x=0, y=1)
                self.assertEqual(moved['positions'][tag]['x'], 0)
                reset = await call('reset_canvas_positions')
                self.assertEqual(reset['positions'], {})
                removed = await call('remove_canvas_widget', tag=tag)
                self.assertEqual(len(removed['widgets']), 2)

        asyncio.run(exercise())

    def test_initial_canvas(self):
        builtins = [('views', 'Recently viewed'), ('changes', 'Recently modified')]
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), dict(positions={}, initialized=False, widgets=[
            dict(tag=tag, title=title, body='', visible=True, builtin=True) for tag, title in builtins
        ]))
        self.assertEqual(self.client.get('/api/canvas?universe_id=999').status_code, 404)
