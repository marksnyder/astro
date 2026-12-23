import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from langchain_chroma import Chroma

from src import api, markdowns as db, store


class DocumentDeleteTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.multiple(db, DB_PATH=root / 'astro.db', _schema_ready=False))
        self.enterContext(patch.object(api, 'DOCUMENTS_DIR', root / 'documents'))
        self.enterContext(patch.object(store, 'PERSIST_DIR', root / 'chroma'))
        self.file = api.DOCUMENTS_DIR / 'archive' / 'a b.txt'
        self.file.parent.mkdir(parents=True)
        self.file.write_text('test')
        self.rel = self.file.relative_to(api.DOCUMENTS_DIR).as_posix()
        db.set_document_universe(self.rel, 1)
        self.client = TestClient(api.app, raise_server_exceptions=False)
        self.addCleanup(self.client.close)

    def remove(self, uid=1):
        return self.client.request('DELETE', '/api/explorer/delete', params={'universe_id': uid},
                                   json={'kind': 'document', 'item_id': self.rel})

    def assert_preserved(self):
        self.assertEqual(self.file.read_text(), 'test')
        self.assertIn(self.rel, db.get_universe_document_paths(1))

    def test_real_index_cleanup_without_embedding_model(self):
        collection = Chroma(collection_name=store.COLLECTION,
                            persist_directory=str(store.PERSIST_DIR))._collection
        collection.add(ids=['a', 'b', 'other'], embeddings=[[1., 0.]] * 3,
                       metadatas=[{'source': str(self.file)}] * 2 + [{'source': 'other'}])
        with patch.object(store, '_embeddings', side_effect=RuntimeError('offline')) as model:
            self.assertEqual(self.remove(2).status_code, 404)
            self.assert_preserved()
            response = self.remove()
            model.assert_not_called()
        self.assertEqual(response.json(), {'ok': True, 'chunks_removed': 2})
        self.assertEqual(collection.get(include=[])['ids'], ['other'])
        self.assertFalse(self.file.exists())
        self.assertNotIn(self.rel, db.get_universe_document_paths(1))

    def test_batch_failure_preserves_document_for_retry(self):
        with patch.object(store, 'get_vectorstore') as factory:
            vector = factory.return_value
            vector._client.get_max_batch_size.return_value = 2
            collection = vector._collection
            collection.get.return_value = {'ids': ['a', 'b', 'c']}
            collection.delete.side_effect = [None, RuntimeError('failed')]
            with self.assertLogs('src.api', level='ERROR'):
                self.assertEqual(self.remove().status_code, 500)
            self.assertEqual([c.kwargs['ids'] for c in collection.delete.call_args_list],
                             [['a', 'b'], ['c']])
            self.assert_preserved()

    def test_sibling_path_rejected_before_cleanup(self):
        sibling = api.DOCUMENTS_DIR.parent / 'documents-old'
        sibling.mkdir()
        other = sibling / 'other.txt'
        other.write_text('keep')
        with patch.object(api, 'delete_document_chunks') as cleanup:
            response = self.client.delete('/api/documents', params={'path': '../documents-old/other.txt'})
            self.assertEqual(response.status_code, 400)
            cleanup.assert_not_called()
        self.assertEqual(other.read_text(), 'keep')

    def test_unwritable_directory_stops_before_cleanup(self):
        self.file.parent.chmod(0o555)
        self.addCleanup(self.file.parent.chmod, 0o755)
        if os.access(self.file.parent, os.W_OK):
            self.skipTest('user can override directory permissions')
        with patch.object(api, 'delete_document_chunks', return_value=1) as cleanup:
            response = self.remove()
            self.assert_preserved()
            cleanup.assert_not_called()
            self.assertEqual(response.status_code, 403)

    def test_index_failure_keeps_file_and_metadata(self):
        with patch.object(api, 'delete_document_chunks', side_effect=RuntimeError('private')):
            response = self.remove()
        self.assert_preserved()
        self.assertEqual(response.status_code, 500)
        self.assertIn('index', response.json()['detail'])
        self.assertNotIn('private', response.text)

    def test_late_unlink_denial_keeps_metadata(self):
        with patch.object(api, 'delete_document_chunks', return_value=0), \
                patch.object(Path, 'unlink', side_effect=PermissionError):
            response = self.remove()
        self.assert_preserved()
        self.assertEqual(response.status_code, 403)
