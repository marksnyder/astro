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
        self.assertCountEqual(response.json(), expected)
        self.assertLessEqual(len(queries), 6)
        self.assertNotRegex(' '.join(queries).lower(), r'\*|\b(body|source|data|columns|search_text|table_rows)\b')
