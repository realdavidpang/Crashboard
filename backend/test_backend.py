import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from uuid import uuid4

SCRIPT = Path(__file__).with_name('crashboard_backend.py')
TASK_FIELDS = ('title', 'notes', 'due_date', 'jira', 'importance', 'links', 'completed')


class BackendTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / 'private-board'
        self.command = [sys.executable, '-I', str(SCRIPT), '--data-dir', str(self.root)]
        subprocess.run([*self.command, '--init'], check=True, capture_output=True)

    def call(self, payload):
        result = subprocess.run(self.command, input=json.dumps(payload), text=True, capture_output=True, check=True)
        return json.loads(result.stdout)

    def operation(self, kind, **fields):
        return dict(kind=kind, id=uuid4().hex, at='2026-01-01T00:00:00+00:00', **fields)

    def test_retry_conflict_and_field_merge(self):
        self.assertEqual(self.call({'operations': []})['tasks'], [])
        create = self.operation('create', task=uuid4().hex, changes={'title': 'Example task'})
        result = self.call({'operations': [create, create]})
        self.assertEqual(len(result['tasks']), 1)
        before = {key: result['tasks'][0][key] for key in TASK_FIELDS}
        common = {'task': create['task'], 'before': before}
        note = self.operation('patch', **common, changes={'notes': 'First client'})
        title = self.operation('patch', **common, changes={'title': 'Second client'})
        stale = self.operation('patch', **common, changes={'title': 'Conflicting title'})
        result = self.call({'operations': [note, title, stale]})
        self.assertEqual(result['accepted'], [note['id'], title['id']])
        self.assertEqual(result['problem']['id'], stale['id'])
        self.assertEqual(result['tasks'][0]['notes'], 'First client')
        self.assertEqual(result['tasks'][0]['title'], 'Second client')
        result = self.call({'operations': [{**stale, 'force': True}]})
        self.assertEqual(result['tasks'][0]['title'], 'Conflicting title')

    def test_initialization_and_optional_briefing(self):
        self.assertIsNone(self.call({'operations': []})['daily'])
        database = self.root / 'board.sqlite3'
        self.assertEqual(database.stat().st_mode & 0o777, 0o600)
        (self.root / 'briefing.json').write_text(json.dumps({'headlines': [{'title': 'Example headline'}]}))
        result = self.call({'operations': []})
        self.assertEqual(result['daily']['headlines'], [{'title': 'Example headline'}])
        subprocess.run([*self.command, '--init'], check=True, capture_output=True)
        self.assertEqual(self.call({'operations': []})['slots']['credits'], 5000)

    def test_invalid_briefing_does_not_block_sync(self):
        (self.root / 'briefing.json').write_text('{"stock":{"symbol":"EXAMPLE","price":1e999}}')
        create = self.operation('create', task=uuid4().hex, changes={'title': 'Example task'})
        result = self.call({'operations': [create]})
        self.assertIsNone(result['daily'])
        self.assertEqual(result['accepted'], [create['id']])

    def test_spin_retries_do_not_change_the_wallet_twice(self):
        request = {'route': '/api/slots/spin', 'body': {'spin_id': uuid4().hex, 'bet': 10}}
        first = self.call(request)
        self.assertEqual(first['spins'], 1)
        self.assertEqual(self.call(request), first)
        with sqlite3.connect(self.root / 'board.sqlite3') as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM demo_spins').fetchone()[0], 1)


if __name__ == '__main__':
    unittest.main()
