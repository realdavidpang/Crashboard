"""Private Crashboard sync backend. Receives one JSON request over SSH."""
import argparse
from contextlib import closing
from datetime import date, datetime, timezone
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import sys
from urllib.parse import urlsplit

FIELDS = ('title', 'notes', 'due_date', 'jira', 'importance', 'links', 'completed')
DEFAULT_DATA_DIR = Path.home() / '.local/share/crashboard'
MAX_REQUEST_BYTES = 32 * 1024 * 1024
ID = re.compile(r'[a-f0-9]{32}')
IMPORTANCE = ('low', 'medium', 'high', 'critical')


SYMBOLS = ('seven', 'diamond', 'bell', 'cherry', 'grape', 'lemon')
PAYOUTS = {'seven': [5, 20, 100], 'diamond': [4, 15, 50], 'bell': [3, 10, 30],
           'cherry': [3, 8, 25], 'grape': [2, 6, 20], 'lemon': [2, 5, 15]}
BETS = (10, 25, 50, 100)
INITIAL_GRID = [['cherry', 'seven', 'lemon'], ['bell', 'seven', 'grape'], ['lemon', 'seven', 'cherry'],
                ['grape', 'bell', 'cherry'], ['diamond', 'cherry', 'seven']]


class Conflict(Exception):
    pass


def decode(row):
    task = dict(row)
    task['links'] = json.loads(task['links'])
    task['completed'] = bool(task['completed'])
    return task


def task_values(values):
    if set(values) - set(FIELDS):
        raise ValueError('Unexpected task fields.')
    for key, limit in [('title', 200), ('notes', 20000), ('due_date', 10), ('jira', 2000)]:
        if key in values and (not isinstance(values[key], str) or len(values[key]) > limit):
            raise ValueError(f'Invalid {key}.')
    if 'title' in values and not values['title'].strip():
        raise ValueError('A task title is required.')
    due = values.get('due_date')
    if due and date.fromisoformat(due).isoformat() != due:
        raise ValueError('Choose a valid due date.')
    jira = values.get('jira')
    if jira and not (re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*-\d+', jira) or valid_url(jira)):
        raise ValueError('Use a JIRA issue key or an http(s) URL.')
    if values.get('importance', 'low') not in IMPORTANCE:
        raise ValueError('Choose a valid importance.')
    if 'completed' in values and type(values['completed']) is not bool:
        raise ValueError('Invalid completion state.')
    links = values.get('links', [])
    if not isinstance(links, list) or len(links) > 20:
        raise ValueError('Provide up to 20 context links.')
    for link in links:
        if (not isinstance(link, dict) or set(link) != {'url', 'label'}
                or not valid_url(link['url']) or len(link['url']) > 2048
                or not isinstance(link['label'], str) or len(link['label']) > 120):
            raise ValueError('Provide valid context links.')
    return {key: values[key] for key in FIELDS if key in values}


def valid_url(value):
    if not isinstance(value, str) or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in value):
        return False
    parts = urlsplit(value)
    return parts.scheme in ('http', 'https') and bool(parts.hostname)


def write_task(db, task_id, current, changes, at):
    old = current or dict(title='', notes='', due_date='', jira='', importance='low', links=[],
                          completed=False, created_at=at, completed_at=None)
    values = {**old, **changes, 'id': task_id, 'updated_at': datetime.now(timezone.utc).isoformat()}
    if not values['title'].strip():
        raise ValueError('A task title is required.')
    if not current or values['completed'] != old['completed']:
        values['priority_order'] = db.execute('SELECT COALESCE(MAX(priority_order), -1) + 1 FROM tasks WHERE completed=?',
                                               (values['completed'],)).fetchone()[0]
    if values['completed'] != old['completed']:
        values['completed_at'] = at if values['completed'] else None
    db.execute('''INSERT INTO tasks
        (id, title, notes, due_date, jira, importance, links, completed, created_at, updated_at, completed_at, priority_order)
        VALUES (:id, :title, :notes, :due_date, :jira, :importance, :links, :completed, :created_at, :updated_at, :completed_at, :priority_order)
        ON CONFLICT(id) DO UPDATE SET title=excluded.title, notes=excluded.notes, due_date=excluded.due_date,
        jira=excluded.jira, importance=excluded.importance, links=excluded.links, completed=excluded.completed,
        updated_at=excluded.updated_at, completed_at=excluded.completed_at, priority_order=excluded.priority_order''',
        {**values, 'links': json.dumps(values['links'])})


def apply_task(db, op):
    task_id, kind = op['task'], op['kind']
    if not ID.fullmatch(task_id):
        raise ValueError('Invalid task ID.')
    row = db.execute('SELECT * FROM tasks WHERE id=?', (task_id,)).fetchone()
    current = decode(row) if row else None
    before = op.get('before', {})
    force = op.get('force') is True
    if kind == 'delete':
        if current and not force and any(current[key] != before[key] for key in FIELDS):
            raise Conflict('This task was edited on the server before the Mac could delete it.')
        db.execute('DELETE FROM tasks WHERE id=?', (task_id,))
        return

    changes = task_values(op['changes'])
    at = op['at']
    if datetime.fromisoformat(at).tzinfo is None:
        raise ValueError('Invalid edit date.')
    if kind == 'create' and current:
        raise ValueError('A task with this ID already exists on the server.')
    if kind == 'patch':
        if current is None:
            if not force:
                raise Conflict('This task was deleted on the server while the Mac was editing it.')
            changes = task_values({**before, **changes})
        elif not force and any(current[key] != before[key] and current[key] != value
                               for key, value in changes.items()):
            raise Conflict('The same task fields were edited on the Mac and on the server.')
    write_task(db, task_id, current, changes, at)


def apply(db, op):
    kind = op['kind']
    if kind in ('create', 'patch', 'delete'):
        apply_task(db, op)
    elif kind == 'order':
        ids = op['ids']
        if (type(op['completed']) is not bool or any(not ID.fullmatch(task_id) for task_id in ids)
                or len(set(ids)) != len(ids)):
            raise ValueError('Invalid task order.')
        current = [row['id'] for row in db.execute(
            'SELECT id FROM tasks WHERE completed=? ORDER BY priority_order, created_at DESC, id', (op['completed'],))]
        # Honor the Mac's relative order and append newly visible server tasks.
        present = set(current)
        listed = set(ids)
        order = [task_id for task_id in ids if task_id in present] + [task_id for task_id in current if task_id not in listed]
        db.executemany('UPDATE tasks SET priority_order=? WHERE id=?', enumerate(order))
    elif kind == 'appearance':
        current = dict(db.execute('SELECT mode, accent FROM appearance WHERE id=1').fetchone())
        changes = op['changes']
        if set(changes) - set(current):
            raise ValueError('Unexpected appearance settings.')
        values = {**current, **changes}
        if (set(values) != {'mode', 'accent'} or values['mode'] not in ('light', 'dark')
                or not re.fullmatch(r'#[0-9a-f]{6}', values['accent'])):
            raise ValueError('Invalid appearance settings.')
        db.execute('UPDATE appearance SET mode=:mode, accent=:accent WHERE id=1', values)
    else:
        raise ValueError('Unknown desktop edit.')


def board(db_path, operations):
    mode = 'rw' if operations else 'ro'
    with closing(sqlite3.connect(f'{db_path.as_uri()}?mode={mode}', uri=True, timeout=10)) as db:
        db.row_factory = sqlite3.Row
        accepted, problem = [], None
        with db:
            db.execute('BEGIN IMMEDIATE' if operations else 'BEGIN')
            for op in operations:
                op_id = op['id']
                if not ID.fullmatch(op_id):
                    raise ValueError('Invalid operation ID.')
                if db.execute('SELECT 1 FROM sync_receipts WHERE operation_id=?', (op_id,)).fetchone():
                    accepted.append(op_id)
                    continue
                try:
                    apply(db, op)
                except (Conflict, ValueError, TypeError, KeyError) as error:
                    problem = {'id': op_id, 'message': str(error), 'can_keep': isinstance(error, Conflict)}
                    break
                db.execute('INSERT INTO sync_receipts VALUES (?)', (op_id,))
                accepted.append(op_id)
            tasks = [decode(row) for row in db.execute(
                'SELECT * FROM tasks ORDER BY completed, priority_order, created_at DESC, id')]
            appearance = dict(db.execute('SELECT mode, accent FROM appearance WHERE id=1').fetchone())
    return {'accepted': accepted, 'problem': problem, 'tasks': tasks, 'appearance': appearance}

def initialize(root):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(root / 'board.sqlite3')) as db, db:
        db.execute('PRAGMA journal_mode=WAL')
        db.executescript("""
            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL,
                due_date TEXT NOT NULL, jira TEXT NOT NULL, importance TEXT NOT NULL,
                links TEXT NOT NULL, completed INTEGER NOT NULL CHECK (completed IN (0, 1)),
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT,
                priority_order INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS appearance (
                id INTEGER PRIMARY KEY CHECK (id = 1), mode TEXT NOT NULL, accent TEXT NOT NULL
            );
            INSERT OR IGNORE INTO appearance VALUES (1, 'light', '#6950de');
            CREATE TABLE IF NOT EXISTS sync_receipts (operation_id TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS demo_wallet (
                id INTEGER PRIMARY KEY CHECK (id = 1), credits INTEGER NOT NULL CHECK (credits >= 0),
                spins INTEGER NOT NULL DEFAULT 0, total_won INTEGER NOT NULL DEFAULT 0,
                last_win INTEGER NOT NULL DEFAULT 0, last_bet INTEGER NOT NULL DEFAULT 10,
                grid TEXT NOT NULL, lines TEXT NOT NULL DEFAULT '[]'
            );
            CREATE TABLE IF NOT EXISTS demo_spins (
                id TEXT PRIMARY KEY, bet INTEGER NOT NULL, result TEXT NOT NULL
            );
        """)
        db.execute('INSERT OR IGNORE INTO demo_wallet (id, credits, grid) VALUES (1, 5000, ?)',
                   (json.dumps(INITIAL_GRID),))


def game_state(db):
    state = dict(db.execute('SELECT * FROM demo_wallet WHERE id=1').fetchone())
    state.pop('id')
    state['grid'] = json.loads(state['grid'])
    state['lines'] = json.loads(state['lines'])
    return state


def spin_result(bet):
    grid = [[secrets.choice(SYMBOLS) for _ in range(3)] for _ in range(5)]
    lines = []
    for row in range(3):
        symbol = grid[0][row]
        count = 1
        for reel in grid[1:]:
            if reel[row] != symbol:
                break
            count += 1
        if count >= 3:
            lines.append({'row': row, 'symbol': symbol, 'count': count, 'payout': bet * PAYOUTS[symbol][count - 3]})
    return grid, lines, sum(line['payout'] for line in lines)


def game(db_path, route, body=None):
    mode = 'ro' if route == 'read' else 'rw'
    with closing(sqlite3.connect(f'{db_path.as_uri()}?mode={mode}', uri=True, timeout=10)) as db, db:
        db.row_factory = sqlite3.Row
        if route == 'read':
            return {**game_state(db), 'bets': BETS, 'payouts': PAYOUTS}
        db.execute('BEGIN IMMEDIATE')
        if route == '/api/slots/refill':
            db.execute('UPDATE demo_wallet SET credits=MAX(credits,5000) WHERE id=1')
            return game_state(db)
        if not isinstance(body, dict):
            raise ValueError('Expected a demo spin object.')
        bet, spin_id = body.get('bet'), body.get('spin_id')
        if type(bet) is not int or bet not in BETS or not isinstance(spin_id, str) or not ID.fullmatch(spin_id):
            raise ValueError('Invalid demo spin.')
        previous = db.execute('SELECT bet, result FROM demo_spins WHERE id=?', (spin_id,)).fetchone()
        if previous:
            if previous['bet'] != bet:
                raise ValueError('This spin was already submitted with a different bet.')
            return json.loads(previous['result'])
        if game_state(db)['credits'] < bet:
            raise ValueError('Refill the demo credits to continue.')
        grid, lines, win = spin_result(bet)
        db.execute('''UPDATE demo_wallet SET credits=credits-?+?, spins=spins+1, total_won=total_won+?,
            last_win=?, last_bet=?, grid=?, lines=? WHERE id=1''',
                   (bet, win, win, win, bet, json.dumps(grid), json.dumps(lines)))
        state = game_state(db)
        db.execute('INSERT INTO demo_spins VALUES (?, ?, ?)', (spin_id, bet, json.dumps(state)))
        return state


def briefing(root):
    try:
        with (root / 'briefing.json').open('rb') as source:
            raw = source.read(128 * 1024 + 1)
        if len(raw) > 128 * 1024:
            return None
        data = json.loads(raw)
        if not isinstance(data, dict):
            return None
        snapshot = {
            'updated_at': data['updated_at'] if isinstance(data.get('updated_at'), str) else None,
            'quote': data.get('quote') if isinstance(data.get('quote'), dict) else None,
            'stock': data.get('stock') if isinstance(data.get('stock'), dict) else None,
            'headlines': [item for item in data['headlines'][:25]
                          if isinstance(item, dict) and isinstance(item.get('title'), str)]
            if isinstance(data.get('headlines'), list) else [],
        }
        # Ignore an invalid optional briefing instead of failing the sync response.
        json.dumps(snapshot, allow_nan=False)
        return snapshot
    except (OSError, ValueError):
        return None


def request(root, payload):
    if not isinstance(payload, dict):
        raise ValueError('Expected an object.')
    db_path = root / 'board.sqlite3'
    route = payload.get('route', 'sync')
    if route in ('/api/slots/spin', '/api/slots/refill'):
        return game(db_path, route, payload.get('body'))
    if route != 'sync':
        raise ValueError('Unknown request.')
    operations = payload.get('operations')
    if not isinstance(operations, list) or len(operations) > 200 or not all(isinstance(op, dict) for op in operations):
        raise ValueError('Expected up to 200 board changes.')
    return {**board(db_path, operations), 'daily': briefing(root), 'slots': game(db_path, 'read')}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--init', action='store_true', help='create an empty board if needed')
    parser.add_argument('--data-dir', type=Path, default=DEFAULT_DATA_DIR, help='private data directory')
    args = parser.parse_args()
    os.umask(0o077)
    root = args.data_dir.expanduser().resolve()
    try:
        if args.init:
            initialize(root)
            print('Crashboard backend initialized.')
            return 0
        raw = sys.stdin.buffer.read(MAX_REQUEST_BYTES + 1)
        if len(raw) > MAX_REQUEST_BYTES:
            raise ValueError('Request is too large.')
        result = request(root, json.loads(raw))
        print(json.dumps(result, ensure_ascii=True, allow_nan=False))
    except (OSError, sqlite3.Error):
        print(json.dumps({'error': 'The backend board is unavailable. Check that it is initialized.'}))
        return 1 if args.init else 0
    except (ValueError, TypeError, KeyError, OverflowError):
        print(json.dumps({'error': 'The backend could not process the request.'}))
        return 1 if args.init else 0
    return 0


if __name__ == '__main__':
    sys.exit(main())
