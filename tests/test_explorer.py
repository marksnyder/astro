import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from src import markdowns as db, scripts
from src.api import app


class ExplorerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        storage = patch.multiple(db, DB_PATH=Path(tmp.name) / 'astro.db', _schema_ready=False)
        storage.start()
        self.addCleanup(storage.stop)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
    def test_only_empty_categories_can_be_removed_from_explorer(self):
        root = db.create_category('Root', universe_id=1)
        child = db.create_category('Child', parent_id=root.id, universe_id=1)
        def remove(cat, uid=1):
            return self.client.delete(f'/api/categories/{cat.id}?empty_only=true&universe_id={uid}').status_code
        self.assertEqual(remove(root), 409)
        self.assertEqual(remove(child, 2), 404)
        self.assertEqual(remove(child), 200)
        db.create_markdown('Keep', 'text', category_id=root.id, universe_id=1)
        self.assertEqual(remove(root), 409)


    def test_delete_rechecks_universe_and_kind(self):
        note = db.create_markdown('Keep', 'text', universe_id=1)
        def remove(uid, kind):
            return self.client.request('DELETE', f'/api/explorer/delete?universe_id={uid}',
                                       json=dict(kind=kind, item_id=str(note.id))).status_code
        self.assertEqual(remove(2, 'markdown'), 404)
        self.assertEqual(remove(1, 'unknown'), 404)
        self.assertIsNotNone(db.get_markdown(note.id))
        with patch('src.api.schedule_markdown_delete') as schedule:
            self.assertEqual(remove(1, 'markdown'), 200)
            schedule.assert_called_once_with(note.id)
        self.assertIsNone(db.get_markdown(note.id))

    def test_scoped_metadata_for_all_types_without_payload_reads(self):
        uid = db.create_universe('Work').id
        for universe_id in (1, uid):
            scope = dict(universe_id=universe_id)
            note = db.create_markdown('Note', 'private', **scope)
            script = scripts.create_script('Script', 'private', **scope)
            diagram = db.create_diagram('Diagram', **scope)
            table = db.create_table('Table', **scope)
            link = db.create_link('Site', 'https://example.org', **scope)
            path = f'{universe_id}/Guide.pdf'
            db.set_document_universe(path, universe_id)

        queries = []
        connect = db._get_conn

        def trace():
            conn = connect()
            conn.set_trace_callback(queries.append)
            return conn

        with patch.object(db, '_get_conn', side_effect=trace):
            response = self.client.get('/api/explorer', params={'universe_id': uid})
        self.assertEqual(response.status_code, 200)
        expected = [dict(type=kind, id=item.id, title=item.title, category_id=item.category_id,
                         updated_at=item.updated_at, **({'url': item.url} if kind == 'link' else {}))
                    for kind, item in [('markdown', note), ('script', script), ('diagram', diagram),
                                       ('table', table), ('link', link)]]
        expected.append(dict(type='document', id=path, title='Guide.pdf', name='Guide.pdf',
                             category_id=None, updated_at=None))
        self.assertCountEqual(response.json(), [dict(x, pinned=False) for x in expected])
        for item in expected:
            payload = dict(kind=item['type'], item_id=str(item['id']), pinned=True)
            self.assertEqual(self.client.put('/api/explorer/pin?universe_id=1', json=payload).status_code, 404)
            self.assertEqual(self.client.put(f'/api/explorer/pin?universe_id={uid}', json=payload).status_code, 200)
        self.assertTrue(all(x['pinned'] for x in self.client.get(f'/api/explorer?universe_id={uid}').json()))
        self.assertFalse(db.get_link(link.id).synced)
        payload['pinned'] = False
        self.assertEqual(self.client.put(f'/api/explorer/pin?universe_id={uid}', json=payload).status_code, 200)
        self.assertFalse(db.get_document_pinned(path))
        self.assertLessEqual(len(queries), 6)
        self.assertNotRegex(' '.join(queries).lower(), r'\*|\b(body|source|data|columns|search_text|table_rows)\b')
