let taskLinkRowId = 0;

function contextLinkLabel(link) {
    if (link.label) return link.label;
    try {
        const url = new URL(link.url);
        return url.hostname.replace(/^www\./,'') + (url.pathname === '/' ? '' : url.pathname);
    } catch {return link.url;}
}

function setTaskLinkEditor(links = []) {
    taskLinkRowId = 0;
    $('#task-links-editor').replaceChildren();
    links.forEach(link => addTaskLinkRow(link,false));
    updateTaskLinkEditor();
}

function updateTaskLinkEditor() {
    const count = $('#task-links-editor').children.length;
    $('#task-links-empty').hidden = count > 0;
    $('#task-add-link').disabled = count >= 20;
}

function addTaskLinkRow(link = {url:'',label:''}, focus = true) {
    if ($('#task-links-editor').children.length >= 20) return;
    const id = ++taskLinkRowId;
    const row = node('div','task-link-row');
    const label = node('input','task-link-label');
    label.type = 'text';label.maxLength = 120;label.placeholder = 'Label (optional)';label.value = link.label || '';
    label.setAttribute('aria-label','Link label '+id);
    const url = node('input','task-link-url');
    url.type = 'url';url.required = true;url.maxLength = 2048;url.placeholder = 'https://…';url.value = link.url || '';
    url.setAttribute('aria-label','Link URL '+id);
    const open = node('a','task-link-open','↗');
    open.target = '_blank';open.rel = 'noopener noreferrer';
    open.setAttribute('aria-label','Open context link '+id);open.title = 'Open link in a new tab';
    function updateOpen() {
        try {
            const value = new URL(url.value.trim());
            if (!['http:','https:'].includes(value.protocol) || !value.hostname) throw Error();
            open.href = value.href;open.hidden = false;
        } catch {open.removeAttribute('href');open.hidden = true;}
    }
    url.oninput = updateOpen;updateOpen();
    const remove = node('button','task-link-remove','×');
    remove.type = 'button';remove.setAttribute('aria-label','Remove context link '+id);remove.title = 'Remove link';
    remove.onclick = () => {row.remove();updateTaskLinkEditor();};
    row.append(label,url,open,remove);$('#task-links-editor').append(row);updateTaskLinkEditor();
    if(focus){url.focus();url.scrollIntoView({block:'nearest',behavior:'auto'});}
}

function readTaskLinks() {
    return [...$('#task-links-editor').children].map(row=>({
        label:row.querySelector('.task-link-label').value.trim(),
        url:row.querySelector('.task-link-url').value.trim()
    }));
}

function attachTaskLinks(card,task) {
    const links = task.links || [];
    const section = node('div','task-context-links');
    const heading = node('div','task-context-heading');
    if(links.length)heading.append(node('span','','CONTEXT LINKS'));
    const add = node('button','task-context-add',links.length?'＋ Add link':'↗ Add context links');
    add.type = 'button';add.setAttribute('aria-label','Add context link to '+task.title);
    add.onclick = () => {openTask(task);addTaskLinkRow();};
    heading.append(add);section.append(heading);
    if(links.length){
        const list = node('div','task-context-list');
        links.forEach(link=>{
            const anchor = node('a','task-context-link');
            anchor.href = link.url;anchor.target = '_blank';anchor.rel = 'noopener noreferrer';anchor.title = link.url;
            anchor.append(node('span','context-link-icon','↗'),node('span','context-link-title',contextLinkLabel(link)));
            list.append(anchor);
        });
        section.append(list);
    }
    card.insertBefore(section,card.querySelector('.importance-details') || card.querySelector('.card-bottom'));
}
