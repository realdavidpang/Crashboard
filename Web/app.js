const $ = s => document.querySelector(s);
let tasks = [], editing = null, deleting = null;
let appearance = {mode:'light', accent:'#6950de'};
let pendingAppearance = null, savingAppearance = false;
const taskDialog = $('#task-dialog'), deleteDialog = $('#delete-dialog');
const icons = {edit:'<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12 4 4 4M3 17l4-1L17 6a2.8 2.8 0 0 0-4-4L3 12z"/></svg>',delete:'<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M7 5V3h6v2M5 5l1 12h8l1-12M8 8v6m4-6v6"/></svg>'};
function node(tag, cls, text) {const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;}
function localToday(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
function overdue(t){return !t.completed && t.due_date && t.due_date<localToday();}
function prettyDate(s){return new Date(s+'T12:00:00').toLocaleDateString(undefined,{month:'short',day:'numeric',year:s.slice(0,4)!==String(new Date().getFullYear())?'numeric':undefined});}
function toast(message){$('#toast').textContent=message;$('#toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('#toast').hidden=true,3500);}
const api = window.crashboard.api;
let deferredRefresh = false;
async function load(){
 if(priorityDrag||prioritySaving){deferredRefresh=true;return;}
 const version=priorityVersion;
 try{
  const [next, settings]=await Promise.all([api('/api/tasks'),api('/api/appearance')]);
  if(priorityDrag||prioritySaving||version!==priorityVersion){deferredRefresh=true;return;}
  tasks=next;
  if(!savingAppearance){appearance=settings;applyAppearance();$('#accent-color').disabled=false;$('#theme-toggle').disabled=false;}
  $('#load-error').hidden=true;
  render();
  loadDaily();
 }catch(error){
  $('#load-error').textContent=error.message;
  $('#load-error').hidden=false;
 }
}
function refreshBoard(){
 if(!$('#slots-panel').hidden)loadSlots();
 dailyLastPoll=0;
 if(document.querySelector('dialog[open]')||priorityDrag||prioritySaving){deferredRefresh=true;return;}
 deferredRefresh=false;
 load();
}
function luminance(rgb){return rgb.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);}
function applyAppearance(){
 const root=document.documentElement,dark=appearance.mode==='dark',rgb=appearance.accent.match(/[a-f0-9]{2}/gi).map(v=>parseInt(v,16));
 root.dataset.theme=appearance.mode;root.style.setProperty('--purple',appearance.accent);
 // Keep button labels and accent text legible even with very pale or dark colors.
 const lum=luminance(rgb);root.style.setProperty('--on-accent',lum>.179?'#15151f':'#ffffff');
 const bgLum=luminance(dark?[20,22,31]:[246,247,251]);let readable=[...rgb];
 for(let i=0;i<30;i++){const l=luminance(readable),ratio=(Math.max(l,bgLum)+.05)/(Math.min(l,bgLum)+.05);if(ratio>=4.5)break;readable=readable.map(v=>Math.round(v*.9+(dark?255:0)*.1));}
 root.style.setProperty('--accent-readable',`rgb(${readable.join(',')})`);
 $('#accent-color').value=appearance.accent;$('#theme-toggle').setAttribute('aria-pressed',String(dark));$('#theme-label').textContent=dark?'Light mode':'Dark mode';$('#theme-icon').textContent=dark?'☀':'☾';
 document.querySelector('meta[name="theme-color"]').content=dark?'#14161f':'#f6f7fb';
}
async function saveAppearance(){
 pendingAppearance={...appearance};if(savingAppearance)return;savingAppearance=true;
 try{while(pendingAppearance){const next=pendingAppearance;pendingAppearance=null;await api('/api/appearance',{method:'PATCH',body:JSON.stringify(next)});}toast('Appearance saved');}
 catch(e){toast('Could not save appearance. Change a setting to retry. '+e.message);}
 finally{savingAppearance=false;}
}
$('#accent-color').oninput=e=>{appearance.accent=e.target.value;applyAppearance();};
$('#accent-color').onchange=()=>saveAppearance();
$('#theme-toggle').onclick=()=>{appearance.mode=appearance.mode==='dark'?'light':'dark';applyAppearance();saveAppearance();};
function render(){
 const todo=tasks.filter(t=>!t.completed),done=tasks.filter(t=>t.completed);$('#todo-count').textContent=todo.length;$('#completed-count').textContent=done.length;$('#overdue-count').textContent=todo.filter(overdue).length;const percent=tasks.length?Math.round(done.length/tasks.length*100):0;$('#progress').value=percent;$('#progress-label').textContent=percent+'%';
 const term=$('#search').value.toLowerCase().trim(),sort=$('#sort').value;
 const filtered=tasks.filter(t=>[t.title,t.notes,t.jira,importanceLabel(t.importance),...(t.links||[]).flatMap(link=>[link.label,link.url])].some(s=>s.toLowerCase().includes(term))).sort((a,b)=>sort==='priority'?priorityCompare(a,b):sort==='title'?a.title.localeCompare(b.title):sort==='newest'?b.created_at.localeCompare(a.created_at):(a.due_date||'9999').localeCompare(b.due_date||'9999')||b.created_at.localeCompare(a.created_at));
 for(const completed of [false,true]){const target=$(completed?'#completed-cards':'#todo-cards'),items=filtered.filter(t=>t.completed===completed);target.replaceChildren();$(completed?'#completed-visible':'#todo-visible').textContent=items.length;if(!items.length){const empty=node('div','empty');empty.append(node('span','empty-symbol',completed?'✓':'☷'),node('h3','',term?'No matching tasks':completed?'Good things take a first step':todo.length===0&&done.length?'All caught up!':'A fresh start'),node('p','',term?'Try another title, note, or JIRA issue.':completed?'Your completed tasks will find a home here.':todo.length===0&&done.length?'Enjoy the breathing room. You earned it.':'Get that thought out of your head and onto your list.'));if(!completed&&!term){const b=node('button','','＋ Create your first task');b.onclick=()=>openTask();empty.append(b);}target.append(empty);}else items.forEach(t=>target.append(card(t)));}
 updatePriorityBadges();
 $('#reorder-help').classList.toggle('sorting-locked',sort!=='priority');
 renderCalendar(filtered);
 updateCountdowns();
}
function card(t){
 const late=overdue(t),c=node('article',`task-card${late?' overdue':''}${t.completed?' completed':''}`);c.dataset.id=t.id;
 const top=node('div','card-top'),check=node('button','check-button',t.completed?'✓':'');check.type='button';check.setAttribute('aria-label',t.completed?`Mark ${t.title} as to do`:`Complete ${t.title}`);check.setAttribute('aria-pressed',String(t.completed));check.onclick=async()=>{check.disabled=true;try{const updated=await api('/api/tasks/'+t.id,{method:'PATCH',body:JSON.stringify({completed:!t.completed}),before:t});tasks=tasks.map(x=>x.id===t.id?updated:x);render();toast(updated.completed?'Task completed. Nice work!':'Task moved back to To Do');}catch(e){toast(e.message);check.disabled=false;}};
 top.append(check,node('h3','',t.title));const actions=node('div','card-actions');if(!t.completed){const edit=node('button','icon-button');edit.innerHTML=icons.edit;edit.setAttribute('aria-label','Edit '+t.title);edit.onclick=()=>openTask(t);actions.append(edit);}const del=node('button','icon-button delete');del.innerHTML=icons.delete;del.setAttribute('aria-label','Delete '+t.title);del.onclick=()=>{deleting=t;$('#delete-title').textContent=t.title;$('#delete-error').textContent='';deleteDialog.showModal();$('#cancel-delete').focus();};actions.append(del);top.append(actions);c.append(top);
 if(t.notes)c.append(node('p','task-notes',t.notes));
 const bottom=node('div','card-bottom');if(t.completed){bottom.append(node('span','complete-label','✓ Completed '+(t.completed_at?new Date(t.completed_at).toLocaleDateString(undefined,{month:'short',day:'numeric'}):'')));}else{const due=node('span','due-badge'+(late?' late':''),t.due_date?`◷ ${late?'Overdue · ':t.due_date===localToday()?'Today · ':''}${prettyDate(t.due_date)}`:'◷ No due date');bottom.append(due);}
 if(t.jira){const url=/^https?:\/\//i.test(t.jira),label=url?(t.jira.match(/\/([a-z][a-z0-9_]*-\d+)(?:[/?#]|$)/i)?.[1]||'JIRA issue'):t.jira;const jira=node(url?'a':'span','jira-badge','◇ '+label);jira.title=t.jira;if(url){jira.href=t.jira;jira.target='_blank';jira.rel='noopener noreferrer';}bottom.append(jira);}c.append(bottom);attachPriority(c,t);attachTaskImportance(c,t);attachTaskLinks(c,t);return c;
}
function openTask(t=null,dueDate=''){editing=t;$('#task-form').reset();$('#form-error').textContent='';$('#modal-title').textContent=t?'Edit task':'Create a task';$('#save-task').textContent=t?'Save changes':'Create task';if(t){$('#task-title').value=t.title;$('#task-notes').value=t.notes;$('#task-due').value=t.due_date;$('#task-jira').value=t.jira;$('#task-importance').value=t.importance||'low';}else{$('#task-due').value=dueDate;}setTaskLinkEditor(t?.links||[]);updateImportancePicker();taskDialog.showModal();$('#task-title').focus();}
$('#task-add-link').onclick=()=>addTaskLinkRow();
$('#task-importance').onchange=updateImportancePicker;
$('#add-task').onclick=()=>openTask();$('.add-inline').onclick=()=>openTask();document.querySelectorAll('.close-dialog').forEach(b=>b.onclick=()=>taskDialog.close());$('#cancel-delete').onclick=()=>deleteDialog.close();$('#search').oninput=render;$('#sort').onchange=render;
$('#task-form').onsubmit=async e=>{e.preventDefault();const b=$('#save-task');b.disabled=true;$('#form-error').textContent='';const data={title:$('#task-title').value,notes:$('#task-notes').value,due_date:$('#task-due').value,jira:$('#task-jira').value,importance:$('#task-importance').value,links:readTaskLinks()};try{const result=await api('/api/tasks'+(editing?'/'+editing.id:''),{method:editing?'PATCH':'POST',body:JSON.stringify(data),before:editing});if(editing)tasks=tasks.map(t=>t.id===result.id?result:t);else tasks.unshift(result);taskDialog.close();render();toast(editing?'Changes saved':'Task created');}catch(e){$('#form-error').textContent=e.message;}finally{b.disabled=false;}};
$('#delete-form').onsubmit=async e=>{e.preventDefault();const b=$('#confirm-delete');b.disabled=true;try{await api('/api/tasks/'+deleting.id,{method:'DELETE',before:deleting});tasks=tasks.filter(t=>t.id!==deleting.id);deleteDialog.close();render();toast('Task deleted');}catch(e){$('#delete-error').textContent=e.message;}finally{b.disabled=false;}};
$('#today').textContent=new Date().toLocaleDateString(undefined,{weekday:'long',month:'short',day:'numeric',year:'numeric'});
window.addEventListener('crashboard-data',refreshBoard);
window.addEventListener('crashboard-error',event=>toast(event.detail));
document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('close',()=>{
 if(deferredRefresh)refreshBoard();
}));
setInterval(()=>{
 if(deferredRefresh&&!document.hidden)refreshBoard();
},1000);
initializeSlots();
initializeCalendar();
load();
window.crashboard.start();
