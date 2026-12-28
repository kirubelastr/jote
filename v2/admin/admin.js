const $ = id => document.getElementById(id);
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter(k => k != null).map(k => typeof k === 'number' ? String(k) : k)); return e; };
const num = n => Math.round(n).toLocaleString('en-US');
const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + num(Math.abs(n));
const percent = n => `${n < 0 ? "−" : ""}${Math.abs(n * 100).toFixed(1)}%`;
const when = ms => ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' }) : 'Never';
const ago = ms => { if (!ms) return 'Never'; const m = Math.floor((Date.now() - ms) / 60_000); return m < 2 ? 'Now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} days ago`; };
const times = m => `${m / 10}×`;
const button = (text, onclick, cls) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; return b; };
let me, tab = '', timer;

async function api(path, body, quiet) {
  let r;
  try { r = await fetch('/api/' + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { ...(body && { 'Content-Type': 'application/json' }), ...(quiet && { 'X-Refresh': '1' }) } }); }
  catch { throw new Error('No answer. Open this page again to sign in. If that does not help, check that the game is running'); }
  const data = await r.json();
  if (r.status === 401 && path !== 'login') { signedOut(); throw new Error(data.error); }
  if (!r.ok) throw new Error(data.error);
  return data;
}
function table(heads, rows, empty) {
  if (!rows.length) return el('p', 'quiet', empty);
  const cls = heads.map(h => h.startsWith('#') ? 'num' : h.startsWith('~') ? 'wrap' : '');
  return el('div', 'scroll', el('table', '', el('thead', '', el('tr', '', ...heads.map((h, i) => el('th', cls[i], h.replace(/^[#~]/, ''))))),
    el('tbody', '', ...rows.map(r => el('tr', '', ...r.map((c, i) => el('td', cls[i], c)))))));
}
const days = n => new Date(Date.parse(today + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
let today = '';
function saveFile(name, heads, rows) {
  // A cell that starts like a formula gets a quote mark, so a spreadsheet never runs it. Plain numbers stay numbers.
  const cell = c => { const t = (c instanceof Node ? c.textContent : String(c)).replace(/^−(?=\d)/, '-').replace(/^([+-]?\d[\d,]*)$/, m => m.replaceAll(',', '')); return `"${(/^[=+\-@\t]/.test(t) && !/^[+-]\d+$/.test(t) ? "'" : '') + t.replaceAll('"', '""')}"`; };
  const text = '\ufeff' + [heads.map(h => h.replace(/^[#~]/, '')), ...rows].map(r => r.map(cell).join(',')).join('\r\n');
  const a = el('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = `jote-${name}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const card = (title, ...kids) => el('section', 'card', title && el('h2', '', title), ...kids);
const tile = (label, value, note) => el('div', 'tile', el('span', '', label), el('b', '', value), note && el('span', '', note));

function chart(days) {
  const NS = 'http://www.w3.org/2000/svg', W = Math.max(300, $('page').clientWidth - 34), H = 190, left = 62, bottom = 22, top = 10;
  const svg = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
  const kept = days.map(d => d.staked - d.paid), most = Math.max(...kept, 0), least = Math.min(...kept, 0), raw = (most - least) / 3 || 1;
  const p = 10 ** Math.floor(Math.log10(raw)), step = Math.max(1, [1, 2, 5, 10].map(k => k * p).find(s => s >= raw));
  const hi = Math.ceil(most / step) * step || step, lo = Math.floor(least / step) * step;
  const y = v => top + (hi - v) / (hi - lo) * (H - top - bottom), slot = (W - left) / days.length, wide = Math.min(24, slot - 8);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': 'Coins the house kept each day' }), box = el('div', 'chart'), tip = el('div', 'tip'); tip.hidden = true;
  for (let v = lo; v <= hi + step / 2; v += step) root.append(svg('line', { x1: left, x2: W, y1: y(v), y2: y(v), class: Math.abs(v) < step / 2 ? 'zero' : 'grid' }), svg('text', { x: left - 8, y: y(v) + 4, 'text-anchor': 'end' }, num(v)));
  days.forEach((d, i) => {
    const v = kept[i], x = left + slot * i + (slot - wide) / 2, h = Math.abs(y(v) - y(0)), r = Math.min(4, h), s = v < 0 ? 1 : -1, z = y(0);
    if (v) root.append(svg('path', { class: v < 0 ? 'down' : 'up', d: `M${x} ${z}v${s * (h - r)}q0 ${s * r} ${r} ${s * r}h${wide - 2 * r}q${r} 0 ${r} ${-s * r}v${-s * (h - r)}z` }));
    const date = new Date(d.day + 'T00:00').toLocaleDateString([], { month: 'short', day: 'numeric' });
    if ((days.length - 1 - i) % (W < 600 ? 4 : 2) === 0) root.append(svg('text', { x: Math.min(x + wide / 2, W - 19), y: H - 5, 'text-anchor': 'middle' }, i === days.length - 1 ? 'Today' : date));
    const hit = svg('rect', { class: 'hit', x: left + slot * i, y: 0, width: slot, height: H - bottom, tabindex: 0, 'aria-label': `${date}: house kept ${signed(v)} of ${num(d.staked)} coins bet` });
    hit.onpointerenter = hit.onfocus = () => { tip.textContent = `${date}\nHouse kept ${signed(v)}\nBet ${num(d.staked)}, paid ${num(d.paid)}`; tip.hidden = false; const at = (left + slot * (i + .5)) / W; tip.style.left = `${at * 100}%`; tip.style.transform = `translateX(${-at * 100}%)`; };
    hit.onpointerleave = hit.onblur = () => { tip.hidden = true; };
    root.append(hit);
  });
  box.append(root, tip);
  return box;
}

function confirmDo(title, text, yes, withReason, action) {
  $('confirmTitle').textContent = title; $('confirmText').textContent = text; $('confirmYes').textContent = yes; $('confirmError').textContent = ''; $('reason').value = ''; $('reasonRow').hidden = !withReason;
  $('confirmBox').querySelector('form').onsubmit = async e => {
    if (e.submitter?.value !== 'yes') return;
    e.preventDefault(); $('confirmYes').disabled = true;
    try { await action($('reason').value.trim()); $('confirmBox').close(); await open(tab); } catch (err) { $('confirmError').textContent = err.message; }
    $('confirmYes').disabled = false;
  };
  $('confirmBox').showModal();
}
const owner = () => me.role === 'owner';

async function showPlayer(id) {
  const p = await api('player?id=' + id), kept = p.staked - p.paid;
  $('playerBody').replaceChildren(el('h2', '', `${p.name}, player ${p.id} `, el('span', p.blocked ? 'tag bad' : 'tag ok', p.blocked ? 'Blocked' : 'Active')),
    el('div', 'tiles', tile('Coins now', num(p.balance)), tile('Bets', num(p.bets)), tile('Coins bet', num(p.staked)), tile('Coins won back', num(p.paid)), tile('House kept', signed(kept))),
    el('p', 'quiet', `Joined ${when(p.created)}. Last seen ${when(p.seen)}.`),
    table(['#Ticket', '#Spin', 'Time', 'Table', '#Player', '#Bet', '#Result', '#Paid'], p.recent.map(b => [betLink(b.id), b.round, when(b.created), b.code, b.seat, num(b.stake), times(b.mult), num(b.payout)]), 'No finished bets yet.'),
    ...(owner() ? [el('div', 'row', button(p.blocked ? 'Unblock player' : 'Block player', () => {
      $('playerBox').close();
      confirmDo(p.blocked ? `Unblock ${p.name}?` : `Block ${p.name}?`, p.blocked ? 'They can play again.' : 'They cannot play until you unblock them. Their coins stay, and a bet already made is still paid.', p.blocked ? 'Unblock' : 'Block', true, reason => api('block', { id: p.id, on: !p.blocked, reason }));
    }))] : []));
  if (!$('playerBox').open) $('playerBox').showModal();
}
const WHERE = { guest: 'Online', desk: 'Control desk', demo: 'Demo player', trial: 'Demo' };
const betState = b => b.status === 'open' ? ['', 'Waiting'] : b.unpaid ? ['bad', b.status === 'refunded' ? 'Give back' : 'To pay'] : b.paidAt ? ['ok', 'Paid'] : b.status === 'refunded' ? ['', 'Cancelled'] : b.payout ? ['ok', 'Won'] : ['', 'Lost'];
const tagOf = b => { const [cls, text] = betState(b); return el('span', `tag ${cls}`, text); };
const betResult = b => b.status !== 'done' ? '–' : b.mult ? times(b.mult) : 'Not picked';
async function showBet(id) {
  const b = await api('bet?id=' + id), facts = [['Where', WHERE[b.kind]], ['Player', `${b.name}${b.kind === 'guest' ? ` (number ${b.account})` : ''}, seat ${b.seat}`], ['Table', b.code], ['Spin', b.round ?? 'Not spun'], ['Bet made', when(b.created)], ['Bet', `${num(b.stake)} coins`], ['Result', betResult(b)], ['Won', b.status === 'done' ? `${num(b.payout)} coins` : '–'],
    ...(b.kind === 'desk' ? [['Ticket paid', b.paid ? `${num(b.paid.amount)} coins, ${when(b.paid.ts)}, by ${b.paid.admin}` : b.unpaid ? 'Not yet. Scan the paper ticket to pay it' : 'Nothing to pay']] : [])];
  $('betBody').replaceChildren(el('h2', '', `Ticket ${ticketNumber(b.id)} `, tagOf(b)), el('dl', 'facts', ...facts.flatMap(([k, v]) => [el('dt', '', k), el('dd', '', v)])), el('h2', '', 'Transactions'),
    table(['#Transaction', 'Time', 'What', '#Coins'], b.moves.map(m => [m.id, when(m.ts), { stake: 'Bet, player to house', payout: 'Prize, house to player', refund: 'Given back, house to player' }[m.reason], num(m.amount)]), 'None.'));
  if (!$('betBox').open) $('betBox').showModal();
}
const betLink = id => button(ticketNumber(id), e => { e.stopPropagation(); $('playerBox').close(); showBet(id).catch(fail); }, 'link');
const playerLink = (id, name) => button(name, () => showPlayer(id).catch(e => fail(e)), 'link');
const fail = e => { if (!$('app').hidden) { $('alert').textContent = e.message; $('alert').hidden = false; } };

function listPage(title, heads, load, row, empty, hint) {
  const input = el('input'), out = el('div'), more = button('Show older', () => fill(true)), note = el('p', 'quiet'); let rows = [], turn = 0;
  if (hint) { input.placeholder = hint; input.setAttribute('aria-label', hint); }
  const fill = async older => {
    const mine = ++turn;
    try {
      const got = await load(input.value.trim(), older ? rows.at(-1).id : 0), list = got.list ?? got;
      if (mine !== turn) return;
      rows = older ? [...rows, ...list] : list;
      note.textContent = ({ done: 'Real receipt. This is the spin it belongs to.', open: 'Real receipt. Its spin has not happened yet.', refunded: 'This bet was cancelled and the coins went back.', false: 'This receipt is not real.' })[got.receipt] ?? '';
      out.replaceChildren(table(heads, rows.map(row), input.value ? 'Nothing found.' : empty)); more.hidden = list.length < 50; $('alert').hidden = true;
    } catch (e) { if (mine === turn) { note.textContent = e.message; if (!older) out.replaceChildren(); more.hidden = true; } }
  };
  const form = el('form', 'row search', input, el('button', '', 'Search')); form.onsubmit = e => { e.preventDefault(); fill(); };
  const save = button('Save as file', () => saveFile(title.toLowerCase().replaceAll(' ', '-'), heads, rows.map(row)));
  $('page').replaceChildren(card('', el('div', 'top', el('h2', '', title), save), hint && form, note, out, more));
  return fill();
}

const ticketNumber = code => String(code).split('-')[0].padStart(6, '0');
function printReceipts(list) {
  $('papers').replaceChildren(...list.map(b => {
    const NS = 'http://www.w3.org/2000/svg', code = document.createElementNS(NS, 'svg'), made = {}; JsBarcode(made, b.receipt, { format: 'CODE128' });
    const bits = made.encodings.map(e => e.data).join(''), bars = document.createElementNS(NS, 'path');
    bars.setAttribute('d', [...bits.matchAll(/1+/g)].map(m => `M${m.index + 10} 0h${m[0].length}v10h-${m[0].length}z`).join('')); code.append(bars); code.setAttribute('shape-rendering', 'crispEdges');
    code.setAttribute('viewBox', `0 0 ${bits.length + 20} 10`); code.setAttribute('preserveAspectRatio', 'none');
    const rows = [['Ticket', ticketNumber(b.receipt)], ['Player', b.seat], ['Bet', `${num(b.stake)} coins`], ['Time', when(b.created)], ['Table', desk.code], ...(b.done ? [['Spin', b.round], ['Result', b.mult ? times(b.mult) : 'Not picked'], ['Paid', `${num(b.payout)} coins`]] : [['Result', 'Waiting for the spin']])];
    return el('div', 'paper', el('h2', '', 'Jote'), el('dl', '', ...rows.flatMap(([k, v]) => [el('dt', '', k), el('dd', '', v)])), code, el('p', '', b.receipt), el('p', '', 'Free coins with no cash value.'));
  }));
  $('paperBox').showModal();
}
let desk, chosen = new Set([1]), stake = 0, deskBusy = false, revealAt = 0;
function drawDesk() {
  const d = desk, may = me.role !== 'viewer', choose = d.step === 'choose', last = choose ? d.last : null, shown = last && Date.now() >= revealAt ? last : null;
  stake ||= d.stake;
  const doIt = async (path, body) => {
    if (deskBusy) return; deskBusy = true; drawDesk();
    try { desk = await api('desk/' + path, body); $('alert').hidden = true; if (path === 'bets') printReceipts(desk.bets); } catch (e) { fail(e); }
    deskBusy = false; drawDesk(); loadLatest();
  };
  const focus = document.activeElement?.closest?.('#deskCard') && document.activeElement.textContent + [...document.activeElement.parentElement.parentElement.parentElement.children].indexOf(document.activeElement.parentElement.parentElement);
  const cards = [1, 2, 3, 4].map(n => {
    const bet = (choose ? shown?.bets : d.bets)?.find(b => b.seat === n), at = shown ? shown.seats.indexOf(n) : -1, on = choose ? chosen.has(n) : !!bet;
    const pick = (label, v) => { const b = button(label, () => { v ? chosen.add(n) : chosen.delete(n); drawDesk(); }); b.setAttribute('aria-pressed', on === v); b.disabled = !choose || !may; return b; };
    const slip = button('Print receipt', () => printReceipts([bet])); slip.disabled = !bet;
    const result = !choose ? (bet ? `Bet ${num(bet.stake)}` : 'House') : shown ? (at < 0 ? 'Not picked' : times(shown.mults[at])) : '–';
    return el('div', `player${on ? ' on' : ''}${at >= 0 ? ' won' : ''}`, el('h3', '', `Player ${n}`), el('div', 'switch', pick('Player', true), pick('House', false)),
      el('div', `big${/[a-z]/i.test(result) && !bet ? ' house' : ''}`, result), el('span', 'quiet', shown ? (bet ? `Bet ${num(bet.stake)}, got ${num(bet.payout)}` : 'House played') : ' '), slip);
  });
  const stakes = d.stakes.map(v => { const b = button(num(v), () => { stake = v; drawDesk(); }); b.setAttribute('aria-pressed', (choose ? stake : d.stake) === v); b.disabled = !choose || !may; return b; });
  const go = choose ? [button(`Take bets: ${chosen.size} × ${num(stake)} coins`, () => doIt('bets', { players: [...chosen], stake }), 'main')]
    : d.step === 'ready' ? [button('Spin', () => { revealAt = Date.now() + 50_000; doIt('spin', {}); }, 'main'), button('Print all receipts', () => printReceipts(d.bets)), button('Cancel bets', () => confirmDo('Cancel these bets?', 'Scan each ticket on the Tickets page to give its coins back.', 'Cancel bets', false, async () => { desk = await api('desk/cancel', {}); }))]
    : [button('Spinning', () => {}, 'main')];
  if (choose) go[0].disabled = deskBusy || !may || !chosen.size || d.paused || Date.now() < revealAt; else if (d.step === 'spinning') go[0].disabled = true; else if (!may) go.forEach(b => b.disabled = true);
  const hint = d.paused && choose ? 'Betting is paused. Open it on the Today page.' : !choose ? (d.step === 'ready' ? 'Bets are in. Hand out the receipts, then spin.' : 'The wheel is spinning.') : Date.now() < revealAt ? 'The wheel is spinning on the big screen.' : shown ? `Result of spin ${shown.id}. Choose players and a bet for the next one.` : 'Choose who plays and the bet. The house plays the other seats.';
  const screen = el('a', 'button', 'Open big screen'); screen.href = `${me.gamePort ? `${location.protocol}//${location.hostname}:${me.gamePort}` : me.gameUrl || location.origin.replace('//jote-admin.', '//jote.')}/?watch=${d.code}`; screen.target = '_blank'; screen.rel = 'noopener';
  $('deskCard').replaceChildren(el('div', 'top', el('h2', '', 'Control desk'), screen), el('p', '', hint), el('div', 'players', ...cards), el('div', 'row stakes', el('b', '', 'Bet for each player'), ...stakes), el('div', 'row go', ...go));
  if (focus) [...$('deskCard').querySelectorAll('button')].find(b => b.textContent + [...b.parentElement.parentElement.parentElement.children].indexOf(b.parentElement.parentElement) === focus)?.focus();
}
const spinRow = r => [r.id, when(r.created), ...[1, 2, 3, 4].map(n => { const at = r.seats.indexOf(n); return at < 0 ? '–' : times(r.mults[at]); }), num(r.bets.reduce((s, b) => s + b.stake, 0)), num(r.bets.reduce((s, b) => s + b.payout, 0))];
let latestKey = '';
async function loadLatest() {
  const { list } = await api('rounds?q=' + desk.code, null, true), box = document.getElementById('latest');
  const rows = list.filter(r => Date.now() >= revealAt || r.id !== desk.last?.id).slice(0, 10), key = rows.map(r => r.id).join();
  if (!box || (key === latestKey && box.childElementCount)) return;
  latestKey = key;
  box.replaceChildren(table(['#Spin', 'Time', '#Player 1', '#Player 2', '#Player 3', '#Player 4', '#Coins bet', '#Paid out'], rows.map(spinRow), 'No spins at the desk yet.'));
}
let waitingKey = '';
function drawWaiting(list) {
  const box = document.getElementById('waiting'), key = JSON.stringify(list.map(t => ({ ...t, spinsIn: t.spinsIn && Math.ceil(t.spinsIn / 1000) })));
  if (!box || (key === waitingKey && box.childElementCount)) return;
  waitingKey = key;
  const focus = box.contains(document.activeElement) && document.activeElement.dataset.code;
  box.replaceChildren(table(['Table', 'Players who bet', '#Seated', '#Bet', 'Waiting since', 'Starts', ''], list.map(t => {
    const go = button('Start now', async () => { go.disabled = true; try { drawWaiting(await api('start', { code: t.code })); $('alert').hidden = true; } catch (e) { fail(e); } });
    go.dataset.code = t.code; go.disabled = me.role === 'viewer';
    return [t.code, el('span', '', ...t.players.flatMap((p, i) => [i ? ', ' : '', playerLink(p.id, p.name)])), t.seated, num(t.stake), when(t.since), t.spinsIn == null ? 'Needs one more player' : `In ${Math.ceil(t.spinsIn / 1000)} s`, go];
  }), 'Nobody is waiting.'));
  if (focus) box.querySelector(`[data-code="${focus}"]`)?.focus();
}
async function refreshDesk() {
  const { desk: next, waiting } = await api('control', null, true);
  if (tab !== 'Control' || deskBusy) return;
  drawWaiting(waiting);
  const changed = JSON.stringify(next) !== JSON.stringify(desk), due = revealAt && Date.now() >= revealAt;
  desk = next; if (due) revealAt = 0;
  if (changed || due) drawDesk();
  if (changed || due) await loadLatest();
}

const TICKET = {
  won: t => ['good', `Won ${num(t.amount)} coins`, 'Pay these coins and keep the ticket.', 'Mark as paid'], refund: t => ['good', `Give back ${num(t.amount)} coins`, 'These bets were cancelled.', 'Mark as given back'],
  paid: t => ['bad', 'Already paid', `${num(t.amount)} coins, ${when(t.paidAt)}, by ${t.paidBy}. Do not pay again.`], lost: () => ['', 'Did not win', 'Nothing to pay.'], open: () => ['', 'Not spun yet', 'Scan it again after the spin.'],
  online: () => ['', 'Online bet', 'The coins went to the player automatically. Nothing to pay.'], false: () => ['bad', 'Not a real ticket', 'Do not pay.'],
};
const pages = {
  async Control() {
    desk = await api('desk');
    if (tab !== 'Control') return;
    const box = el('section', 'card'); box.id = 'deskCard'; const latest = el('div'); latest.id = 'latest'; latestKey = waitingKey = ''; const waiting = el('div'); waiting.id = 'waiting';
    $('page').replaceChildren(box, card('Online tables waiting to start', waiting), card('Latest results', latest)); drawDesk(); drawWaiting(await api('waiting')); await loadLatest();
  },
  async Tickets() {
    const input = el('input'), out = el('div'), form = el('form', 'row scan', input, el('button', 'main', 'Search')); let turn = 0, last = '', at = 0;
    out.setAttribute('role', 'status'); input.id = 'scan'; input.placeholder = 'Scan a barcode, or type to search'; input.setAttribute('aria-label', 'Scan or search'); input.autocomplete = 'off'; input.autocapitalize = 'none'; input.spellcheck = false;
    const show = t => {
      const [cls, title, text, act] = TICKET[t.state](t), go = act && me.role !== 'viewer' && button(act, async () => {
        go.disabled = true;
        try { const paid = await api('ticket/pay', { code: t.code }); out.replaceChildren(el('div', 'ticket good', el('b', '', 'Done'), el('p', '', `Ticket ${ticketNumber(paid.code)}: ${num(paid.amount)} coins. Ready for the next ticket.`))); input.value = last = ''; } catch (e) { go.disabled = false; go.before(el('p', 'error', e.message)); if (!/^No answer/.test(e.message)) check(t.code); }
        input.focus();
      }, 'main');
      out.replaceChildren(el('div', `ticket ${cls}`, el('b', '', title), el('p', '', text), t.code ? table(['#Ticket', '#Player', '#Bet', '#Result', '#Spin', 'Time'], [[ticketNumber(t.code), t.seat, num(t.stake), t.round ? (t.mult ? times(t.mult) : 'Not picked') : '–', t.round ?? '–', when(t.created)]]) : null, go || null));
    };
    const check = async code => {
      const mine = ++turn; out.replaceChildren(el('p', 'quiet', 'Checking'));
      try { const t = await api('ticket?code=' + encodeURIComponent(code)); if (mine === turn) show(t); } catch (e) { if (mine === turn) out.replaceChildren(el('div', 'ticket bad', el('b', '', 'Not checked'), el('p', '', e.message))); }
      if (mine === turn) input.select();
    };
    // Most scanners press Enter at the end, but not all. A complete code is checked either way, and once only.
    const send = () => { const code = input.value.trim(); if (!/^\d+-/.test(code)) { turn++; out.replaceChildren(); fill(); return; } if ((code === last && Date.now() - at < 1000)) return; last = code; at = Date.now(); check(code); };
    form.onsubmit = e => { e.preventDefault(); send(); }; input.oninput = () => { if (/^\s*\d+-[0-9a-f]{16}\s*$/i.test(input.value)) send(); };
    const pick = (label, list) => { const s = el('select', '', ...list.map(([v, t]) => { const o = el('option', '', t); o.value = v; return o; })); s.onchange = () => fill(); return [s, el('label', '', label, s)]; }, day = label => { const i = el('input'); i.type = 'date'; i.onchange = () => fill(); return [i, el('label', '', label, i)]; };
    const [state, stateBox] = pick('State', [['', 'All'], ['unpaid', 'Still to pay'], ['paid', 'Ticket paid'], ['won', 'Won'], ['lost', 'Lost'], ['open', 'Waiting'], ['cancelled', 'Cancelled']]), [where, whereBox] = pick('Where', [['', 'All'], ['desk', 'Control desk'], ['online', 'Online'], ['demo', 'Demo']]), [from, fromBox] = day('From'), [to, toBox] = day('To');
    const clear = button('Clear', () => { input.value = state.value = where.value = from.value = to.value = last = ''; turn++; out.replaceChildren(); fill(); input.focus(); }), filters = el('div', 'row', stateBox, whereBox, fromBox, toBox, clear), list = el('div'), more = button('Show older', () => fill(true)); filters.id = 'ticketFilters'; list.id = 'tickets';
    const heads = ['#Ticket', '#Transaction', 'Time', 'Where', 'Player', '#Spin', '#Bet', '#Result', '#Won', 'State']; let rows = [], load = 0;
    const row = b => [betLink(b.id), b.tx ?? '–', when(b.created), WHERE[b.kind], b.name, b.round ?? '–', num(b.stake), betResult(b), b.status === 'done' ? num(b.payout) : '–', tagOf(b)];
    async function fill(older) {
      const mine = ++load, q = input.value.trim();
      try {
        const got = await api('bets?' + new URLSearchParams({ q: /^\d+-/.test(q) ? '' : q, state: state.value, where: where.value, from: from.value, to: to.value, before: older ? rows.at(-1).id : 0 }));
        if (mine !== load) return;
        rows = older ? [...rows, ...got] : got; more.hidden = got.length < 50; $('alert').hidden = true;
        list.replaceChildren(table(heads, rows.map(row), 'Nothing found.')); [...list.querySelectorAll('tbody tr')].forEach((tr, i) => { tr.onclick = () => showBet(rows[i].id).catch(fail); });
      } catch (e) { if (mine === load) { list.replaceChildren(el('p', 'error', e.message)); more.hidden = true; } }
    }
    $('page').replaceChildren(card('Tickets', el('p', 'quiet', 'Scan a paper ticket to check and pay it. Or type a ticket, transaction or spin number, a player name or a table code.'), form, out, filters),
      card('', el('div', 'top', el('h2', '', 'All bets'), button('Save as file', () => saveFile('tickets', heads, rows.map(row)))), el('p', 'quiet', 'Click a row to see everything about it.'), list, more)); input.focus(); await fill();
  },
  async Money(from, to) {
    const o = await api(`money?from=${from ?? ''}&to=${to ?? from ?? ''}`);
    if (tab !== 'Money') return;
    today = o.today; const t = o.total, gain = t.staked - t.paid, month = today.slice(0, 8) + '01';
    const range = [['Today', today, today], ['Yesterday', days(-1), days(-1)], ['Last 7 days', days(-6), today], ['Last 30 days', days(-29), today], ['This month', month, today]];
    const go = (a, b) => pages.Money(a, b).then(() => { $('alert').hidden = true; }).catch(fail);
    const picks = range.map(([name, a, b]) => { const x = button(name, () => go(a, b)); x.setAttribute('aria-pressed', a === o.from && b === o.to); return x; });
    const date = (v, label) => { const i = el('input'); i.type = 'date'; i.value = v; i.max = today; i.required = true; i.setAttribute('aria-label', label); return i; }, a = date(o.from, 'First day'), b = date(o.to, 'Last day');
    const form = el('form', 'row', a, el('span', '', 'to'), b, el('button', '', 'Show')); form.onsubmit = e => { e.preventDefault(); go(a.value, b.value); };
    const heads = ['Day', '#Spins', '#Bets', '#Coins bet', '#Paid out', '#House gain', '#Gain %', '#Online gain', '#Desk gain', '#Tickets paid', 'Checked'];
    const row = (name, d, right) => { const g = d.staked - d.paid, k = d.deskStaked - d.deskPaid; return [name, num(d.spins), num(d.bets), num(d.staked), num(d.paid), signed(g), d.staked ? percent(g / d.staked) : '–', signed(g - k), signed(k), num(d.handedOut), right ? 'Correct' : 'Wrong']; };
    const lines = [...o.days].reverse().map(d => row(d.day, d, d.correct)), sum = row('Total', t, o.correct), box = table(heads, [...lines, sum], ''); box.querySelector('tbody').lastElementChild.className = 'sum';
    $('page').replaceChildren(card('Money', el('div', 'row', ...picks), el('div', 'row stakes', form)),
      el('div', 'tiles', tile('Coins bet', num(t.staked), `${num(t.bets)} bets, ${num(t.spins)} spins`), tile('Paid out', num(t.paid), t.staked ? `${percent(t.paid / t.staked)} of bets` : 'No bets'), tile('House gain', signed(gain), t.staked ? `${percent(gain / t.staked)} of bets` : 'No bets'),
        tile('Online players', signed(gain - t.deskStaked + t.deskPaid), `${num(t.staked - t.deskStaked)} bet, ${num(t.paid - t.deskPaid)} paid`), tile('Control desk', signed(t.deskStaked - t.deskPaid), `${num(t.deskStaked)} bet, ${num(t.deskPaid)} won`), tile('Tickets paid', num(t.handedOut), `${num(t.tickets)} tickets. Still to pay, all days: ${num(o.waiting.amount)} (${num(o.waiting.n)})`)),
      card('', el('div', 'top', el('h2', '', 'Each day'), button('Save as file', () => saveFile(`money-${o.from}-to-${o.to}`, heads, [...lines, sum]))), box,
        el('p', 'quiet', `${o.correct ? 'Every bet and prize here was compared with the coin record, and they match.' : 'Some amounts do not match the coin record. Use "Check every coin" on the Today page.'} A bet counts on the day of its spin. ${t.demoStaked ? `Demo, not counted above: ${num(t.demoStaked)} bet, ${num(t.demoPaid)} paid.` : ''}`)));
  },
  async Today(quiet) {
    const o = await api('overview', null, quiet), d = o.days.at(-1), h = o.health, kept = d.staked - d.paid, week = o.days.slice(-14).reduce((s, x) => ({ staked: s.staked + x.staked, paid: s.paid + x.paid }), { staked: 0, paid: 0 });
    if (tab !== 'Today') return;
    $('alert').hidden = !o.ledgerProblems;
    if (o.ledgerProblems) $('alert').textContent = 'The coin record does not add up, so betting is locked. Press "Check every coin" below to check it again.';
    const spots = document.activeElement?.closest?.('#page') ? [...$('page').querySelectorAll('button, .hit')].indexOf(document.activeElement) : -1;
    $('page').replaceChildren(
      el('section', 'card status', el('div', '', el('b', '', o.ledgerProblems ? 'Betting is locked' : o.paused ? 'Betting is paused' : 'Betting is open'), el('p', '', o.paused ? 'Nobody can bet. Bets already made were finished and paid.' : `${num(o.openBets)} bets waiting to spin.`)),
        owner() ? button(o.paused ? 'Open betting' : 'Pause betting', () => confirmDo(o.paused ? 'Open betting?' : 'Pause betting?', o.paused ? 'Players can bet again right away.' : 'New bets stop right away. Bets already made still spin and get paid.', o.paused ? 'Open betting' : 'Pause betting', false, () => api('pause', { on: !o.paused })), o.paused ? 'main' : '') : null),
      el('div', 'tiles', tile('Playing now', num(o.playing), `Tables in use: ${num(o.tables)}`), tile('New players today', num(o.joined), `${num(o.players)} in total`), tile('Spins today', num(d.spins), `${num(d.bets)} bets, ${num(d.players)} players`),
        tile('Coins bet today', num(d.staked), `${num(d.paid)} paid out`), tile('House gain today', signed(kept), d.staked ? `${percent(kept / d.staked)} of bets` : 'No bets yet'), tile('House has', num(o.house.balance), `${signed(o.house.sinceStart)} since the start, demo included`)),
      card('Coins the house kept, last 14 days', chart(o.days), el('p', 'quiet', `${week.staked ? `So far ${percent(1 - week.paid / week.staked)}. ` : ''}The wheel is built to keep about ${percent(o.expectedKeep)} over many spins. Single days go up and down.`)),
      card('', el('div', 'top', el('h2', '', 'Day by day'), button('Any day', () => open('Money'))), table(['Day', '#Players', '#Spins', '#Coins bet', '#Paid out', '#House kept', '#Kept %'], [...o.days].reverse().filter(x => x.bets).map(x => [x.day, num(x.players), num(x.spins), num(x.staked), num(x.paid), signed(x.staked - x.paid), percent(1 - x.paid / x.staked)]), 'No finished bets in the last 14 days.')),
      card('System health', owner() ? el('div', 'row', button('Check every coin', async e => { const b = e.target; b.disabled = true; b.textContent = 'Checking'; try { const r = await api('check', {}); b.textContent = r.problems ? `${r.problems} problems found` : 'Every coin is correct'; } catch (err) { b.textContent = err.message; } })) : null, table(['Check', 'Now'], [['Coin record', el('span', o.ledgerProblems ? 'tag bad' : 'tag ok', o.ledgerProblems ? 'Problem' : 'Correct at start')], ['Running since', when(h.startedAt)], ['Backups', h.cloud ? 'Cloudflare keeps the last 30 days' : `Last one ${when(h.lastBackup)}`],
        ['Warnings and errors today', num(o.problemsToday)], ['Requests in the last hour', `${num(h.hour.requests)}, ${num(h.hour.refused)} refused, ${num(h.hour.errors)} failed`], ...(h.cloud ? [] : [['Answer time', `${h.typicalMs} ms usual, ${h.slowMs} ms slow`], ['Memory', `${num(h.memoryMb)} MB`]]), ['Database', `${h.databaseMb} MB`]])));
    if (spots >= 0) $('page').querySelectorAll('button, .hit')[spots]?.focus();
  },
  Players: () => listPage('Players', ['#Number', 'Name', '#Coins', 'Joined', 'Last seen', 'State'], (q, before) => api(`players?q=${encodeURIComponent(q)}&before=${before}`),
    p => [p.id, playerLink(p.id, p.name), num(p.balance), when(p.created), ago(p.seen), el('span', p.blocked ? 'tag bad' : 'tag ok', p.blocked ? 'Blocked' : 'Active')], 'No players yet.', 'Name or player number'),
  Spins: () => listPage('Spins', ['#Spin', 'Time', 'Table', '#Player 1', '#Player 2', '#Player 3', '#Player 4', 'Bets'], (q, before) => api(`rounds?q=${encodeURIComponent(q)}&before=${before}`),
    r => [r.id, when(r.created), r.code, ...[1, 2, 3, 4].map(n => { const at = r.seats.indexOf(n); return at < 0 ? '–' : times(r.mults[at]); }), el('span', '', ...r.bets.flatMap((b, i) => [i ? '; ' : '', betLink(b.id), `, Player ${b.seat}`, ...(b.name === `Player ${b.seat}` ? [] : [' (', playerLink(b.account, b.name), ')']), ` bet ${num(b.stake)}, got ${num(b.payout)}`]))], 'No spins yet.', 'Receipt, spin number, table code or date (2027-01-31)'),
  Problems: () => listPage('Warnings and errors', ['Time', 'Level', 'What happened', '~Details'], (_, before) => api(`events?before=${before}`),
    e => [when(e.ts), el('span', e.level === 'error' ? 'tag bad' : 'tag', e.level === 'error' ? 'Error' : 'Warning'), e.event, e.detail === '{}' ? '' : e.detail], 'Nothing has gone wrong.'),
  'Admin record': () => listPage('What admins did', ['Time', 'Admin', 'Action', '~Details'], (_, before) => api(`actions?before=${before}`),
    a => [when(a.ts), a.admin, a.action, a.detail], 'Nothing yet.'),
  async Admins() {
    const { list, owners, asked } = await api('admins');
    if (tab !== 'Admins') return;
    const name = el('input'), role = el('select', '', ...['cashier', 'viewer', 'owner'].map(r => el('option', '', r))), note = el('p');
    name.placeholder = 'Name'; name.setAttribute('aria-label', 'Name'); name.maxLength = 20; name.required = true; role.setAttribute('aria-label', 'Role'); note.setAttribute('role', 'status');
    const told = async ({ password, name: n, waiting }) => { await pages.Admins(); $('page').querySelector('[role=status]').textContent = waiting ? 'Another owner has to approve this. It waits here for one day.' : password ? `First password for ${n}: ${password}  Write it down now. It cannot be shown again, and they choose their own when they sign in.` : ''; };
    const answer = (a, yes) => button(yes ? 'Approve' : a.asked_by === me.name ? 'Take back' : 'Refuse', async () => { try { told(await api('approve', { id: a.id, yes })); } catch (e) { note.textContent = e.message; } }, yes ? 'main' : '');
    const save = async (n, r) => { try { told(await api('admins', { name: n, role: r })); } catch (e) { note.textContent = e.message; } };
    const form = el('form', 'row search', name, role, el('button', 'main', 'Add admin')); form.onsubmit = e => { e.preventDefault(); save(name.value.trim(), role.value); };
    $('page').replaceChildren(card('Admins', el('p', 'quiet', 'Viewers look. Cashiers also run the control desk, pay tickets and start waiting tables. Owners can do everything here, but changing an owner needs a second owner.'), owners < 2 ? el('p', '', el('span', 'tag bad', 'Add a second owner'), ' Until a second owner has signed in, one person controls all admins.') : null, form, note,
      asked.length ? table(['Waiting for a second owner', 'Asked by', 'Time', ''], asked.map(a => [a.action === 'remove' ? `Remove ${a.name}` : `New password for ${a.name} as ${a.role}`, a.asked_by, when(a.ts), el('span', 'row', a.asked_by === me.name ? null : answer(a, true), answer(a, false))])) : null,
      table(['Name', 'Role', ''], list.map(a => [a.name, a.role, el('span', 'row', a.name === me.name ? null : button('New password', () => confirmDo(`New password for ${a.name}?`, 'The old password stops working and they are signed out.', 'Make new password', false, async () => { setTimeout(() => save(a.name, a.role)); })),
        a.name === me.name ? null : button('Remove', () => confirmDo(`Remove ${a.name}?`, 'They are signed out and cannot sign in again.', 'Remove', false, async () => { const r = await api('admins/remove', { name: a.name }); setTimeout(() => told(r).catch(fail)); })))]), 'No admins.')));
  },
};
async function open(name) {
  tab = name;
  for (const b of $('tabs').children) b.textContent === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  try { await pages[name](); } catch (e) { fail(e); }
}
let slow;
function signedOut() { clearInterval(timer); clearInterval(slow); for (const d of document.querySelectorAll('dialog[open]')) d.close(); $('app').hidden = true; $('page').replaceChildren(); $('login').hidden = false; $('name').focus(); }
function signedIn(who) {
  me = who; for (const b of $('tabs').children) b.hidden = b.textContent === 'Admins' && !owner();
  $('login').hidden = true; $('app').hidden = false; $('me').textContent = `${me.name} (${me.role})`;
  clearInterval(timer); timer = setInterval(() => { if (tab === 'Control' && !document.hidden) refreshDesk().catch(fail); }, 2000);
  clearInterval(slow); slow = setInterval(() => { if (tab === 'Today' && !document.hidden && !document.querySelector('dialog[open]')) pages.Today(true).catch(fail); }, 10_000);
  if (me.fresh) { clearInterval(timer); clearInterval(slow); $('page').replaceChildren(); choosePassword(); return; }
  open(me.role === 'viewer' ? 'Today' : 'Control');
}
function choosePassword() {
  $('passBox').querySelector('form').reset(); $('passError').textContent = ''; $('passClose').textContent = me.fresh ? 'Sign out' : 'Cancel';
  $('passText').textContent = me.fresh ? 'Someone else made your first password. Choose one that only you know.' : 'You sign in again afterwards.'; $('passBox').showModal();
}
$('passOpen').onclick = choosePassword;
$('passBox').oncancel = e => { if (me.fresh) e.preventDefault(); };
$('passClose').onclick = () => me.fresh ? $('logout').click() : $('passBox').close();
$('passBox').querySelector('form').onsubmit = async e => {
  e.preventDefault(); const b = e.submitter ?? $('passClose').nextElementSibling;
  if ($('newPass').value !== $('againPass').value) { $('passError').textContent = 'The new passwords are not the same.'; return; }
  b.disabled = true;
  try { await api('password', { old: $('oldPass').value, next: $('newPass').value }); e.target.reset(); signedOut(); $('loginError').textContent = 'Password changed. Sign in with the new one.'; } catch (err) { $('passError').textContent = err.message; }
  b.disabled = false;
};
// A scanner types like a keyboard, so the ticket box has to be ready wherever the last click was.
document.addEventListener('keydown', e => { if (tab === 'Tickets' && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && !e.target.closest('input, dialog')) { const i = document.getElementById('scan'); if (i) { i.value = ''; i.focus(); } } });
$('tabs').append(...Object.keys(pages).map(n => button(n, () => open(n))));
$('login').onsubmit = async e => {
  e.preventDefault(); $('loginError').textContent = '';
  const b = $('login').querySelector('button'); b.disabled = true;
  try { const who = await api('login', { name: $('name').value, password: $('password').value }); $('password').value = ''; signedIn(who); } catch (err) { $('loginError').textContent = err.message; }
  b.disabled = false;
};
$('logout').onclick = async () => { try { await api('logout', {}); signedOut(); } catch (e) { fail(e); } };
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
$('printNow').onclick = () => print();
try { signedIn(await api('me')); } catch (e) { signedOut(); if (e.message !== 'Please sign in') $('loginError').textContent = e.message; }
