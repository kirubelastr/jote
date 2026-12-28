const $ = id => document.getElementById(id);
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter(k => k != null).map(k => typeof k === 'number' ? String(k) : k)); return e; };
const num = n => Math.round(n).toLocaleString('en-US');
const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + num(Math.abs(n));
const percent = n => `${(n * 100).toFixed(1)}%`;
const when = ms => ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' }) : 'Never';
const ago = ms => { if (!ms) return 'Never'; const m = Math.floor((Date.now() - ms) / 60_000); return m < 2 ? 'Now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} days ago`; };
const times = m => `${m / 10}×`;
const button = (text, onclick, cls) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; return b; };
let me, tab = '', timer;

async function api(path, body, quiet) {
  let r;
  try { r = await fetch('/api/' + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { ...(body && { 'Content-Type': 'application/json' }), ...(quiet && { 'X-Refresh': '1' }) } }); }
  catch { throw new Error('The game is not answering. Is it running?'); }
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
    table(['Spin', 'Time', 'Table', '#Player', '#Bet', '#Result', '#Paid'], p.recent.map(b => [String(b.round), when(b.created), b.code, b.seat, num(b.stake), times(b.mult), num(b.payout)]), 'No finished bets yet.'),
    ...(owner() ? [el('div', 'row', button(p.blocked ? 'Unblock player' : 'Block player', () => {
      $('playerBox').close();
      confirmDo(p.blocked ? `Unblock ${p.name}?` : `Block ${p.name}?`, p.blocked ? 'They can play again.' : 'They cannot play until you unblock them. Their coins stay, and a bet already made is still paid.', p.blocked ? 'Unblock' : 'Block', true, reason => api('block', { id: p.id, on: !p.blocked, reason }));
    }))] : []));
  if (!$('playerBox').open) $('playerBox').showModal();
}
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
  const save = button('Save as file', () => {
    // A cell that starts like a formula gets a quote mark, so a spreadsheet never runs it.
    const cell = c => { const t = c instanceof Node ? c.textContent : String(c); return `"${(/^[=+\-@\t]/.test(t) ? "'" : '') + t.replaceAll('"', '""')}"`; };
    const text = '\ufeff' + [heads.map(h => h.replace(/^[#~]/, '')), ...rows.map(row)].map(r => r.map(cell).join(',')).join('\r\n');
    const a = el('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = `jote-${title.toLowerCase().replaceAll(' ', '-')}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('page').replaceChildren(card('', el('div', 'top', el('h2', '', title), save), hint && form, note, out, more));
  return fill();
}

function printReceipts(list) {
  $('papers').replaceChildren(...list.map(b => {
    const NS = 'http://www.w3.org/2000/svg', code = document.createElementNS(NS, 'svg'), made = {}; JsBarcode(made, b.receipt, { format: 'CODE128' });
    const bits = made.encodings.map(e => e.data).join(''), bars = document.createElementNS(NS, 'path');
    bars.setAttribute('d', [...bits.matchAll(/1+/g)].map(m => `M${m.index + 10} 0h${m[0].length}v10h-${m[0].length}z`).join('')); code.append(bars); code.setAttribute('shape-rendering', 'crispEdges');
    code.setAttribute('viewBox', `0 0 ${bits.length + 20} 10`); code.setAttribute('preserveAspectRatio', 'none');
    const rows = [['Player', b.seat], ['Bet', `${num(b.stake)} coins`], ['Time', when(b.created)], ['Table', desk.code], ...(b.done ? [['Spin', b.round], ['Result', b.mult ? times(b.mult) : 'Not picked'], ['Paid', `${num(b.payout)} coins`]] : [['Result', 'Waiting for the spin']])];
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
    : d.step === 'ready' ? [button('Spin', () => { revealAt = Date.now() + 50_000; doIt('spin', {}); }, 'main'), button('Print all receipts', () => printReceipts(d.bets)), button('Cancel bets', () => confirmDo('Cancel these bets?', 'The coins go back and the receipts stop being valid.', 'Cancel bets', false, async () => { desk = await api('desk/cancel', {}); }))]
    : [button('Spinning', () => {}, 'main')];
  if (choose) go[0].disabled = deskBusy || !may || !chosen.size || d.paused || Date.now() < revealAt; else if (d.step === 'spinning') go[0].disabled = true; else if (!may) go.forEach(b => b.disabled = true);
  const hint = d.paused && choose ? 'Betting is paused. Open it on the Today page.' : !choose ? (d.step === 'ready' ? 'Bets are in. Hand out the receipts, then spin.' : 'The wheel is spinning.') : Date.now() < revealAt ? 'The wheel is spinning on the big screen.' : shown ? `Result of spin ${shown.id}. Choose players and a bet for the next one.` : 'Choose who plays and the bet. The house plays the other seats.';
  const screen = el('a', 'button', 'Open big screen'); screen.href = `${location.protocol}//${location.hostname}:${me.gamePort}/?watch=${d.code}`; screen.target = '_blank'; screen.rel = 'noopener';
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
  const [next, waiting] = await Promise.all([api('desk', null, true), api('waiting', null, true)]);
  if (tab !== 'Control' || deskBusy) return;
  drawWaiting(waiting);
  const changed = JSON.stringify(next) !== JSON.stringify(desk), due = revealAt && Date.now() >= revealAt;
  desk = next; if (due) revealAt = 0;
  if (changed || due) drawDesk();
  if (changed || due) await loadLatest();
}

const pages = {
  async Control() {
    desk = await api('desk');
    if (tab !== 'Control') return;
    const box = el('section', 'card'); box.id = 'deskCard'; const latest = el('div'); latest.id = 'latest'; latestKey = waitingKey = ''; const waiting = el('div'); waiting.id = 'waiting';
    $('page').replaceChildren(box, card('Online tables waiting to start', waiting), card('Latest results', latest)); drawDesk(); drawWaiting(await api('waiting')); await loadLatest();
  },
  async Today(quiet) {
    const o = await api('overview', null, quiet), d = o.days.at(-1), h = o.health, kept = d.staked - d.paid, week = o.days.slice(-14).reduce((s, x) => ({ staked: s.staked + x.staked, paid: s.paid + x.paid }), { staked: 0, paid: 0 });
    if (tab !== 'Today') return;
    $('alert').hidden = !o.ledgerProblems;
    if (o.ledgerProblems) $('alert').textContent = 'The coin record does not add up, so betting is locked. Run: npm run audit-ledger';
    const spots = document.activeElement?.closest?.('#page') ? [...$('page').querySelectorAll('button, .hit')].indexOf(document.activeElement) : -1;
    $('page').replaceChildren(
      el('section', 'card status', el('div', '', el('b', '', o.ledgerProblems ? 'Betting is locked' : o.paused ? 'Betting is paused' : 'Betting is open'), el('p', '', o.paused ? 'Nobody can bet. Bets already made were finished and paid.' : `${num(o.openBets)} bets waiting to spin.`)),
        owner() ? button(o.paused ? 'Open betting' : 'Pause betting', () => confirmDo(o.paused ? 'Open betting?' : 'Pause betting?', o.paused ? 'Players can bet again right away.' : 'New bets stop right away. Bets already made still spin and get paid.', o.paused ? 'Open betting' : 'Pause betting', false, () => api('pause', { on: !o.paused })), o.paused ? 'main' : '') : null),
      el('div', 'tiles', tile('Playing now', num(o.playing), `Tables in use: ${num(o.tables)}`), tile('New players today', num(o.joined), `${num(o.players)} in total`), tile('Spins today', num(d.spins), `${num(d.bets)} bets, ${num(d.players)} players`),
        tile('Coins bet today', num(d.staked), `${num(d.paid)} paid out`), tile('House kept today', signed(kept), d.staked ? `${percent(kept / d.staked)} of bets` : 'No bets yet'), tile('House has', num(o.house.balance), `${signed(o.house.sinceStart)} since the start`)),
      card('Coins the house kept, last 14 days', chart(o.days), el('p', 'quiet', `${week.staked ? `So far ${percent(1 - week.paid / week.staked)}. ` : ''}The wheel is built to keep about ${percent(o.expectedKeep)} over many spins. Single days go up and down.`)),
      card('Day by day', table(['Day', '#Players', '#Spins', '#Coins bet', '#Paid out', '#House kept', '#Kept %'], [...o.days].reverse().filter(x => x.bets).map(x => [x.day, num(x.players), num(x.spins), num(x.staked), num(x.paid), signed(x.staked - x.paid), percent(1 - x.paid / x.staked)]), 'No finished bets in the last 14 days.')),
      card('System health', table(['Check', 'Now'], [['Coin record', el('span', o.ledgerProblems ? 'tag bad' : 'tag ok', o.ledgerProblems ? 'Problem' : 'Correct at start')], ['Running since', when(h.startedAt)], ['Last backup', when(h.lastBackup)],
        ['Warnings and errors today', num(o.problemsToday)], ['Requests in the last hour', `${num(h.hour.requests)}, ${num(h.hour.refused)} refused, ${num(h.hour.errors)} failed`], ['Answer time', `${h.typicalMs} ms usual, ${h.slowMs} ms slow`], ['Memory', `${num(h.memoryMb)} MB`], ['Database', `${h.databaseMb} MB`]])));
    if (spots >= 0) $('page').querySelectorAll('button, .hit')[spots]?.focus();
  },
  Players: () => listPage('Players', ['#Number', 'Name', '#Coins', 'Joined', 'Last seen', 'State'], (q, before) => api(`players?q=${encodeURIComponent(q)}&before=${before}`),
    p => [p.id, playerLink(p.id, p.name), num(p.balance), when(p.created), ago(p.seen), el('span', p.blocked ? 'tag bad' : 'tag ok', p.blocked ? 'Blocked' : 'Active')], 'No players yet.', 'Name or player number'),
  Spins: () => listPage('Spins', ['#Spin', 'Time', 'Table', '#Player 1', '#Player 2', '#Player 3', '#Player 4', 'Bets'], (q, before) => api(`rounds?q=${encodeURIComponent(q)}&before=${before}`),
    r => [r.id, when(r.created), r.code, ...[1, 2, 3, 4].map(n => { const at = r.seats.indexOf(n); return at < 0 ? '–' : times(r.mults[at]); }), el('span', '', ...r.bets.flatMap((b, i) => [i ? '; ' : '', `Player ${b.seat}`, ...(b.name === `Player ${b.seat}` ? [] : [' (', playerLink(b.account, b.name), ')']), ` bet ${num(b.stake)}, got ${num(b.payout)}`]))], 'No spins yet.', 'Receipt, spin number, table code or date (2027-01-31)'),
  Problems: () => listPage('Warnings and errors', ['Time', 'Level', 'What happened', '~Details'], (_, before) => api(`events?before=${before}`),
    e => [when(e.ts), el('span', e.level === 'error' ? 'tag bad' : 'tag', e.level === 'error' ? 'Error' : 'Warning'), e.event, e.detail === '{}' ? '' : e.detail], 'Nothing has gone wrong.'),
  'Admin record': () => listPage('What admins did', ['Time', 'Admin', 'Action', '~Details'], (_, before) => api(`actions?before=${before}`),
    a => [when(a.ts), a.admin, a.action, a.detail], 'Nothing yet.'),
};
async function open(name) {
  tab = name;
  for (const b of $('tabs').children) b.textContent === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  try { await pages[name](); } catch (e) { fail(e); }
}
let slow;
function signedOut() { clearInterval(timer); clearInterval(slow); for (const d of document.querySelectorAll('dialog[open]')) d.close(); $('app').hidden = true; $('page').replaceChildren(); $('login').hidden = false; $('name').focus(); }
function signedIn(who) {
  me = who; $('login').hidden = true; $('app').hidden = false; $('me').textContent = `${me.name} (${me.role})`;
  clearInterval(timer); timer = setInterval(() => { if (tab === 'Control' && !document.hidden) refreshDesk().catch(fail); }, 1000);
  clearInterval(slow); slow = setInterval(() => { if (tab === 'Today' && !document.hidden && !document.querySelector('dialog[open]')) pages.Today(true).catch(fail); }, 5000);
  open(me.role === 'viewer' ? 'Today' : 'Control');
}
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
