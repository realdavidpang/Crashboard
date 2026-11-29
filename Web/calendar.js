// Calendar dates use local noon so DST and UTC offsets cannot shift due dates.
const calendarURL = new URLSearchParams(location.search);
let activeTaskView = ['calendar','slots'].includes(calendarURL.get('view')) ? calendarURL.get('view') : 'checklist';
let calendarMode = calendarURL.get('period') === 'week' ? 'week' : 'month';
let calendarAnchor = parseCalendarDate(calendarURL.get('date')) || new Date();

function parseCalendarDate(value) {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(value + 'T12:00:00');
    return !Number.isNaN(date.valueOf()) && calendarDateKey(date) === value ? date : null;
}

function calendarDateKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}

function calendarRange(anchor, mode) {
    const start = new Date(anchor.getFullYear(), anchor.getMonth(), mode === 'month' ? 1 : anchor.getDate(), 12);
    const offset = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - offset);
    const count = mode === 'week' ? 7 : Math.ceil((offset + new Date(anchor.getFullYear(), anchor.getMonth()+1, 0).getDate())/7)*7;
    return Array.from({length:count}, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate()+i, 12));
}

function shiftCalendarDate(anchor, mode, direction) {
    return mode === 'month'
        ? new Date(anchor.getFullYear(), anchor.getMonth()+direction, 1, 12)
        : new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate()+7*direction, 12);
}

function calendarLongDate(date) {
    return date.toLocaleDateString(undefined, {weekday:'long', month:'long', day:'numeric', year:'numeric'});
}

function saveCalendarURL() {
    const url = new URL(location.href);
    if (activeTaskView === 'calendar') {
        url.searchParams.set('view', 'calendar');
        url.searchParams.set('period', calendarMode);
        url.searchParams.set('date', calendarDateKey(calendarAnchor));
    } else if (activeTaskView === 'slots') {
        url.searchParams.set('view','slots');
        for (const name of ['period','date']) url.searchParams.delete(name);
    } else {
        for (const name of ['view', 'period', 'date']) url.searchParams.delete(name);
    }
    history.replaceState(null, '', url.pathname + url.search + url.hash);
}

function applyTaskView() {
    const calendar = activeTaskView === 'calendar', slots = activeTaskView === 'slots';
    $('.board').hidden = calendar || slots;
    $('#reorder-help').hidden = calendar || slots;
    $('.sort-label').hidden = calendar || slots;
    $('.toolbar').hidden = slots;
    $('.stats').hidden = slots;
    $('.title-row').hidden = slots;
    $('.content > .eyebrow').hidden = slots;
    $('#slots-panel').hidden = !slots;
    $('#view-slots').setAttribute('aria-pressed',String(slots));
    if(slots && loaded)loadSlots();
    $('#calendar-panel').hidden = !calendar;
    $('#calendar-panel').dataset.period = calendarMode;
    $('#view-checklist').setAttribute('aria-pressed', String(!calendar && !slots));
    $('#view-calendar').setAttribute('aria-pressed', String(calendar));
    $('#calendar-month').setAttribute('aria-pressed', String(calendarMode === 'month'));
    $('#calendar-week').setAttribute('aria-pressed', String(calendarMode === 'week'));
}

function initializeCalendar() {
    for (const view of ['checklist', 'calendar', 'slots']) {
        $('#view-'+view).onclick = () => {
            if (priorityDrag || prioritySaving) return;
            activeTaskView = view;
            saveCalendarURL();
            render();
        };
    }
    for (const mode of ['month', 'week']) {
        $('#calendar-'+mode).onclick = () => {calendarMode = mode; saveCalendarURL(); render();};
    }
    for (const [id, direction] of [['calendar-prev', -1], ['calendar-next', 1]]) {
        $('#'+id).onclick = () => {calendarAnchor = shiftCalendarDate(calendarAnchor, calendarMode, direction); saveCalendarURL(); render();};
    }
    $('#calendar-today').onclick = () => {calendarAnchor = new Date(); saveCalendarURL(); render();};
    $('#calendar-status').onchange = render;
    applyTaskView();
}

function renderCalendar(filtered) {
    applyTaskView();
    $('#today').textContent = new Date().toLocaleDateString(undefined, {weekday:'long',month:'short',day:'numeric',year:'numeric'});
    const dates = calendarRange(calendarAnchor, calendarMode);
    const first = dates[0], last = dates[dates.length-1];
    $('#calendar-title').textContent = calendarMode === 'month'
        ? calendarAnchor.toLocaleDateString(undefined, {month:'long', year:'numeric'})
        : `${first.toLocaleDateString(undefined, {month:'short', day:'numeric', ...(first.getFullYear() !== last.getFullYear() ? {year:'numeric'} : {})})} – ${last.toLocaleDateString(undefined, {month:'short', day:'numeric', year:'numeric'})}`;
    $('#calendar-prev').setAttribute('aria-label', 'Previous '+calendarMode);
    $('#calendar-next').setAttribute('aria-label', 'Next '+calendarMode);
    const status = $('#calendar-status').value;
    const matching = filtered.filter(t => status === 'all' || t.completed === (status === 'completed'))
        .sort((a,b) => Number(a.completed)-Number(b.completed) || priorityCompare(a,b));
    const grouped = new Map();
    matching.forEach(t => {const key = t.due_date || '';if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push(t);});
    const grid = $('#calendar-grid');
    grid.className = 'calendar-grid '+calendarMode;
    grid.replaceChildren();
    const today = localToday();
    let total = 0;
    for (const date of dates) {
        const key = calendarDateKey(date), items = grouped.get(key) || [];
        const outside = calendarMode === 'month' && date.getMonth() !== calendarAnchor.getMonth();
        if (!outside) total += items.length;
        const day = node('section', 'calendar-day'+(outside?' other-month':'')+(key===today?' is-today':''));
        day.dataset.date = key;
        day.setAttribute('aria-label', calendarLongDate(date));
        const heading = node('div', 'calendar-day-heading');
        const label = node('div', 'calendar-date-label');
        label.append(node('span', 'week-day-name', date.toLocaleDateString(undefined,{weekday:'short'})));
        const number = node('time', 'calendar-day-number', date.getDate());
        number.dateTime = key;
        number.title = calendarLongDate(date);
        label.append(number);
        if (calendarMode === 'week') label.append(node('span','week-month-label',date.toLocaleDateString(undefined,{month:'short'})));
        if (key===today) number.setAttribute('aria-current','date');
        heading.append(label);
        const add = node('button', 'calendar-day-add', '+');
        add.type = 'button';
        add.setAttribute('aria-label','Add task due '+calendarLongDate(date));
        add.title = 'Add a task due '+prettyDate(key);
        add.onclick = () => openTask(null, key);
        heading.append(add);
        day.append(heading);
        const entries = node('div','calendar-day-tasks');
        items.forEach(task => entries.append(calendarTaskCard(task)));
        if (!items.length && calendarMode === 'week') entries.append(node('span','calendar-day-empty','No tasks due'));
        day.append(entries);
        grid.append(day);
    }
    $('#calendar-summary').textContent = `${total} ${total===1?'task':'tasks'} due ${calendarMode==='month'?'this month':'this week'}`;
    const undated = grouped.get('') || [];
    $('#undated-count').textContent = undated.length;
    const tray = $('#undated-tasks');
    tray.replaceChildren();
    undated.forEach(task => tray.append(calendarTaskCard(task, true)));
    $('#undated-empty').hidden = undated.length > 0;
}

function calendarTaskCard(task, undated = false) {
    const button = node('button','calendar-task'+(task.completed?' completed':'')+(overdue(task)?' overdue':''));
    button.type = 'button';
    button.dataset.id = task.id;
    const dueLabel = task.due_date ? 'Due '+prettyDate(task.due_date) : 'Set a due date';
    button.setAttribute('aria-label',`${task.title}, ${dueLabel}, ${task.completed?'completed':overdue(task)?'overdue':'to do'}. Edit task`);
    button.title = [task.title, dueLabel, task.notes].filter(Boolean).join('\n');
    button.append(node('span','calendar-task-check',task.completed?'✓':'○'));
    const text = node('span','calendar-task-text');
    text.append(node('span','calendar-task-title',task.title));
    if (calendarMode === 'week' || undated) text.append(node('span','calendar-task-due',dueLabel));
    button.append(text);
    attachTaskImportance(button,task,calendarMode === 'month' && !undated);
    button.setAttribute('aria-label',button.getAttribute('aria-label')+', '+importanceLabel(task.importance)+' importance');
    if(task.links?.length){
        text.append(node('span','calendar-links-count','↗ '+task.links.length+' '+(task.links.length===1?'link':'links')));
        button.setAttribute('aria-label',button.getAttribute('aria-label')+', '+task.links.length+' context links');
    }
    button.onclick = () => openTask(task);
    return button;
}
