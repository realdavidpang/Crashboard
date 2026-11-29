let dailyLastPoll = 0, dailyLoading = false;

function dailyDate(value, withTime = false) {
    const date = value ? new Date(value) : null;
    if (!date || !Number.isFinite(date.getTime())) return '';
    return new Intl.DateTimeFormat(undefined, {
        month: 'short', day: 'numeric',
        ...(withTime ? {hour: 'numeric', minute: '2-digit', timeZoneName: 'short'} : {})
    }).format(date);
}

function externalLink(label, url, className = '') {
    try {
        const parsed = new URL(url);
        if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) {
            const link = node('a', className, label);
            link.href = parsed.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            return link;
        }
    } catch { /* Optional URL. */ }
    return node('span', className, label);
}

function renderDaily(data) {
    const quote = data?.quote;
    $('.daily-quote').hidden = !quote?.text;
    if (quote?.text) {
        $('#daily-quote-text').textContent = '“' + quote.text + '”';
        const author = quote.author ? externalLink('— ' + quote.author, quote.url) : '';
        $('#daily-quote-author').replaceChildren(author);
    }

    const stock = data?.stock, headlines = data?.headlines ?? [];
    const hasStock = !!stock?.symbol && Number.isFinite(stock.price);
    const hasNews = headlines.length > 0;
    $('#daily-brief').hidden = !hasStock && !hasNews;
    if (!hasStock && !hasNews) return;

    const updated = dailyDate(data.updated_at, true);
    $('#daily-edition').textContent = updated ? 'Updated ' + updated : '';
    $('#daily-brief-grid').classList.toggle('single-section', !hasStock || !hasNews);
    $('#daily-stock').hidden = !hasStock;
    if (hasStock) {
        const currency = /^[A-Z]{3}$/.test(stock.currency) ? stock.currency : 'USD';
        $('#daily-stock-heading').textContent = stock.symbol + ' · ' + currency;
        $('#daily-stock-price').textContent = new Intl.NumberFormat(undefined, {style: 'currency', currency}).format(stock.price);
        const change = $('#daily-stock-change');
        change.className = 'daily-stock-change';
        change.textContent = '';
        if (Number.isFinite(stock.change_percent)) {
            const positive = stock.change_percent >= 0;
            change.textContent = (positive ? '▲ +' : '▼ ') + stock.change_percent.toFixed(2) + '%';
            change.classList.add(positive ? 'positive' : 'negative');
        }
        const time = dailyDate(stock.market_at, true);
        $('#daily-stock-asof').textContent = time ? 'Market quote: ' + time : '';
    }
    $('#daily-news').hidden = !hasNews;
    $('#daily-news-count').hidden = !hasNews;
    $('#daily-news-count').textContent = headlines.length === 1 ? '1 headline' : headlines.length + ' headlines';
    const list = $('#daily-headlines');
    list.replaceChildren();
    headlines.forEach((item, index) => {
        const row = node('li', 'daily-headline');
        row.append(node('span', 'daily-news-number', String(index + 1).padStart(2, '0')));
        const content = node('div', 'daily-news-content');
        const meta = node('div', 'daily-news-meta');
        meta.append(node('span', 'daily-news-category', item.category ?? ''),
            node('span', '', [item.source, dailyDate(item.published_at)].filter(Boolean).join(' · ')));
        content.append(meta, externalLink(item.title, item.url, 'daily-news-link'));
        row.append(content);
        list.append(row);
    });
}

async function loadDaily() {
    if (dailyLoading || Date.now() - dailyLastPoll < 60000) return;
    dailyLoading = true;
    dailyLastPoll = Date.now();
    try { renderDaily(await api('/api/daily')); }
    catch { renderDaily(null); }
    finally { dailyLoading = false; }
}
