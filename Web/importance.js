const IMPORTANCE_LEVELS = {
    low: {label:'Low', short:'Low'},
    medium: {label:'Medium', short:'Med'},
    high: {label:'High', short:'High'},
    critical: {label:'Critical', short:'!!'}
};

function importanceLabel(score) {
    return (IMPORTANCE_LEVELS[score] || IMPORTANCE_LEVELS.low).label;
}

function countdownState(dueDate, completed = false, now = Date.now()) {
    if (completed) return {label:'Completed', clock:'', overdue:false};
    const deadline = dueDate ? new Date(dueDate + 'T23:59:59.999').getTime() : NaN;
    if (!Number.isFinite(deadline)) return {label:'Add a due date for countdown', clock:'', overdue:false};
    const delta = deadline - now;
    let seconds = Math.ceil(Math.abs(delta)/1000);
    const days = Math.floor(seconds/86400); seconds %= 86400;
    const hours = Math.floor(seconds/3600); seconds %= 3600;
    const minutes = Math.floor(seconds/60); seconds %= 60;
    const pad = value => String(value).padStart(2,'0');
    return {
        label:delta < 0 ? 'Overdue by' : delta === 0 ? 'Due now' : 'Time left',
        clock:(days ? days+'d ' : '') + `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`,
        overdue:delta < 0, deadline
    };
}

function updateCountdown(element, now = Date.now()) {
    const state = countdownState(element.dataset.countdownDue, element.dataset.countdownCompleted === 'true', now);
    element.querySelector('.countdown-prefix').textContent = state.label;
    element.querySelector('.countdown-value').textContent = state.clock;
    element.classList.toggle('is-overdue',state.overdue);
    element.classList.toggle('no-deadline',!state.clock);
    element.setAttribute('aria-label',[state.label,state.clock].filter(Boolean).join(' '));
    element.title = Number.isFinite(state.deadline)
        ? 'Due '+new Date(state.deadline).toLocaleString(undefined,{dateStyle:'full',timeStyle:'long'})
        : state.label;
}

function updateCountdowns() {
    const now = Date.now();
    document.querySelectorAll('[data-countdown-due]').forEach(element => updateCountdown(element,now));
}

function attachTaskImportance(card, task, compact = false) {
    const score = Object.hasOwn(IMPORTANCE_LEVELS,task.importance) ? task.importance : 'low';
    const level = IMPORTANCE_LEVELS[score];
    card.dataset.importance = score;
    const details = node('span','importance-details'+(compact?' compact':''));
    const badge = node('span','importance-badge',compact?level.short:level.label);
    badge.title = level.label+' importance';
    badge.setAttribute('aria-label',level.label+' importance');
    details.append(badge);
    if (score === 'critical') {
        const countdown = node('span','importance-countdown');
        countdown.dataset.countdownDue = task.due_date || '';
        countdown.dataset.countdownCompleted = String(task.completed);
        countdown.append(node('span','countdown-prefix'),node('span','countdown-value'));
        updateCountdown(countdown);
        details.append(countdown);
    }
    if (card.classList.contains('calendar-task')) card.querySelector('.calendar-task-text').append(details);
    else card.insertBefore(details,card.querySelector('.card-bottom'));
}

function updateImportancePicker() {
    const score = document.querySelector('#task-importance').value;
    document.querySelector('#task-importance').dataset.importance = score;
    document.querySelector('#importance-countdown-note').hidden = score !== 'critical';
}

setInterval(() => {if(!document.hidden)updateCountdowns();},1000);
document.addEventListener('visibilitychange',() => {if(!document.hidden)updateCountdowns();});
