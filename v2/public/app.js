import { publicDraw, recompute } from './verify.js';
import { Wheels, times, wheels } from './wheel.js';

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const num = n => n.toLocaleString('en-US');
const memory = {
  get: k => { try { return localStorage.getItem('jote.' + k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem('jote.' + k) : localStorage.setItem('jote.' + k, v); } catch { /* private mode */ } },
};
/** The big screen for the control desk only watches: no coins, no buttons. */
const watching = new URLSearchParams(location.search).get('watch');
if (watching) document.body.classList.add('watch');
const ready = () => watching ? 'Waiting for bets' : 'Tap a player seat, then bet';
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const motion = (e, frames, options) => calm.matches ? null : e.animate(frames, options);
const middle = e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
/** A chip or coin that flies over the page from one point to another. */
function fly(piece, from, to, ms, delay = 0) {
  if (calm.matches || document.hidden) return Promise.resolve();
  piece.classList.add('flying'); document.body.append(piece);
  const [x, y] = from, [a, b] = to, half = piece.offsetWidth / 2, at = (px, py, s, turn) => `translate(${px - half}px, ${py - half}px) scale(${s}) rotate(${turn}deg)`;
  const run = piece.animate([{ transform: at(x, y, 1, 0), opacity: 1 }, { transform: at((x + a) / 2, Math.min(y, b) - 40, 1.25, 200), opacity: 1, offset: .5 }, { transform: at(a, b, .8, 360), opacity: 1 }], { duration: ms, delay, easing: 'ease-in-out', fill: 'both' });
  return run.finished.catch(() => {}).finally(() => piece.remove());
}
const chip = v => { const c = el('span', 'chip', num(v)); c.dataset.v = odds.stakes.indexOf(v) + 1; return c; };
const cardOf = seat => $('seats').children[seat - 1].firstElementChild;
let chips = null, flying = new Set(), playing = null;
/** Chips fly to the players who have just bet. */
function chipsIn(next, table) {
  const fresh = chips?.code === table.code ? [...next].filter(n => !chips.seats.has(n)) : [];
  chips = { code: table.code, seats: next };
  for (const n of fresh) {
    const from = n === table.seat ? $('stakes').querySelector('[aria-pressed="true"]') : cardOf(n), [x, y] = middle(from);
    flying.add(n);
    fly(chip(table.stake), n === table.seat ? [x, y] : [x, y - 150], middle(cardOf(n).querySelector('.got')), 480).then(() => {
      flying.delete(n); beep(2200, 60, .05); beep(1700, 70, .04, .05); render();
      motion(cardOf(n).querySelector('.got'), [{ transform: 'scale(1.35)' }, { transform: 'scale(.9)' }, { transform: 'scale(1.08)' }, { transform: 'none' }], 320);
    });
  }
  return fresh.length > 0;
}
let counting = 0, shownCoins = null;
/** The coin counter rolls to its new value. */
function coins(to) {
  const b = $('balance').firstElementChild, from = shownCoins ?? to;
  if (to === shownCoins) return;
  shownCoins = to;
  const mine = ++counting, start = performance.now();
  if (from === to || calm.matches || document.hidden) { b.textContent = num(to); return; }
  const step = now => { if (mine !== counting) return; const p = Math.min(1, (now - start) / 600); b.textContent = num(Math.round(from + (to - from) * (1 - (1 - p) ** 3))); if (p < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
  setTimeout(() => { if (mine === counting) b.textContent = num(to); }, 700);
  motion($('balance'), [{ transform: 'none' }, { transform: 'scale(1.1)' }, { transform: 'none' }], 400);
}
const wait = ms => new Promise(r => setTimeout(r, ms));

let build, stale = false; // set when the server has a newer version of this page
let token = memory.get('token'), odds, state, shownRound = null, spinning = false, busy = false, shown = null, offline = false;
let soundOn = memory.get('sound') !== 'off', audio;

const sounds = {
  // Two coin clinks, a rising call before the spin, and a coin shower for a win.
  bet() { [1900, 2500, 2100].forEach((f, i) => beep(f, 90, .06, i * .07)); },
  start() { [330, 440, 550].forEach((f, i) => beep(f, 130, .06, i * .09)); },
  win(big) { [523, 659, 784, 1047].forEach((f, i) => beep(f, 280, .09, i * .1)); for (let i = 0; i < (big ? 26 : 8); i++) beep(1700 + Math.random() * 1500, 80, .035, .35 + i * .06); },
  part() { beep(440, 200, .06); },
  lose() { [330, 262].forEach((f, i) => beep(f, 260, .06, i * .16)); },
};
function beep(freq, ms, volume = .05, delay = 0) {
  if (!soundOn || !audio) return;
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + delay;
  o.type = 'triangle'; o.frequency.value = freq; g.gain.setValueAtTime(volume, t); g.gain.exponentialRampToValueAtTime(.0001, t + ms / 1000);
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + ms / 1000);
}
addEventListener('pointerdown', () => { audio ??= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); });
const wheel = new Wheels($('wheel'), () => beep(900, 30, .035));

class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } }
/** Retries when the connection drops. Safe for bets: the server charges each request id once. */
async function api(path, body) {
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch('/api/' + path, {
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout?.(8000),
        headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) },
      });
      const data = await r.json(), b = r.headers.get('x-build');
      if (b) { stale ||= !!build && b !== build; build ??= b; }
      if (r.ok) { offline = false; return data; }
      throw new ApiError(data.error, r.status);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (attempt >= 3) { offline = true; throw new ApiError('No connection. Trying again', 0); }
      await wait(400 * 2 ** attempt);
    }
  }
}

function render() {
  if (!state?.table) return;
  const t = state.table, me = t.seats[t.seat - 1], waiting = me?.ready;
  const reveal = !spinning && t.last && shown === t.last.id ? t.last : null;
  $('code').textContent = t.code;
  wheel.label(String(t.stake));
  if (!spinning && !watching) coins(state.balance);
  if (watching && !spinning && !t.draw && $('message').textContent !== ready() && t.seats.some(s => s?.ready)) { shown = null; say(ready()); }
  const people = t.seats.filter(Boolean).length;
  $('count').textContent = people === 1 ? '1 player and the house' : people === 4 ? '4 players' : `${people} players and the house`;
  const betting = new Set([1, 2, 3, 4].filter(n => t.seats[n - 1]?.ready || (spinning && playing?.bets.some(b => b.seat === n))));
  $('seats').replaceChildren(...t.seats.map((s, i) => {
    const n = i + 1, li = el('li'), b = el('button'), place = reveal ? reveal.seats.indexOf(n) : -1;
    const bet = reveal?.bets.find(x => x.seat === n);
    b.className = [s ? s.me && 'me' : 'house', place >= 0 && 'paid', reveal && place < 0 && 'missed', betting.has(n) && 'bets'].filter(Boolean).join(' ');
    const got = el('span', 'got');
    if (place >= 0) got.append(el('span', reveal.mults[place] < 10 ? 'less' : reveal.mults[place] > 10 ? 'more' : '', times(reveal.mults[place])), ...(bet ? [el('span', 'coins', `+${num(bet.payout)}`)] : []));
    else if (reveal?.bets.some(x => x.seat === n)) got.append(el('span', 'no', 'Not picked'));
    else if (betting.has(n)) { const c = chip(spinning ? playing.bets.find(b => b.seat === n)?.stake ?? t.stake : t.stake); if (flying.has(n)) c.classList.add('coming'); got.append(c); }
    b.append(el('span', 'n', `Player ${n}`), el('span', 'who', s ? (s.me ? 'You' : s.name === `Player ${n}` ? 'Playing' : s.name) : 'House'), got);
    b.setAttribute('aria-label', `Player ${n}, ${s ? (s.me ? 'you' : s.name) : 'house, tap to sit here'}${place >= 0 ? ', ' + got.textContent : betting.has(n) ? `, bet ${got.textContent}` : ''}`);
    b.disabled = !!watching || spinning || waiting || !!t.draw || (!!s && !s.me);
    b.onclick = () => { if (!s) act('sit', { code: t.code, seat: n }); };
    li.append(b);
    return li;
  }));
  // The newest result is on the seats themselves; earlier ones sit below, one column per seat.
  // The round being spun right now stays secret until the wheel stops.
  const old = t.history.filter(h => (spinning ? h.id < shownRound : h.id <= shownRound) && h.id !== reveal?.id);
  const key = t.code + old.map(h => h.id).join();
  if (render.key !== key) {
    render.key = key;
    $('results').replaceChildren(...(old.length ? [] : [el('li', 'first', 'Results of earlier spins appear here')]), ...old.map(h => {
      const li = el('li');
      li.append(...[1, 2, 3, 4].map(n => { const at = h.seats.indexOf(n); const cell = el('span'); cell.append(el('b', at < 0 ? 'none' : h.mults[at] > 10 ? 'more' : h.mults[at] < 10 ? 'less' : '', at < 0 ? '' : times(h.mults[at]))); return cell; }));
      li.setAttribute('aria-label', h.seats.map((s, i) => `player ${s} got ${times(h.mults[i])}`).join(', '));
      return li;
    }));
  }
  $('stakes').replaceChildren(...odds.stakes.map(v => {
    const b = el('button', '', num(v));
    b.setAttribute('aria-pressed', v === t.stake);
    b.disabled = spinning || !!t.draw || t.seats.some(s => s?.ready);
    b.onclick = () => act('stake', { stake: v });
    return b;
  }));
  chipsIn(betting, t) && render();
  const poor = state.balance < odds.stakes[0], left = state.refillAt ? state.refillAt - state.now : 0;
  const b = $('bet');
  b.disabled = spinning || busy || waiting || !!t.draw || (poor ? left > 0 : state.balance < t.stake);
  b.textContent = spinning || t.draw ? 'Spinning' : waiting ? `Waiting for others: ${Math.ceil((t.spinsIn ?? 0) / 1000)}`
    : poor ? (left > 0 ? `Free coins in ${Math.ceil(left / 60000)} min` : 'Get 500 free coins')
    : state.balance < t.stake ? 'Choose a smaller bet' : `Bet ${num(t.stake)} coins`;
}
const say = (text, won = false) => { $('message').classList.toggle('won', won); if ($('message').textContent !== text) $('message').textContent = text; };

const SECONDS = [7, 7, 9], SHOW = [2600, 2600, 3400], PAUSE = 1200; // how long each wheel turns; the last one decides the prize, so it takes longest. SHOW is how long its slice stays out
async function show(round) {
  spinning = true;
  shownRound = round.id;
  playing = round;
  const mine = round.bets.find(b => b.me);
  if (mine) coins(state.balance - mine.payout);
  say(''); render(); if (!wheel.loose) sounds.start(); $('skip').hidden = false;
  try {
    let skipped = false;
    $('skip').onclick = () => { skipped = true; wheel.skip?.(); };
    const names = [`Players ${round.seats.slice().sort().join(', ')} get paid`, `Order: ${round.seats.join(' › ')}`, 'And the prizes are'];
    const three = wheels(odds, round);
    for (const [i, w] of three.entries()) {
      say(w.title);
      await wheel.spin(i, w.slices, w.at, skipped ? 0 : SECONDS[i]);
      beep(520 + i * 130, 160, .08);
      say(names[i]);
      if (!skipped) await wheel.reveal(i, SHOW[i]);
      if (i === 0) { wheel.set(1, three[1].slices); wheel.set(2, three[2].slices); }
      if (!skipped && i < 2) await wait(PAUSE); // a breath before the next wheel
    }
  } finally {
    $('skip').hidden = true; spinning = false; shown = round.id;
  }
  if (mine) mine.payout > mine.stake ? sounds.win(mine.mult >= 28) : mine.payout ? sounds.part() : sounds.lose();
  if (!mine) say(`Paid: ${round.seats.map((s, i) => `player ${s} ${times(round.mults[i])}`).join(', ')}`);
  else if (!mine.payout) say(`Not picked. You lost ${num(mine.stake)} coins`);
  // Never dress up a loss as a win.
  else if (mine.payout < mine.stake) say(`You got ${num(mine.payout)} of your ${num(mine.stake)} coins back`);
  else if (mine.payout === mine.stake) say(`You got your ${num(mine.stake)} coins back`);
  else {
    say(`You won ${num(mine.payout - mine.stake)} coins at ${times(mine.mult)}`, true);
    wheel.celebrate(mine.mult >= 28);
    for (let i = 0; i < (mine.mult >= 28 ? 16 : 8); i++) fly(el('span', 'coin'), middle($('wheel')), middle($('balance')), 700, i * 60);
  }
  render();
  for (const [i, s] of round.seats.entries()) motion(cardOf(s).querySelector('.got'), [{ transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1.25)', opacity: 1 }, { transform: 'none', opacity: 1 }], { duration: 450, delay: i * 150, easing: 'ease-out', fill: 'backwards' });
}

let version = 0;
async function accept(next, v) {
  if (v < version) return; // an older answer arrived late
  version = v;
  state = next;
  const last = next.table?.last;
  if (shownRound === null) shownRound = last?.id ?? 0;
  if (last && last.id > shownRound && !spinning) return void await show(last);
  if (next.table?.draw && !spinning) {
    if (!wheel.loose) { shown = null; sounds.start(); wheel.free(); say('Bets closed'); }
  } else if (wheel.loose && !spinning) {
    wheel.rest(); say('');
  }
  render();
}
let counter = 0;
async function act(path, body) {
  if (busy) return;
  busy = true; render();
  const v = ++counter;
  try {
    const next = await api(path, body);
    busy = false;
    if (path === 'sit' && next.table.code !== state?.table?.code) { shownRound = next.table.last?.id ?? 0; shown = null; if (wheel.loose) wheel.rest(); say(ready()); }
    await accept(next, v);
    return true;
  } catch (e) { busy = false; say(e.message); if (e.status === 401) return restart(); await refresh(); return e.message; }
}
async function refresh() {
  if (busy || spinning || (!token && !watching)) return;
  const v = ++counter;
  try {
    const next = await api(watching ? 'watch/' + encodeURIComponent(watching) : 'me');
    if (busy || spinning) return;
    if (!next.table && !watching) { say('Your old table closed, so here is a new one'); return void await act('sit', {}); }
    if ($('message').textContent.startsWith('No connection')) say('');
    await accept(next, v);
  } catch (e) { if (e.status === 401) restart(); else if (!e.status || e.status === 403) say(e.message); }
}
function restart() { memory.set('token', null); location.reload(); }

$('bet').onclick = () => {
  const poor = state.balance < odds.stakes[0];
  sounds.bet();
  act(...(poor ? ['refill', {}] : ['bet', { stake: state.table.stake, request: newId() }]));
};
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
for (const b of document.querySelectorAll('[data-open]')) b.onclick = () => { $('menu').close(); openers[b.dataset.open]?.(); $(b.dataset.open).showModal(); };
$('menuButton').onclick = () => { $('menuError').textContent = ''; $('myName').value = state?.name ?? ''; $('menu').showModal(); };
async function saveProfile() {
  try { await api('profile', { name: $('myName').value.trim(), look: state.look }); $('menuError').textContent = ''; refresh(); }
  catch (e) { $('menuError').textContent = e.message === 'Invalid request' ? 'Use letters and numbers for your name' : e.message; }
}
$('profileForm').onsubmit = e => { e.preventDefault(); saveProfile(); $('menu').close(); };
async function move(code) {
  const ok = await act('sit', code ? { code } : {});
  if (ok === true) $('menu').close(); else $('menuError').textContent = ok || 'Wait for the spin to finish';
}
$('joinForm').onsubmit = e => {
  e.preventDefault();
  const code = $('joinCode').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{5}$/.test(code)) { $('menuError').textContent = 'A table code has 5 letters or numbers'; return; }
  move(code);
};
$('leave').onclick = () => move();
$('share').onclick = async () => {
  const url = `${location.origin}/?table=${state.table.code}`;
  try { if (navigator.share) await navigator.share({ title: 'Play Jote with me', url }); else { await navigator.clipboard.writeText(url); $('share').textContent = 'Link copied'; setTimeout(() => $('share').textContent = 'Share invite link', 2000); } }
  catch (e) { if (e.name !== 'AbortError') $('menuError').textContent = url; }
};
const soundLabel = () => $('sound').textContent = `Sound: ${soundOn ? 'on' : 'off'}`;
$('sound').onclick = () => { soundOn = !soundOn; memory.set('sound', soundOn ? 'on' : 'off'); soundLabel(); };
soundLabel();

const when = ms => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
function facts(list, rows) { list.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', '', k), el('dd', '', v)])); return list; }
$('howText').append(...[...document.querySelectorAll('#welcome .how, #welcome .tip')].map(e => e.cloneNode(true)));
const openers = {
  async receipts() {
    $('checkResult').textContent = ''; $('receiptList').replaceChildren(el('li', '', 'Loading'));
    try {
      const all = await api('receipts');
      $('receiptList').replaceChildren(...(all.length ? all.map(r => {
        const li = el('li'), b = el('button');
        b.append(el('span', '', when(r.created)), el('span', '', `Bet ${r.stake}, got ${num(r.payout)}`));
        b.onclick = () => {
          $('paper').replaceChildren(el('h2', '', 'Jote'), facts(el('dl'), [['Date', when(r.created)], ['Table', r.table], ['Round', r.round], ['Seat', r.seat], ['Bet', `${r.stake} coins`], ['Result', times(r.mult)], ['Paid', `${num(r.payout)} coins`], ['Receipt', r.receipt]]), el('p', '', 'Free coins with no cash value.'));
          $('receipt').showModal();
        };
        li.append(b); return li;
      }) : [el('li', '', 'Your receipts appear here after your first spin.')]));
    } catch (e) { $('receiptList').replaceChildren(el('li', '', e.message)); }
  },
  oddsBox() {
    const sum = test => odds.chances.reduce((s, c) => s + (test(c.mult) ? c.chance : 0), 0) * 100;
    const rows = [['Big win', '5× or 10× your bet', sum(m => m >= 50), 'gold'], ['Win', 'more than your bet', sum(m => m > 10 && m < 50), 'good'], ['Even', 'your bet back', sum(m => m === 10), 'even'],
      ['Part back', 'some of your bet', sum(m => m > 0 && m < 10), 'part'], ['Lose', 'nothing back', sum(m => m === 0), 'bad']];
    $('oddsRows').replaceChildren(...rows.map(([name, what, percent, kind]) => {
      const li = el('li'), bar = el('div', 'bar ' + kind);
      bar.style.width = `${percent / Math.max(...rows.map(r => r[2])) * 100}%`;
      li.append(el('b', '', name), el('span', '', what), el('strong', '', `${+percent.toFixed(1)}%`), bar);
      return li;
    }));
    $('returned').textContent = `Over many spins, the house keeps about ${Math.round(100 - odds.returned * 100)} of every 100 coins bet.`;
  },
  async fairBox() {
    const r = state.table.last;
    $('fairData').replaceChildren();
    if (!r || spinning) { $('fairResult').textContent = 'Play a spin first, then check it here.'; return; }
    if (r.version !== odds.version) { $('fairResult').textContent = 'This spin was made before the wheels changed. Play one more spin, then check it here.'; return; }
    if (!window.crypto?.subtle) { $('fairResult').textContent = 'Checking needs a secure (https) connection.'; return; }
    const mine = await recompute(r.serverSeed, r.clientSeed, odds);
    const seen = memory.get('hash.' + state.table.code);
    const net = r.draw ? await publicDraw(r.draw) : null;
    if (net && !r.clientSeed.endsWith('+' + net)) { $('fairResult').textContent = 'The public draw does not match. Do not play, and report it.'; return; }
    const ok = mine.hash === r.hash && mine.seats.join() === r.seats.join() && mine.mults.join() === r.mults.join();
    $('fairResult').textContent = ok ? `Your device repeated round ${r.id} and got the same result: ${r.seats.map((s, i) => `seat ${s} ${times(r.mults[i])}`).join(', ')}.` : 'This result does not match. Do not play, and report it.';
    if (ok && seen && seen === r.hash) $('fairResult').textContent += ' The fingerprint matches the one shown before the bet.';
    if (ok && r.draw) $('fairResult').textContent += net ? ' Your device also read the public draw from the drand network, and it matches.' : ' The drand network could not be reached to check the public draw. Try again later.';
    if (ok && !r.draw) $('fairResult').textContent += ' The public number network was not reachable, so Jote used its own locked secret and the players\' numbers.';
    facts($('fairData'), [...(r.draw ? [['Public draw number', num(r.draw)]] : []), ['Fingerprint shown before the bet', r.hash], ['Secret revealed after', r.serverSeed], [r.draw ? 'Mixed in from players and the public draw' : 'Mixed in from players', r.clientSeed], ['Fingerprint for the next spin', state.table.nextHash]]);
  },
};
$('checkForm').onsubmit = async e => {
  e.preventDefault();
  const code = $('checkCode').value.trim();
  if (!/^\d{1,15}-[0-9a-f]{16}$/.test(code)) { $('checkResult').textContent = 'Type the full receipt number, like 12-ab34…'; return; }
  try { const r = await api('receipt/' + code); $('checkResult').textContent = r.valid ? `Real receipt. Bet ${r.stake}, paid ${num(r.payout)} coins, ${when(r.created)}` : 'This receipt is not real'; }
  catch (err) { $('checkResult').textContent = err.message; }
};
$('print').onclick = () => print();

function askName() {
  return new Promise(done => {
    $('welcome').oncancel = e => e.preventDefault();
    $('welcome').querySelector('form').onsubmit = async e => {
      e.preventDefault();
      try { token = (await api('guest', { name: $('newName').value.trim(), look: '00' })).token; memory.set('token', token); $('welcome').close(); done(); }
      catch (err) { $('welcomeError').textContent = err.message === 'Invalid request' ? 'Use letters and numbers for your name' : err.message; }
    };
    $('welcome').showModal();
  });
}
// Remember the fingerprint the player saw before betting, to compare after the spin.
const remember = () => { if (state?.table && !spinning && state.table.nextHash !== remember.last) { if (remember.last && remember.code === state.table.code) memory.set('hash.' + state.table.code, remember.last); remember.last = state.table.nextHash; remember.code = state.table.code; } };

// Errors on this screen are reported to the game's log, a few at most.
let reported = 0;
const report = e => { if (token && reported++ < 3) api('problem', { text: String(e?.stack ?? e).slice(0, 500) }).catch(() => {}); };
addEventListener('error', e => report(e.error ?? e.message));
addEventListener('unhandledrejection', e => report(e.reason));

async function boot() {
  for (;;) { try { odds = await api('odds'); break; } catch (e) { say(e.message); await wait(2000); } }
  wheel.start(odds); say('');
  if (!token && !watching) await askName();
  const invite = new URLSearchParams(location.search).get('table')?.toUpperCase();
  if (invite) { history.replaceState(null, '', '/'); if (/^[A-Z0-9]{5}$/.test(invite)) await act('sit', { code: invite }); }
  await refresh();
  if (!$('message').textContent) say(ready());
  for (;;) {
    if (stale && !spinning && !wheel.loose && !document.querySelector('dialog[open]')) return location.reload();
    remember();
    const t = state?.table;
    await wait(watching ? (t?.draw ? 300 : 800) : document.hidden ? 5000 : t?.draw ? 300 : t?.spinsIn != null ? 700 : t?.seats.filter(Boolean).length > 1 ? 1200 : 3000);
    await refresh();
  }
}
boot();
