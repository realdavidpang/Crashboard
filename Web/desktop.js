window.crashboard = (() => {
    const desktop = window.crashboardDesktop;
    const configured = desktop?.syncConfigured ?? (window.crashboardSyncConfigured === true);
    const fields = ['title', 'notes', 'due_date', 'jira', 'importance', 'links', 'completed'];
    const defaults = {title: '', notes: '', due_date: '', jira: '', importance: 'low', links: [], completed: false};
    const initial = {snapshot: {tasks: [], appearance: {mode: 'light', accent: '#6950de'}}, operations: [], problem: null};
    const bridge = (action, payload = '') => desktop
        ? desktop.request(action, payload)
        : window.webkit.messageHandlers.desktop.postMessage({action, payload});
    const ready = bridge('read').then(contents => contents ? JSON.parse(contents) : initial);
    let state, queue = Promise.resolve(), syncing = false, online = false, refreshTimer;
    let rerun = false;
    const now = () => new Date().toISOString().replace('Z', '+00:00');
    const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), v => v.toString(16).padStart(2, '0')).join('');
    function equal(left, right) {
        if (left === right) return true;
        if (!left || !right || typeof left !== 'object' || typeof right !== 'object'
            || Array.isArray(left) !== Array.isArray(right)) return false;
        const keys = Object.keys(left);
        return keys.length === Object.keys(right).length && keys.every(key => equal(left[key], right[key]));
    }
    const editable = task => Object.fromEntries(fields.map(key => [key, task[key]]));

    function serialized(action) {
        const job = queue.then(async () => {
            state ??= await ready;
            return action();
        });
        queue = job.catch(() => {});
        return job;
    }

    async function save(next) {
        await bridge('write', JSON.stringify(next));
        state = next;
        renderStatus();
    }

    function validURL(input) {
        try {
            const url = new URL(input);
            return ['http:', 'https:'].includes(url.protocol) && url.hostname && !/[\s\x00-\x1f\x7f]/.test(input);
        } catch { return false; }
    }

    function validate(values) {
        for (const [key, max] of Object.entries({title: 200, notes: 20000, due_date: 10, jira: 2000})) {
            if (key in values && (typeof values[key] !== 'string' || Array.from(values[key]).length > max)) {
                throw Error('Please shorten the ' + key.replace('_', ' ') + '.');
            }
        }
        if ('title' in values && !values.title) throw Error('A task title is required.');
        if (values.due_date) {
            const date = new Date(values.due_date + 'T12:00:00Z');
            if (!/^\d{4}-\d{2}-\d{2}$/.test(values.due_date) || !Number.isFinite(+date)
                || date.toISOString().slice(0, 10) !== values.due_date || values.due_date.startsWith('0000')) {
                throw Error('Choose a valid due date.');
            }
        }
        if (values.jira && !/^[a-z][a-z0-9_]*-\d+$/i.test(values.jira) && !validURL(values.jira)) {
            throw Error('Use a JIRA issue key (PROJ-123) or an HTTP(S) URL.');
        }
        if (values.links?.some(link => !validURL(link.url) || link.url.length > 2048 || link.label.length > 120)) {
            throw Error('Provide valid HTTP(S) context links.');
        }
    }

    function sorted(items) {
        return [...items].sort((a, b) => Number(a.completed) - Number(b.completed)
            || a.priority_order - b.priority_order || b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
    }

    function project(data) {
        let rows = data.snapshot.tasks.map(task => ({...task}));
        let appearance = data.snapshot.appearance;
        for (const op of data.operations) {
            if (op.kind === 'appearance') {
                appearance = {...appearance, ...op.changes};
            } else if (op.kind === 'order') {
                const group = sorted(rows).filter(task => task.completed === op.completed);
                const rank = new Map(op.ids.map((task, index) => [task, index]));
                group.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
                group.forEach((task, index) => { task.priority_order = index; });
            } else if (op.kind === 'delete') {
                rows = rows.filter(task => task.id !== op.task);
            } else if (op.kind === 'patch' || op.kind === 'create') {
                const old = rows.find(task => task.id === op.task);
                const base = old ?? op.local ?? {...defaults, created_at: op.at, completed_at: null};
                const updated = {...base, ...op.changes, id: op.task, updated_at: op.at};
                if (!old || updated.completed !== old.completed) {
                    updated.priority_order = 1 + rows.reduce((maximum, task) =>
                        task.completed === updated.completed ? Math.max(maximum, task.priority_order) : maximum, -1);
                }
                if (updated.completed !== base.completed) updated.completed_at = updated.completed ? op.at : null;
                rows = [...rows.filter(task => task.id !== op.task), updated];
            }
        }
        return {tasks: sorted(rows), appearance};
    }

    function taskOperation(kind, task, before, changes, at) {
        return {id: id(), kind, task, at, before: before && editable(before), local: before, changes};
    }

    async function api(path, options = {}) {
        const method = options.method ?? 'GET';
        if (path === '/api/slots/spin' || path === '/api/slots/refill') {
            const data = await vm({route: path, body: JSON.parse(options.body)});
            await serialized(async () => {
                const slots = {...state.snapshot.slots, ...data};
                await save({...state, snapshot: {...state.snapshot, slots}});
            });
            return data;
        }
        return serialized(async () => {
            const view = project(state);
            if (method === 'GET') {
                if (path === '/api/tasks') return view.tasks;
                if (path === '/api/appearance') return {...view.appearance};
                if (path === '/api/daily' && state.snapshot.daily) return state.snapshot.daily;
                if (path === '/api/slots' && state.snapshot.slots) return state.snapshot.slots;
                throw Error('Connect to the sync backend to load this information.');
            }

            const body = options.body ? JSON.parse(options.body) : {};
            let operation, result;
            if (path === '/api/appearance' && method === 'PATCH') {
                const changes = Object.fromEntries(Object.entries(body).filter(([key, value]) => value !== view.appearance[key]));
                if (!Object.keys(changes).length) return view.appearance;
                operation = {id: id(), kind: 'appearance', changes};
                result = body;
            } else if (path === '/api/tasks/order' && method === 'PATCH') {
                operation = {id: id(), kind: 'order', ...body};
                result = {ok: true};
            } else {
                const match = /^\/api\/tasks(?:\/([a-f0-9]{32}))?$/.exec(path);
                if (!match) throw Error('Unknown task request.');
                const current = view.tasks.find(row => row.id === match[1]);
                const before = options.before ?? current;
                const at = now();
                if (method === 'DELETE' && before) {
                    operation = taskOperation('delete', before.id, before, {}, at);
                    result = null;
                } else {
                    const creating = method === 'POST' && !match[1];
                    if (!creating && !(method === 'PATCH' && before)) throw Error('Task not found.');
                    const changes = Object.fromEntries(Object.entries(body).map(([key, value]) =>
                        [key, typeof value === 'string' ? value.trim() : value]).filter(([key, value]) =>
                        creating || !equal(before[key], value)));
                    validate(changes);
                    if (!creating && !Object.keys(changes).length) return current ?? before;
                    if (creating && !changes.title) throw Error('A task title is required.');
                    operation = taskOperation(creating ? 'create' : 'patch', creating ? id() : before.id, before, changes, at);
                }
            }
            const next = {...state, operations: [...state.operations, operation]};
            const projected = project(next);
            if (!configured) {
                next.snapshot = {...next.snapshot, ...projected};
                next.operations = [];
            }
            await save(next);
            if (configured) schedule(450);
            return result !== undefined ? result : projected.tasks.find(row => row.id === operation.task);
        });
    }

    async function vm(request) {
        const raw = await bridge('backend', JSON.stringify(request));
        const data = JSON.parse(raw);
        if (data.error) throw Error(data.error);
        return data;
    }

    function renderStatus() {
        const status = document.querySelector('#desktop-sync-status');
        if (!state || !status) return;
        const count = state.operations.length;
        const problem = state.problem;
        const message = !configured ? 'Saved on this device'
            : problem ? 'Sync needs attention'
            : count ? 'Saved on this device · ' + count + ' pending'
            : syncing && !online ? 'Connecting…'
            : online ? 'Synced to Crashboard' : state.snapshot.lastSync ? 'Offline · saved on this device' : 'Offline · board not downloaded yet';
        if (status.textContent !== message) status.textContent = message;
        status.dataset.state = problem ? 'problem' : (!configured || (online && !count)) ? 'online' : 'pending';
        const footer = document.querySelector('#sync-status');
        if (footer && footer.textContent !== message) footer.textContent = message;
        const banner = document.querySelector('#desktop-sync-problem');
        banner.hidden = !problem;
        if (problem) {
            banner.querySelector('p').textContent = problem.message;
            banner.querySelector('#desktop-keep').hidden = !problem.can_keep;
        }
    }

    function schedule(delay) {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(sync, delay);
    }

    async function sync() {
        if (!configured) return;
        if (syncing) { rerun = true; return; }
        syncing = true;
        try {
            const operations = await serialized(() => state.operations.slice(0, 200));
            renderStatus();
            if (state.problem) return;
            const reply = await vm({operations});
            await serialized(async () => {
                const accepted = new Set(reply.accepted);
                const snapshot = {...state.snapshot, tasks: reply.tasks, appearance: reply.appearance, lastSync: now()};
                snapshot.daily = reply.daily ?? null;
                if (reply.slots) snapshot.slots = reply.slots;
                const changed = ['tasks', 'appearance', 'daily', 'slots'].some(key => !equal(state.snapshot[key], snapshot[key]));
                await save({snapshot, operations: state.operations.filter(op => !accepted.has(op.id)), problem: reply.problem});
                online = true;
                document.querySelector('#desktop-sync-status')?.removeAttribute('title');
                if (changed) window.dispatchEvent(new Event('crashboard-data'));
                if (state.operations.length && !state.problem) rerun = true;
            });
        } catch (error) {
            online = false;
            const status = document.querySelector('#desktop-sync-status');
            if (status) status.title = error.message;
        } finally {
            syncing = false;
            renderStatus();
            if (rerun) { rerun = false; schedule(300); }
        }
    }

    async function resolve(keep) {
        try {
            await serialized(async () => {
                const problem = state.problem;
                if (!problem || (keep && !problem.can_keep)) return;
                const operations = keep
                    ? state.operations.map(op => op.id === problem.id ? {...op, force: true} : op)
                    : state.operations.filter(op => op.id !== problem.id);
                await save({...state, operations, problem: null});
                window.dispatchEvent(new Event('crashboard-data'));
            });
            sync();
        } catch (error) {
            window.dispatchEvent(new CustomEvent('crashboard-error', {detail: error.message}));
        }
    }

    function start() {
        document.querySelector('#desktop-sync-now').onclick = sync;
        document.querySelector('#desktop-sync-now').hidden = !configured;
        document.querySelector('#view-slots').hidden = !configured;
        serialized(renderStatus).catch(error => {
            window.dispatchEvent(new CustomEvent('crashboard-error', {detail: error.message}));
        });
        if (!configured) return;
        document.querySelector('#desktop-keep').onclick = () => resolve(true);
        document.querySelector('#desktop-use-server').onclick = () => resolve(false);
        document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
        setInterval(() => { if (!document.hidden) sync(); }, 30000);
        sync();
    }

    return {api, start, sync, renderStatus};
})();
