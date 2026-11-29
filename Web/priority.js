// Keep the actual DOM order in sync while dragging; animate the displaced cards.
let priorityDrag = null, prioritySaving = false;
let priorityVersion = 0;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const priorityCompare = (a, b) => a.priority_order - b.priority_order || b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id);
const orderedSection = completed => tasks.filter(t => t.completed === completed).sort(priorityCompare);
const sectionCards = container => [...container.children].filter(c => c.classList.contains('task-card'));

function updatePriorityBadges() {
    const ranks = new Map();
    for (const completed of [false, true]) {
        orderedSection(completed).forEach((task, i) => ranks.set(task.id, i + 1));
    }
    document.querySelectorAll('.task-card').forEach(card => {
        const rank = ranks.get(card.dataset.id);
        const badge = card.querySelector('.priority-number');
        if (!badge || rank === undefined) return;
        badge.textContent = rank;
        badge.setAttribute('aria-label', `${card.classList.contains('completed') ? 'Rank' : 'Priority'} ${rank}`);
        badge.title = `${card.classList.contains('completed') ? 'Rank' : 'Priority'} ${rank}${rank === 1 ? ' · highest' : ''}`;
    });
}

function attachPriority(card, task) {
    const rail = node('div', 'priority-rail');
    const badge = node('span', 'priority-number');
    const handle = node('button', 'drag-handle', '⠿');
    handle.type = 'button';
    handle.setAttribute('aria-label', `Reorder ${task.title}`);
    handle.setAttribute('aria-describedby', 'reorder-help');
    handle.disabled = $('#sort').value !== 'priority';
    handle.title = handle.disabled ? 'Choose Priority sorting to rearrange' : 'Drag to reorder · use ↑ or ↓ when focused';
    handle.onclick = () => toast('Drag to reorder, or use ↑ and ↓ on the handle');
    handle.onkeydown = event => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        if (prioritySaving || priorityDrag) return;
        const container = card.parentElement, cards = sectionCards(container);
        const oldIndex = cards.indexOf(card);
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? cards.length - 1 : oldIndex + (event.key === 'ArrowUp' ? -1 : 1);
        if (index < 0 || index >= cards.length || index === oldIndex) return;
        cards.splice(oldIndex, 1);
        cards.splice(index, 0, card);
        priorityVersion++;
        animatePriorityLayout(container, () => cards.forEach(c => container.append(c)));
        syncPriorityFromDOM(container, task.completed);
        handle.focus({preventScroll:true});
        announcePriority(task.id);
        persistPriority(task.completed);
    };
    rail.append(badge, handle);
    card.prepend(rail);
    card.onpointerdown = event => preparePriorityDrag(event, card, task);
    card.ondragstart = event => event.preventDefault();
}

function animatePriorityLayout(container, mutate) {
    const cards = sectionCards(container);
    const before = new Map(cards.map(c => [c, c.getBoundingClientRect()]));
    cards.forEach(c => c.priorityAnimation?.cancel());
    mutate();
    if (reducedMotion()) return;
    cards.forEach(c => {
        if (c === priorityDrag?.card) return;
        const dy = before.get(c).top - c.getBoundingClientRect().top;
        if (!dy) return;
        c.priorityAnimation = c.animate([
            {transform: `translateY(${dy}px)`}, {transform: 'translateY(0)'}
        ], {duration: 230, easing: 'cubic-bezier(.2,.8,.2,1)'});
    });
}

function syncPriorityFromDOM(container, completed) {
    const visibleIds = sectionCards(container).map(c => c.dataset.id);
    const visibleSet = new Set(visibleIds);
    let i = 0;
    // Search results keep the hidden tasks in their existing priority slots.
    const order = orderedSection(completed).map(t => visibleSet.has(t.id) ? visibleIds[i++] : t.id);
    const positions = new Map(order.map((id, index) => [id, index]));
    tasks.forEach(t => {if (positions.has(t.id)) t.priority_order = positions.get(t.id);});
    updatePriorityBadges();
}

function announcePriority(id) {
    const task = tasks.find(t => t.id === id);
    const rank = orderedSection(task.completed).findIndex(t => t.id === id) + 1;
    $('#rank-status').textContent = `${task.title}: ${task.completed ? 'rank' : 'priority'} ${rank} of ${orderedSection(task.completed).length}`;
}

async function persistPriority(completed) {
    prioritySaving = true;
    document.querySelector('.board').classList.add('saving-order');
    try {
        await api('/api/tasks/order', {method:'PATCH', body:JSON.stringify({completed, ids:orderedSection(completed).map(t => t.id)})});
    } catch (error) {
        toast('Order could not be saved. ' + error.message);
        try {tasks = await api('/api/tasks'); render();} catch { /* Keep the current view for a retry. */ }
    } finally {
        prioritySaving = false;
        document.querySelector('.board').classList.remove('saving-order');
    }
}

function preparePriorityDrag(event, card, task) {
    if (event.button !== 0 || !event.isPrimary || priorityDrag || prioritySaving || $('#sort').value !== 'priority') return;
    const handle = event.target.closest('.drag-handle');
    if (event.target.closest('button,a,input,textarea,select') && !handle) return;
    if (event.pointerType !== 'mouse' && !handle) return;
    if (handle) event.preventDefault();
    const container = card.parentElement;
    priorityDrag = {
        card, container, id:task.id, completed:task.completed, pointerId:event.pointerId,
        x:event.clientX, y:event.clientY, startX:event.clientX, startY:event.clientY,
        active:false, finishing:false, originalTasks:tasks.map(t => ({...t})),
        originalIds:sectionCards(container).map(c => c.dataset.id)
    };
    container.setPointerCapture(event.pointerId);
}

function liftPriorityCard(drag) {
    priorityVersion++;
    const box = drag.card.getBoundingClientRect();
    drag.card.priorityAnimation?.cancel();
    drag.left = box.left; drag.top = box.top;
    drag.ghost = drag.card.cloneNode(true);
    drag.ghost.classList.add('drag-ghost');
    drag.ghost.setAttribute('aria-hidden', 'true');
    drag.ghost.querySelectorAll('button,a').forEach(el => el.tabIndex = -1);
    Object.assign(drag.ghost.style, {width:box.width+'px', left:box.left+'px', top:box.top+'px'});
    document.body.append(drag.ghost);
    drag.card.classList.add('drag-placeholder');
    document.body.classList.add('priority-dragging');
    $('#sort').disabled = true; $('#search').disabled = true;
    drag.active = true;
    announcePriority(drag.id);
    drag.frame = requestAnimationFrame(priorityDragFrame);
}

function priorityDragFrame() {
    const drag = priorityDrag;
    if (!drag?.active || drag.finishing) return;
    const dx = (drag.x - drag.startX) * .12;
    drag.ghost.style.transform = `translate3d(${dx}px,${drag.y - drag.startY}px,0) scale(1.025) rotate(-.6deg)`;
    const edge = 85;
    const scroll = drag.y < edge ? -Math.min(14, (edge-drag.y)/4) : drag.y > innerHeight-edge ? Math.min(14, (drag.y-innerHeight+edge)/4) : 0;
    if (scroll) window.scrollBy(0, scroll);
    const y = drag.y - drag.container.getBoundingClientRect().top;
    const others = sectionCards(drag.container).filter(c => c !== drag.card);
    const before = others.find(c => y < c.offsetTop + c.offsetHeight/2) || null;
    if (drag.card.nextElementSibling !== before) {
        animatePriorityLayout(drag.container, () => drag.container.insertBefore(drag.card, before));
        syncPriorityFromDOM(drag.container, drag.completed);
        announcePriority(drag.id);
    }
    drag.frame = requestAnimationFrame(priorityDragFrame);
}

document.addEventListener('pointermove', event => {
    const drag = priorityDrag;
    if (!drag || drag.finishing || event.pointerId !== drag.pointerId) return;
    drag.x = event.clientX; drag.y = event.clientY;
    if (!drag.active && Math.hypot(drag.x-drag.startX, drag.y-drag.startY) > 5) liftPriorityCard(drag);
    if (drag.active) event.preventDefault();
}, {passive:false});

async function finishPriorityDrag(cancel = false) {
    const drag = priorityDrag;
    if (!drag || drag.finishing) return;
    drag.finishing = true;
    cancelAnimationFrame(drag.frame);
    if (drag.container.hasPointerCapture(drag.pointerId)) drag.container.releasePointerCapture(drag.pointerId);
    if (cancel && drag.active) {
        tasks = drag.originalTasks;
        const cards = new Map(sectionCards(drag.container).map(c => [c.dataset.id,c]));
        animatePriorityLayout(drag.container, () => drag.originalIds.forEach(id => drag.container.append(cards.get(id))));
        updatePriorityBadges();
    }
    if (drag.active) {
        const target = drag.card.getBoundingClientRect();
        if (!reducedMotion()) {
            const landing = drag.ghost.animate([
                {transform:drag.ghost.style.transform},
                {transform:`translate3d(${target.left-drag.left}px,${target.top-drag.top}px,0) scale(1) rotate(0deg)`}
            ], {duration:180, easing:'cubic-bezier(.2,.8,.2,1)', fill:'forwards'});
            await landing.finished.catch(() => {});
        }
        drag.card.classList.remove('drag-placeholder');
        drag.ghost.remove();
        document.body.classList.remove('priority-dragging');
        $('#sort').disabled = false; $('#search').disabled = false;
    }
    priorityDrag = null;
    const changed = sectionCards(drag.container).some((c,i) => c.dataset.id !== drag.originalIds[i]);
    if (drag.active && !cancel && changed) await persistPriority(drag.completed);
}

document.addEventListener('pointerup', e => {if(e.pointerId === priorityDrag?.pointerId) finishPriorityDrag();});
document.addEventListener('pointercancel', e => {if(e.pointerId === priorityDrag?.pointerId) finishPriorityDrag(true);});
document.addEventListener('keydown', e => {if(e.key === 'Escape' && priorityDrag){e.preventDefault();finishPriorityDrag(true);}});
window.addEventListener('blur', () => {if(priorityDrag) finishPriorityDrag(true);});
