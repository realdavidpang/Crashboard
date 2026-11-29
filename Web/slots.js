const SLOT_ICONS = {seven:'7', diamond:'◆', bell:'🔔', cherry:'🍒', grape:'🍇', lemon:'🍋'};
const SLOT_NAMES = {seven:'Seven', diamond:'Diamond', bell:'Bell', cherry:'Cherries', grape:'Grapes', lemon:'Lemon'};
const SLOT_INITIAL = [['cherry','seven','lemon'],['bell','seven','grape'],['lemon','seven','diamond'],['grape','bell','cherry'],['diamond','cherry','seven']];
let slotState = null, slotBusy = false, slotLoading = false, slotPending = null, slotVersion = 0;
const slotFormat = value => Number(value).toLocaleString();

function slotCell(symbol, winning = false) {
    const cell = node('div','slot-cell'+(winning?' slot-cell-win':''),SLOT_ICONS[symbol]);
    cell.dataset.symbol = symbol;
    cell.setAttribute('aria-hidden','true');
    return cell;
}

function drawSlotGrid(grid, lines = []) {
    const reels = $('#slots-reels');
    reels.replaceChildren();
    grid.forEach((symbols,col) => {
        const reel = node('div','slot-reel');
        const strip = node('div','slot-strip');
        symbols.forEach((symbol,row) => strip.append(slotCell(symbol,lines.some(line=>line.row===row&&col<line.count))));
        reel.append(strip);reels.append(reel);
    });
    reels.setAttribute('aria-label',grid.map((column,i)=>`Reel ${i+1}: ${column.map(s=>SLOT_NAMES[s]).join(', ')}`).join('. '));
}

function drawSlotState(state) {
    slotState = {...slotState,...state};
    $('#slots-balance').textContent = slotFormat(state.credits);
    $('#slots-last-win').textContent = slotFormat(state.last_win);
    $('#slots-spins').textContent = slotFormat(state.spins);
    $('#slots-total-won').textContent = slotFormat(state.total_won);
    $('#slots-last-result').textContent = state.last_win ? `LAST WIN +${slotFormat(state.last_win)}` : 'READY TO ROLL';
    if (!slotBusy) drawSlotGrid(state.grid,state.lines);
}

async function loadSlots() {
    if (slotBusy || slotLoading) return;
    slotLoading = true;
    const version = slotVersion;
    try {
        const state = await api('/api/slots');
        if (slotBusy || version !== slotVersion) return;
        const firstLoad = !slotState;
        drawSlotState(state);
        if (firstLoad) {
            $('#slots-bet').value = String(state.last_bet);
            $('#slots-message').textContent = 'YOUR NEXT LITTLE BREAK STARTS HERE';
        }
        drawSlotPayouts(state.payouts);
        $('#slots-paytable').disabled = false;
        $('#slots-spin').disabled = false;
        $('#slots-bet').disabled = Boolean(slotPending);
        $('#slots-refill').disabled = false;
    } catch(error) {
        $('#slots-message').textContent = error.message;
        $('#slots-spin-label').textContent = 'RETRY';
        $('#slots-spin').disabled = false;
    } finally {slotLoading = false;}
}

function drawSlotPayouts(payouts) {
    const rows = $('#slots-payout-rows');rows.replaceChildren();
    Object.entries(payouts).forEach(([symbol,amounts])=>{
        const row = node('tr');
        row.append(node('td','',`${SLOT_ICONS[symbol]} ${SLOT_NAMES[symbol]}`));
        amounts.forEach(amount=>row.append(node('td','',amount+'×')));
        rows.append(row);
    });
}

function newSlotSpinId() {
    return [...crypto.getRandomValues(new Uint8Array(16))].map(v=>v.toString(16).padStart(2,'0')).join('');
}

async function animateSlotReels(grid) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {drawSlotGrid(grid);return;}
    const reels = [...$('#slots-reels').children];
    const symbols = Object.keys(SLOT_ICONS);
    await Promise.all(reels.map(async(reel,index)=>{
        const strip = reel.firstElementChild;
        const height = strip.firstElementChild.getBoundingClientRect().height;
        const fillers = Array.from({length:12+index*3},()=>symbols[Math.floor(Math.random()*symbols.length)]);
        [...fillers,...grid[index]].forEach(symbol=>strip.append(slotCell(symbol)));
        reel.classList.add('is-running');
        const distance = (strip.children.length-3)*height;
        const animation = strip.animate([{transform:'translateY(0)'},{transform:`translateY(-${distance}px)`}],
            {duration:1050+index*140,easing:'cubic-bezier(.14,.7,.18,1)',fill:'forwards'});
        await animation.finished.catch(()=>{});
        reel.classList.remove('is-running');
        const finalStrip = node('div','slot-strip');
        grid[index].forEach(symbol=>finalStrip.append(slotCell(symbol)));
        reel.replaceChildren(finalStrip);
    }));
}

function slotWinCelebration(win) {
    if (!win || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const container = $('#slots-particles');container.replaceChildren();
    for(let i=0;i<24;i++) {
        const particle = node('i');
        particle.style.left = (15+Math.random()*70)+'%';
        particle.style.backgroundColor = ['#c7ff55','#ffdb78','#75e8ff'][i%3];
        container.append(particle);
        particle.animate([{transform:'translate(0,30px) rotate(0deg)',opacity:1},
            {transform:`translate(${(Math.random()-.5)*260}px,${-100-Math.random()*180}px) rotate(${Math.random()*360}deg)`,opacity:0}],
            {duration:850+Math.random()*600,easing:'cubic-bezier(.1,.6,.5,1)',fill:'forwards'}).finished.then(()=>particle.remove(),()=>particle.remove());
    }
}

async function spinSlots() {
    if(slotBusy)return;
    if(!slotState){await loadSlots();return;}
    slotVersion++;
    slotBusy = true;
    slotPending ||= {bet:Number($('#slots-bet').value),spin_id:newSlotSpinId()};
    $('#slots-spin').disabled = true;$('#slots-refill').disabled = true;$('#slots-bet').disabled = true;
    $('#slots-spin-label').textContent = 'SPINNING';
    $('#slots-message').textContent = 'REELS IN MOTION…';
    $('#slots-cabinet').classList.remove('slots-winning');
    let result;
    try {
        result = await api('/api/slots/spin',{method:'POST',body:JSON.stringify(slotPending)});
        $('#slots-balance').textContent = slotFormat(result.credits-result.last_win);
        await animateSlotReels(result.grid);
        slotPending = null;
        slotBusy = false;
        drawSlotState(result);
        $('#slots-message').textContent = result.last_win ? `WIN +${slotFormat(result.last_win)} DEMO CREDITS` : 'NO MATCHING LINE THIS SPIN';
        $('#slots-cabinet').classList.toggle('slots-winning',result.last_win>0);
        slotWinCelebration(result.last_win);
    } catch(error) {
        $('#slots-message').textContent = error.message;
    } finally {
        slotBusy = false;
        $('#slots-spin-label').textContent = slotPending?'RETRY SPIN':'SPIN';
        $('#slots-spin').disabled = false;$('#slots-refill').disabled = false;
        $('#slots-bet').disabled = Boolean(slotPending);
    }
}

function initializeSlots() {
    drawSlotGrid(SLOT_INITIAL);
    $('#slots-spin').onclick = spinSlots;
    $('#slots-refill').onclick = async()=>{
        if(slotBusy)return;
        slotBusy = true;slotVersion++;
        $('#slots-refill').disabled=true;$('#slots-spin').disabled=true;
        try {
            const state=await api('/api/slots/refill',{method:'POST',body:'{}'});
            slotPending=null;slotBusy=false;drawSlotState(state);
            $('#slots-message').textContent='DEMO CREDITS TOPPED UP. ENJOY THE REELS.';
            $('#slots-spin-label').textContent='SPIN';$('#slots-bet').disabled=false;
        }catch(error){$('#slots-message').textContent=error.message;}
        finally{slotBusy=false;$('#slots-refill').disabled=false;$('#slots-spin').disabled=false;}
    };
    $('#slots-paytable').onclick = ()=>$('#slots-paytable-dialog').showModal();
    $('#slots-close-paytable').onclick = ()=>$('#slots-paytable-dialog').close();
    document.addEventListener('keydown',event=>{
        if(activeTaskView!=='slots'||event.code!=='Space'||event.repeat||document.querySelector('dialog[open]')||event.target.closest('input,textarea,select,button'))return;
        event.preventDefault();spinSlots();
    });
}
