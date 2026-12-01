'use strict';

// ------------------------------------------------------------------ state and helpers

const state = {
  network: null,
  accounts: [],
  deployment: null,
  operations: [],
  snapshot: null,
  txs: new Map(),
  jobs: new Map(),
  selectedJob: null,
  nodes: [],
  abi: null,
  balancesLoading: false,
  balancesQueued: false,
};

const ALL_DSAS = ['SECP256K1', 'SECP256R1', 'MLDSA44', 'MLDSA65', 'MLDSA87', 'FALCON512', 'SECP256K1-MLDSA44', 'SECP256K1-FALCON512'];
const PROFILES = ['SECP256K1:std', ...ALL_DSAS];
/** Note on an algorithm (key dsa.<DSA> of the language files), or '' for one without a note. */
const dsaNote = (dsa) => trOr(`dsa.${dsa}`, '');

const $ = (sel) => document.querySelector(sel);
const brl = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function money(cents) {
  return brl.format(Number(cents) / 100);
}

function shortAddr(a) {
  return a && a.length > 14 ? `${a.slice(0, 8)}…${a.slice(-4)}` : (a || '');
}

function family(dsa) {
  const d = String(dsa || '').toUpperCase();
  if (d.includes('MLDSA') || d.includes('FALCON')) return d.startsWith('SECP256K1-') ? 'hybrid' : 'pq';
  return 'classical';
}

function badge(label) {
  const dsa = String(label || '').replace(/\s*\(std\)$/, '');
  return `<span class="badge ${family(dsa)}" title="${esc(dsaNote(dsa))}">${esc(label)}</span>`;
}

function profileLabel(p) {
  return p.endsWith(':std') ? `${p.slice(0, -4)} (std)` : p;
}

function time(iso) {
  return iso ? new Date(iso).toLocaleTimeString(LOCALE) : '';
}

let toastTimer;
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}

async function api(path, options = {}) {
  const init = { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } };
  if (init.body && typeof init.body !== 'string') init.body = JSON.stringify(init.body);
  const res = await fetch(path, init);
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok && !(data && 'ok' in data)) {
    const err = new Error((data && (data.error || data.message)) || `${res.status} ${res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

document.addEventListener('click', (e) => {
  const copy = e.target.closest('[data-copy]');
  if (copy) {
    navigator.clipboard?.writeText(copy.dataset.copy);
    toast(tr('app.copied', { value: shortAddr(copy.dataset.copy) }));
  }
});

// ------------------------------------------------------------------ tabs

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab.dataset.tab}`));
    try { localStorage.setItem('drexsim.tab', tab.dataset.tab); } catch (_) { /* storage unavailable */ }
  });
});
try {
  const saved = localStorage.getItem('drexsim.tab');
  if (saved) document.querySelector(`.tab[data-tab="${saved}"]`)?.click();
} catch (_) { /* storage unavailable */ }

// ------------------------------------------------------------------ light / dark theme
//
// The page follows the system's appearance until the user clicks the header toggle; the choice is then
// saved (drexsim.theme) and set as data-theme on <html>, which index.html applies again before the first
// paint on the next visit.

const systemDark = matchMedia('(prefers-color-scheme: dark)');
const currentTheme = () => document.documentElement.dataset.theme || (systemDark.matches ? 'dark' : 'light');

function updateThemeToggle() {
  const label = tr(currentTheme() === 'dark' ? 'theme.to-light' : 'theme.to-dark');
  const button = $('#theme-toggle');
  button.title = label;
  button.setAttribute('aria-label', label);
}

$('#theme-toggle').addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('drexsim.theme', next); } catch (_) { /* storage unavailable */ }
  updateThemeToggle();
});
systemDark.addEventListener('change', updateThemeToggle);
updateThemeToggle();

// ------------------------------------------------------------------ network

async function loadNetwork() {
  try {
    state.network = await api('/api/network');
  } catch (e) {
    state.network = { reachable: false, error: e.message };
  }
  renderNetwork();
}

function renderNetwork() {
  const n = state.network || {};
  $('#netdot').className = `dot ${n.reachable ? 'up' : 'down'}`;
  $('#nettext').textContent = n.reachable
    ? tr('network.status', { id: n.chainId, block: n.block, n: (n.validators || []).length })
    : `${tr('network.unreachable')}${n.error ? `: ${n.error}` : ''}`;

  const kv = [
    ['network.chain.rpc', esc(n.rpc)],
    ['common.chain-id', esc(n.chainId)],
    ['network.chain.block', esc(n.block)],
    ['network.chain.validators', (n.validators || []).map((v) => `<span class="addr" data-copy="${esc(v)}">${esc(v)}</span>`).join('<br>') || '–'],
    ['network.chain.dsas', (n.accountDsas || []).map(badge).join(' ') || '–'],
  ];
  $('#net-kv').innerHTML = kv.map(([k, v]) => `<dt>${esc(tr(k))}</dt><dd>${v}</dd>`).join('');

  const dsaSelect = $('#account-dsa');
  if (dsaSelect && !dsaSelect.options.length) {
    const dsas = n.accountDsas && n.accountDsas.length ? n.accountDsas : ALL_DSAS;
    dsaSelect.innerHTML = dsas.map((d) => `<option ${d === 'SECP256K1-MLDSA44' ? 'selected' : ''}>${esc(d)}</option>`).join('');
    updateStandardToggle();
  }
}

async function loadNodes() {
  try {
    const nodes = await api('/api/nodes');
    const changed = nodes.map((n) => n.name + n.url).join() !== state.nodes.map((n) => n.name + n.url).join();
    state.nodes = nodes;
    renderNodes();
    if (changed) {
      renderOperationForm();
      $('#bench-nodes').placeholder = nodes.map((n) => n.url).join(',') || 'http://localhost:8545,http://localhost:8546';
      renderBenchNodesList();
    }
  } catch (e) {
    $('#nodes').innerHTML = `<tbody><tr class="empty-row"><td>${tr('network.nodes.error', { error: esc(e.message) })}</td></tr></tbody>`;
  }
}

/**
 * Suggestions for the load test's nodes field, offered only when the user opens them: every known node at
 * once (what the placeholder shows), then each node alone.
 */
function renderBenchNodesList() {
  const urls = state.nodes.map((n) => n.url);
  const options = urls.length > 1
    ? [`<option value="${esc(urls.join(','))}" label="${esc(tr('eval.bench.nodes-all', { n: urls.length }))}"></option>`]
    : [];
  state.nodes.forEach((n) => options.push(`<option value="${esc(n.url)}" label="${esc(n.name)}"></option>`));
  $('#bench-nodes-list').innerHTML = options.join('');
}

function renderNodes() {
  const best = Math.max(0, ...state.nodes.filter((n) => n.reachable).map((n) => n.block));
  const rows = state.nodes.map((n) => {
    const lag = n.reachable && best - n.block > 1 ? ` <span class="small">${tr('network.nodes.behind', { n: best - n.block })}</span>` : '';
    return `<tr>
      <td><b>${esc(n.name)}</b>${n.primary ? ` <span class="small">${tr('common.primary')}</span>` : ''}</td>
      <td><span class="addr" data-copy="${esc(n.url)}">${esc(n.url)}</span></td>
      <td><span class="status ${n.reachable ? 'success' : 'failed'}" title="${esc(n.error || '')}">${tr(n.reachable ? 'status.up' : 'status.down')}</span></td>
      <td class="num">${n.block != null ? `#${n.block}` : '–'}${lag}</td>
      <td class="num">${n.peers ?? '–'}</td>
      <td>${n.validator ? `<span class="addr" data-copy="${esc(n.validator)}">${esc(n.validator)}</span>` : '<span class="small">–</span>'}</td>
      <td><span class="small">${esc(n.p2p || '–')}</span></td>
      <td class="num">${n.nodeKeyBytes ? `${num(n.nodeKeyBytes)} B` : '–'}</td>
    </tr>`;
  }).join('');
  $('#nodes').innerHTML = `<thead><tr><th>${tr('common.node')}</th><th>${tr('network.nodes.rpc')}</th><th>${tr('common.status')}</th>
    <th class="num">${tr('common.block')}</th><th class="num">${tr('network.nodes.peers')}</th><th>${tr('network.nodes.validator')}</th><th>${tr('network.nodes.p2p')}</th>
    <th class="num">${tr('network.nodes.key')}</th></tr></thead>
    <tbody>${rows || `<tr class="empty-row"><td colspan="8">${tr('network.nodes.empty')}</td></tr>`}</tbody>`;
}

$('#btn-rescan').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try {
    const found = await api('/api/nodes/rescan', { method: 'POST' });
    toast(trn('network.nodes.found', found.length));
    await loadNodes();
  } catch (err) {
    toast(err.message);
  } finally {
    e.target.disabled = false;
  }
});

function onBlock(number) {
  if (state.network) {
    state.network.block = number;
    state.network.reachable = true;
    renderNetwork();
  }
  refreshBalances();
}

// ------------------------------------------------------------------ deployment and balances

async function loadDeployment() {
  try {
    state.deployment = await api('/api/deployment');
  } catch (e) {
    state.deployment = null;
  }
  $('#no-deployment').classList.toggle('hidden', !!state.deployment);
  renderContracts();
  renderOperationForm();
}

function renderContracts() {
  const d = state.deployment;
  if (!d) {
    $('#contracts').innerHTML = `<tbody><tr class="empty-row"><td>${tr('network.contracts.empty')}</td></tr></tbody>`;
    return;
  }
  const rows = [
    ['RealDigital', d.realDigital], ['STR', d.str], ['RealDigitalEnableAccount', d.realDigitalEnableAccount],
    ['RealDigitalDefaultAccount', d.realDigitalDefaultAccount], ['KeyDictionary', d.keyDictionary],
    ['SwapOneStep', d.swapOneStep], ['SwapTwoSteps', d.swapTwoSteps], ['AddressDiscovery', d.addressDiscovery],
    ...(d.realTokenizados || []).map((t) => [`RealTokenizado ${t.symbol} (${t.participant})`, t.address]),
  ];
  $('#contracts').innerHTML = `<thead><tr><th>${tr('network.contracts.contract')}</th><th>${tr('common.address')}</th>
      <th>${tr('network.contracts.status')}</th></tr></thead><tbody>${rows
    .map(([name, addr]) => `<tr><td>${esc(name)}</td><td><span class="addr" data-copy="${esc(addr)}">${esc(addr)}</span></td>
      <td>${tokenStatusHtml(addr)}</td></tr>`)
    .join('')}</tbody>`;
}

/** Whether the token at `addr` is paused, from the last balances snapshot; "–" for other contracts. */
function tokenStatusHtml(addr) {
  const t = state.snapshot?.tokens.find((x) => x.address?.toLowerCase() === addr?.toLowerCase());
  if (!t) return '<span class="muted">–</span>';
  return t.paused
    ? `<span class="status paused" title="${esc(pausedHint(t))}">${PAUSE_ICON}${tr('token.paused')}</span>`
    : `<span class="status success">${tr('token.active')}</span>`;
}

// ------------------------------------------------------------------ paused tokens

/** Pause sign (two bars), drawn in currentColor, for paused tokens next to their symbol. */
const PAUSE_ICON = '<svg class="pause-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="3" width="3" height="10" rx="1"/><rect x="9" y="3" width="3" height="10" rx="1"/></svg>';

const pausedHint = (t) => tr('token.paused-hint', { token: t.symbol });
const isPaused = (symbol) => !!state.snapshot?.tokens.find((t) => t.symbol === symbol)?.paused;

/** The line above the balances while any token is paused, so it shows even when no row has that token. */
function renderPausedNote(snap) {
  const paused = (snap?.tokens || []).filter((t) => t.paused);
  const note = $('#paused-note');
  note.classList.toggle('hidden', !paused.length);
  note.innerHTML = paused.length
    ? `${PAUSE_ICON}<span><b>${esc(tr('token.paused-note', { tokens: paused.map((t) => t.symbol).join(', ') }))}</b>
        <span class="muted">${tr('token.paused-note-hint')}</span></span>`
    : '';
}

async function refreshBalances() {
  if (!state.deployment) {
    renderBalances();
    return;
  }
  if (state.balancesLoading) {
    state.balancesQueued = true;
    return;
  }
  state.balancesLoading = true;
  try {
    const snap = await api('/api/balances');
    renderBalances(snap, state.snapshot);
    const rolesChanged = JSON.stringify(snap.wallets.map((w) => [w.wallet.address, w.roles]))
      !== JSON.stringify(state.snapshot?.wallets.map((w) => [w.wallet.address, w.roles]));
    state.snapshot = snap;
    if (rolesChanged) renderAccounts();
    const pausedKey = snap.tokens.filter((t) => t.paused).map((t) => t.symbol).join();
    if (pausedKey !== state.pausedKey) {
      state.pausedKey = pausedKey;
      renderContracts();
      renderOperationForm();
    }
  } catch (e) {
    if (e.status === 404) { state.deployment = null; $('#no-deployment').classList.remove('hidden'); }
  } finally {
    state.balancesLoading = false;
    if (state.balancesQueued) {
      state.balancesQueued = false;
      setTimeout(refreshBalances, 300);
    }
  }
}

/* Role icons (24×24, stroked with currentColor). */
const ROLE_ICONS = {
  bcb: '<path d="M3 21h18M4 10h16M12 3 3.5 8h17Z"/><path d="M6 10v8M10 10v8M14 10v8M18 10v8M4.5 18h15"/>',
  participant: '<path d="M3 21h18M5 21V7l7-4 7 4v14"/><path d="M9 21v-4h6v4M9 9h.01M12 9h.01M15 9h.01M9 13h.01M12 13h.01M15 13h.01"/>',
  reserve: '<rect x="3" y="4" width="18" height="15" rx="2"/><circle cx="12" cy="11.5" r="3.5"/><path d="M12 8v1M12 14v1M8.5 11.5h1M14.5 11.5h1M7 19v2M17 19v2"/>',
  client: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  none: '<circle cx="12" cy="12" r="8"/><path d="M6.5 17.5l11-11"/>',
};
/** Roles shown in the legend; each has the keys role.<role>.name and role.<role>.hint. */
const LEGEND_ROLES = ['bcb', 'participant', 'reserve', 'client'];

const roleIcon = (role, title) =>
  `<span class="role ${role}" title="${esc(title)}"><svg viewBox="0 0 24 24" aria-hidden="true">${ROLE_ICONS[role]}</svg></span>`;

/** Role icons of a balances row: what the wallet is on chain, as the snapshot read it. */
function roleIcons(w) {
  const r = w.roles || { roles: [], clientOf: [] };
  if (!r.roles.length) return roleIcon('none', tr('role.none.hint'));
  return r.roles.map((role) => roleIcon(role, role === 'client'
    ? tr('role.client.hint-tokens', { tokens: r.clientOf.join(', ') }) : tr(`role.${role}.hint`))).join('');
}

$('#role-legend').innerHTML = LEGEND_ROLES
  .map((role) => `<span>${roleIcon(role, tr(`role.${role}.hint`))}${tr(`role.${role}.name`)}</span>`).join('');

function amountHtml(h, tag = '', flag = '') {
  const frozen = h.frozen ? `<span class="frozen" title="${tr('balances.frozen-hint')}">${tr('balances.frozen', { amount: money(h.frozen) })}</span>` : '';
  return `${flag}<span class="${h.balance ? '' : 'zero'}">${money(h.balance)}</span>${tag}${frozen}`;
}

/**
 * A warning before an amount the wallet holds in a token it is not enabled in. transfer() checks only the
 * sender, so anyone enabled can send to it, and disableAccount() leaves the balance where it was.
 */
function notEnabledFlag(w, symbol) {
  const enabledIn = w.roles?.enabledIn;
  if (!enabledIn || enabledIn.includes(symbol) || !holdsToken(w, symbol)) return '';
  return `<span class="not-enabled" title="${esc(tr('balances.not-enabled-hint', { wallet: w.wallet.label, token: symbol }))}">${tr('balances.not-enabled')}</span>`;
}

const NO_HOLDING = { balance: 0, frozen: 0 };
/** A token's chip; a paused token's is muted, dashed and starts with a pause sign. */
const tokenTag = (t) => (t.paused
  ? ` <span class="token-tag paused" title="${esc(`${t.name}: ${pausedHint(t)}`)}">${PAUSE_ICON}${esc(t.symbol)}</span>`
  : ` <span class="token-tag" title="${esc(t.name)}">${esc(t.symbol)}</span>`);

/** The Real Digital column header, which has no chip: it carries the pause badge itself. */
const rdTh = (rd) => (rd?.paused
  ? `<th class="num" title="${esc(`${rd.name}: ${pausedHint(rd)}`)}"><span class="paused-badge">${PAUSE_ICON}${tr('token.paused')}</span> RD (BRL)</th>`
  : `<th class="num" title="${esc(rd?.name || 'Real Digital')}">RD (BRL)</th>`);

const INSTITUTION_ROLES = ['bcb', 'participant', 'reserve'];

/**
 * Two tables. Participants: wallets the contracts treat as BCB, a participant or a reserve, with their
 * Real Digital. Clients: wallets enabled in a Real Tokenizado, with their RT. A wallet that is both is in
 * both. A wallet holding a token outside its role (e.g. RD sent to a client: transfer() checks only the
 * sender) is also listed where that token is, so each table's sum always matches the supply.
 */
// ---- table filters: one search box per table, matched case-insensitively against some of its columns

/** What was typed in a table's search box, trimmed. */
const filterQuery = (id) => ($(`#${id}`)?.value || '').trim();
/** Whether any of the fields contains the query (always, when the query is empty). */
function matchesFilter(query, ...fields) {
  const q = query.toLowerCase();
  return !q || fields.some((f) => f != null && String(f).toLowerCase().includes(q));
}
/** The row shown when the search box hides every row. */
const noMatchRow = (cols, query) => `<tr class="empty-row"><td colspan="${cols}">${esc(tr('filter.no-match', { q: query }))}</td></tr>`;
/** A balances row passes the search box when its wallet name or address contains the query. */
const walletMatches = (query) => (w) => matchesFilter(query, w.wallet.label, w.wallet.address);

$('#balances-filter').addEventListener('input', () => renderBalances());

// ---- balances view: split (participants and clients) or unified (one table); remembered per browser

const BALANCES_VIEWS = ['split', 'unified'];
let balancesView = 'split';
try {
  const saved = localStorage.getItem('drexsim.balances-view');
  if (BALANCES_VIEWS.includes(saved)) balancesView = saved;
} catch (_) { /* storage unavailable */ }

function renderBalances(snap = state.snapshot, prev = null) {
  renderPausedNote(snap);
  $('#balances-split').classList.toggle('hidden', balancesView !== 'split');
  $('#balances-unified-wrap').classList.toggle('hidden', balancesView !== 'unified');
  document.querySelectorAll('#balances-view [data-view]').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.view === balancesView));
  });
  if (balancesView === 'unified') renderUnifiedBalances(snap, prev);
  else renderSplitBalances(snap, prev);
}

$('#balances-view').addEventListener('click', (e) => {
  const view = e.target.closest('[data-view]')?.dataset.view;
  if (!view || view === balancesView) return;
  balancesView = view;
  try { localStorage.setItem('drexsim.balances-view', view); } catch (_) { /* storage unavailable */ }
  renderBalances();
});

/** Changes between two snapshots of a wallet's holding, for the flash of updated cells. */
function balanceChanges(prev) {
  const before = (addr, symbol) => prev?.wallets.find((w) => w.wallet.address === addr)?.holdings[symbol];
  return (w, symbol) => {
    const old = before(w.wallet.address, symbol);
    const h = w.holdings[symbol] || NO_HOLDING;
    return old && (old.balance !== h.balance || old.frozen !== h.frozen);
  };
}

const holdsToken = (w, symbol) => { const h = w.holdings[symbol]; return h && (h.balance || h.frozen); };

/** The RT cell of a wallet: one line per token held, each tagged with its token. */
function rtCellHtml(w, rts) {
  const held = rts.filter((t) => holdsToken(w, t.symbol));
  return held.length
    ? held.map((t) => `<div class="rt-line">${amountHtml(w.holdings[t.symbol], tokenTag(t), notEnabledFlag(w, t.symbol))}</div>`).join('')
    : amountHtml(NO_HOLDING, ' <span class="token-tag none">–</span>');
}

/**
 * The Bank cell: the participants whose Real Tokenizado the wallet is a client of (enabled in), or, for a
 * reserve wallet, whose reserve it is, each tagged with its token. From the chain, not from the wallet's name.
 */
function bankCellHtml(w, rts) {
  const r = w.roles || {};
  const symbols = [...(r.clientOf || []), ...(r.reserveOf || [])];
  if (!symbols.length) return '<span class="muted">–</span>';
  return symbols.map((symbol) => {
    const t = rts.find((x) => x.symbol === symbol);
    return `<div class="rt-line"><span title="${esc(t?.name || '')}">${esc(t?.issuer || symbol)}</span>${t ? tokenTag(t) : ''}</div>`;
  }).join('');
}

/** Name, [Bank,] signing and address cells of a balances row; the Bank cell when `rts` is given. */
const walletCellsHtml = (w, rts) => `
      <td><span class="wallet-name"><span class="roles">${roleIcons(w)}</span>${esc(w.wallet.label)}</span></td>
      ${rts ? `<td class="bank">${bankCellHtml(w, rts)}</td>` : ''}
      <td>${badge(w.wallet.signing)}</td>
      <td><span class="addr" data-copy="${esc(w.wallet.address)}">${esc(shortAddr(w.wallet.address))}</span></td>`;

const bankTh = () => `<th title="${esc(tr('balances.bank-hint'))}">${tr('balances.bank')}</th>`;

const perTokenHtml = (rts, values) => rts.map((t) => `<div class="rt-line">${money(values[t.symbol] || 0)}${tokenTag(t)}</div>`).join('')
  || money(0);

/** Every wallet in one table, with its Real Digital and its Real Tokenizado. */
function renderUnifiedBalances(snap, prev) {
  const table = $('#balances-unified');
  if (!snap) {
    table.innerHTML = `<tbody><tr class="empty-row"><td>${tr('balances.none-deployed')}</td></tr></tbody>`;
    $('#balances-meta').textContent = '';
    return;
  }
  const hideEmpty = $('#hide-empty').checked;
  const query = filterQuery('balances-filter');
  const rd = snap.tokens.find((t) => t.symbol === 'BRL');
  const rts = snap.tokens.filter((t) => t.symbol !== 'BRL');
  const changed = balanceChanges(prev);
  let rdSum = 0;
  const rtSums = Object.fromEntries(rts.map((t) => [t.symbol, 0]));
  const rows = snap.wallets
    .filter((w) => !hideEmpty || snap.tokens.some((t) => holdsToken(w, t.symbol)))
    .filter(walletMatches(query))
    .map((w) => {
      const h = w.holdings.BRL || NO_HOLDING;
      rdSum += Number(h.balance);
      rts.filter((t) => holdsToken(w, t.symbol)).forEach((t) => { rtSums[t.symbol] += Number(w.holdings[t.symbol].balance); });
      return `<tr>${walletCellsHtml(w, rts)}
        <td class="num ${changed(w, 'BRL') ? 'flash' : ''}">${amountHtml(h, '', notEnabledFlag(w, 'BRL'))}</td>
        <td class="num rt ${rts.some((t) => changed(w, t.symbol)) ? 'flash' : ''}">${rtCellHtml(w, rts)}</td></tr>`;
    }).join('');
  table.innerHTML = `<thead><tr><th>${tr('balances.wallet')}</th>${bankTh()}<th>${tr('common.signs-with')}</th><th>${tr('common.address')}</th>
      ${rdTh(rd)}<th class="num" title="${tr('balances.rt-column-hint')}">RT</th></tr></thead>
    <tbody>${rows || (query ? noMatchRow(6, query) : `<tr class="empty-row"><td colspan="6">${tr('balances.empty')}</td></tr>`)}</tbody>
    <tfoot><tr><td colspan="4">${tr('balances.sum')}</td><td class="num">${money(rdSum)}</td><td class="num rt">${perTokenHtml(rts, rtSums)}</td></tr>
    <tr class="supply"><td colspan="4">${tr('balances.total-supply')}</td><td class="num">${money(snap.totalSupply.BRL || 0)}</td>
      <td class="num rt">${perTokenHtml(rts, snap.totalSupply)}</td></tr></tfoot>`;
  $('#balances-meta').textContent = tr('common.block-number', { n: snap.blockNumber });
}

function renderSplitBalances(snap, prev) {
  const participants = $('#balances-participants');
  const clients = $('#balances-clients');
  const note = $('#balances-note');
  if (!snap) {
    const empty = `<tbody><tr class="empty-row"><td>${tr('balances.none-deployed')}</td></tr></tbody>`;
    participants.innerHTML = empty;
    clients.innerHTML = empty;
    note.textContent = '';
    $('#balances-meta').textContent = '';
    return;
  }
  const hideEmpty = $('#hide-empty').checked;
  const query = filterQuery('balances-filter');
  const shown = walletMatches(query);
  const rd = snap.tokens.find((t) => t.symbol === 'BRL');
  const rts = snap.tokens.filter((t) => t.symbol !== 'BRL');
  const changed = balanceChanges(prev);
  const holds = holdsToken;
  const roles = (w) => w.roles?.roles || [];
  const holdsRt = (w) => rts.some((t) => holds(w, t.symbol));
  const isParticipant = (w) => roles(w).some((r) => INSTITUTION_ROLES.includes(r)) || holds(w, 'BRL');
  const isClient = (w) => roles(w).includes('client') || holdsRt(w);
  const walletCells = walletCellsHtml;

  // Participants: Real Digital.
  let rdSum = 0;
  const participantRows = snap.wallets.filter(isParticipant)
    .filter((w) => !hideEmpty || holds(w, 'BRL'))
    .filter(shown)
    .map((w) => {
      const h = w.holdings.BRL || NO_HOLDING;
      rdSum += Number(h.balance);
      return `<tr>${walletCells(w)}<td class="num ${changed(w, 'BRL') ? 'flash' : ''}">${amountHtml(h, '', notEnabledFlag(w, 'BRL'))}</td></tr>`;
    }).join('');
  participants.innerHTML = `<thead><tr><th>${tr('balances.participant')}</th><th>${tr('common.signs-with')}</th>
      <th>${tr('common.address')}</th>${rdTh(rd)}</tr></thead>
    <tbody>${participantRows || (query ? noMatchRow(4, query) : `<tr class="empty-row"><td colspan="4">${tr('balances.participants.empty')}</td></tr>`)}</tbody>
    <tfoot><tr><td colspan="3">${tr('balances.participants.sum')}</td><td class="num">${money(rdSum)}</td></tr>
    <tr class="supply"><td colspan="3">${tr('balances.total-supply')}</td><td class="num">${money(snap.totalSupply.BRL || 0)}</td></tr></tfoot>`;

  // Clients: Real Tokenizado, one line per token held, each tagged with its token.
  const rtSums = Object.fromEntries(rts.map((t) => [t.symbol, 0]));
  const clientRows = snap.wallets.filter(isClient)
    .filter((w) => !hideEmpty || holdsRt(w))
    .filter(shown)
    .map((w) => {
      rts.filter((t) => holds(w, t.symbol)).forEach((t) => { rtSums[t.symbol] += Number(w.holdings[t.symbol].balance); });
      return `<tr>${walletCells(w, rts)}<td class="num rt ${rts.some((t) => changed(w, t.symbol)) ? 'flash' : ''}">${rtCellHtml(w, rts)}</td></tr>`;
    }).join('');
  const perToken = (values) => perTokenHtml(rts, values);
  clients.innerHTML = `<thead><tr><th>${tr('balances.client')}</th>${bankTh()}<th>${tr('common.signs-with')}</th>
      <th>${tr('common.address')}</th><th class="num" title="${tr('balances.rt-column-hint')}">RT</th></tr></thead>
    <tbody>${clientRows || (query ? noMatchRow(5, query) : `<tr class="empty-row"><td colspan="5">${tr('balances.clients.empty')}</td></tr>`)}</tbody>
    <tfoot><tr><td colspan="4">${tr('balances.clients.sum')}</td><td class="num rt">${perToken(rtSums)}</td></tr>
    <tr class="supply"><td colspan="4">${tr('balances.total-supply')}</td><td class="num rt">${perToken(snap.totalSupply)}</td></tr></tfoot>`;

  // Accounts in neither table: never enabled anywhere and holding nothing.
  const unlisted = hideEmpty ? [] : snap.wallets.filter((w) => !isParticipant(w) && !isClient(w)).filter(shown);
  note.innerHTML = unlisted.length ? `${roleIcon('none', tr('role.none.hint'))}
    <div><b>${trn('balances.unlisted.title', unlisted.length)}</b>
      <span class="muted">${tr('balances.unlisted.text')}</span>
      <div class="unlisted-names">${unlisted.map((w) => `<span class="unlisted-name">${esc(w.wallet.label)}</span>`).join('')}</div></div>` : '';

  $('#balances-meta').textContent = tr('common.block-number', { n: snap.blockNumber });
}

$('#hide-empty').addEventListener('change', () => renderBalances());

// ------------------------------------------------------------------ accounts

async function loadAccounts() {
  state.accounts = await api('/api/accounts');
  renderAccounts();
  renderOperationForm();
}

function renderAccounts() {
  const byAddress = new Map((state.snapshot?.wallets || []).map((w) => [w.wallet.address.toLowerCase(), w]));
  const query = filterQuery('accounts-filter');
  const rows = state.accounts.filter((a) => matchesFilter(query, a.name, a.address)).map((a) => {
    const w = byAddress.get(a.address.toLowerCase());
    // Roles are read with the balances; an account created since the last snapshot has none yet.
    const roles = w ? `<span class="roles">${roleIcons(w)}</span>` : (state.deployment ? '<span class="roles"></span>' : '');
    return `<tr>
      <td><span class="wallet-name">${roles}${esc(a.name)}</span></td>
      <td>${badge(a.signing)}</td>
      <td>${a.format === 'STANDARD' ? `${tr('common.standard')} 0x02` : `${tr('common.flexible')} 0x42`}</td>
      <td><span class="addr" data-copy="${esc(a.address)}">${esc(a.address)}</span></td>
      <td class="num">${num(a.publicKeyBytes)} B</td>
    </tr>`;
  }).join('');
  $('#accounts').innerHTML = `<thead><tr><th>${tr('common.name')}</th><th>${tr('common.signs-with')}</th><th>${tr('txs.title')}</th><th>${tr('common.address')}</th>
    <th class="num">${tr('common.public-key')}</th></tr></thead>
    <tbody>${rows || (query ? noMatchRow(5, query) : `<tr class="empty-row"><td colspan="5">${tr('accounts.empty')}</td></tr>`)}</tbody>`;
}

$('#accounts-filter').addEventListener('input', () => renderAccounts());

/**
 * Makes the accounts table at least tall enough for its card to match the New account panel beside it, so
 * the two end together; the CSS lets it grow up to the window's height from there before it scrolls inside.
 */
function fitAccountsTable() {
  const wrap = $('#accounts').parentElement;
  const card = wrap.closest('.card');
  const panel = $('#tab-accounts .op-card');
  if (!panel.offsetHeight) return; // tab hidden: the observer runs this again when it shows
  const fit = Math.max(0, panel.offsetHeight - (card.offsetHeight - wrap.offsetHeight));
  if (wrap.style.getPropertyValue('--fit') !== `${fit}px`) wrap.style.setProperty('--fit', `${fit}px`);
}
const accountsObserver = new ResizeObserver(fitAccountsTable);
accountsObserver.observe($('#tab-accounts .op-card'));
accountsObserver.observe($('#accounts').closest('.card'));

function updateStandardToggle() {
  const dsa = $('#account-dsa').value;
  const box = $('#account-standard');
  const allowed = dsa === 'SECP256K1' || dsa === 'SECP256R1';
  box.disabled = !allowed;
  box.closest('label').classList.toggle('hidden', !allowed);
  if (!allowed) box.checked = false;
}
$('#account-dsa').addEventListener('change', updateStandardToggle);

$('#dsa-notes').innerHTML = ALL_DSAS.map((d) => `<dt>${badge(d)}</dt><dd>${esc(dsaNote(d))}</dd>`).join('');

$('#account-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const out = $('#account-result');
  try {
    const a = await api('/api/accounts', { method: 'POST', body: { name: form.name.value.trim(), dsa: form.dsa.value, standard: form.standard.checked } });
    out.className = 'op-result ok';
    out.innerHTML = tr('accounts.new.created', { name: `<b>${esc(a.name)}</b>`, signing: esc(a.signing),
      address: `<span class="addr" data-copy="${esc(a.address)}">${esc(a.address)}</span>` });
    form.name.value = '';
    await loadAccounts();
    refreshBalances();
  } catch (err) {
    out.className = 'op-result err';
    out.textContent = err.message;
  }
});

// ------------------------------------------------------------------ operations

async function loadOperations() {
  state.operations = (await api('/api/operations')).sort((a, b) => a.flow - b.flow);
  $('#op-select').innerHTML = state.operations
    .map((o) => `<option value="${esc(o.id)}">${o.flow}. ${esc(opLabel(o))}</option>`).join('');
  const preferred = state.operations.find((o) => o.id === 'swap');
  if (preferred) $('#op-select').value = preferred.id;
  renderOperationForm();
}

const OTHER_WALLET = '__other__';

// Selects an account by name, or switches the field to its free-text box for any other value.
function setWallet(form, name, value) {
  const select = form.querySelector(`select[data-wallet="${name}"]`);
  const other = form.querySelector(`input[data-for="${name}"]`);
  const known = value && value !== OTHER_WALLET && [...select.options].some((o) => o.value === value);
  const useOther = value === OTHER_WALLET || (value && !known);
  select.value = useOther ? OTHER_WALLET : (known ? value : select.options[0]?.value);
  select.name = useOther ? '' : name;
  other.name = useOther ? name : '';
  other.required = useOther;
  other.classList.toggle('hidden', !useOther);
  if (useOther && value !== OTHER_WALLET) other.value = value;
}

// ------------------------------------------------------------------ proposals (flows 13 and 14)

/** Field types whose options are pending two-step payments or open key requests. */
const PROPOSAL_FIELDS = ['swap-proposal', 'key-request'];

const usesProposals = (op) => !!op && op.fields.some((f) => PROPOSAL_FIELDS.includes(f.type));

/** Reads the pending payments and key requests, then redraws the form if the operation shown lists them. */
async function refreshProposals() {
  try {
    state.proposals = await api('/api/proposals');
  } catch (err) {
    state.proposals = { now: 0, swaps: [], keys: [] };
    toast(tr('common.failed', { error: err.message }));
  }
  redrawProposals();
}

/**
 * Redraws the form with the lists just read, if the operation shown uses them. It may come while the user types
 * (another tab's operation): the focus and caret stay where they were, and an input method composing text is
 * not interrupted: the redraw waits until it ends.
 */
function redrawProposals() {
  if (!usesProposals(state.operations.find((o) => o.id === $('#op-select').value))) return;
  if (state.composing) {
    state.redrawWhenComposed = true;
    return;
  }
  const form = $('#op-form');
  const active = document.activeElement;
  const focused = active && form.contains(active) ? active.name : null;
  let caret = null;
  try {
    if (focused && typeof active.selectionStart === 'number') caret = [active.selectionStart, active.selectionEnd];
  } catch { /* an input without a caret */ }
  renderOperationForm();
  const el = focused ? $('#op-form').elements[focused] : null;
  if (el instanceof HTMLElement) {
    el.focus();
    if (caret && el.setSelectionRange) {
      try { el.setSelectionRange(...caret); } catch { /* an input without a caret */ }
    }
  }
}

$('#op-form').addEventListener('compositionstart', () => { state.composing = true; });
$('#op-form').addEventListener('compositionend', () => {
  state.composing = false;
  if (state.redrawWhenComposed) {
    state.redrawWhenComposed = false;
    redrawProposals();
  }
});

/** Time left to act on a proposal, by the chain's clock. */
function timeLeft(expiresAt) {
  const left = expiresAt - (state.proposals?.now || 0);
  if (left <= 0) return tr('op.expired');
  return tr('op.time-left', { d: Math.floor(left / 86400), h: Math.floor((left % 86400) / 3600) });
}

const accountName = (name, address) => name || shortAddr(address);

/** A proposal id: SwapTwoSteps numbers them, KeyDictionary hashes them into 78-digit numbers. */
const proposalId = (id) => (id.length > 10 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id);

/** Pending payments: Accept offers only those that can still be executed, Cancel every pending one. */
function swapOptionsHtml(op) {
  if (!state.proposals) return `<option value="" disabled selected>${tr('op.loading')}</option>`;
  const swaps = state.proposals.swaps.filter((s) => op.id !== 'swap2-accept' || !s.expired);
  if (!swaps.length) return `<option value="" disabled selected>${tr('op.no-pending-payment')}</option>`;
  return swaps.map((s) => `<option value="${esc(s.id)}">#${esc(s.id)} · ${esc(accountName(s.payerName, s.payer))} → ${esc(accountName(s.receiverName, s.receiver))} · ${esc(money(s.amount))} ${esc(shortAddr(s.fromToken))} → ${esc(shortAddr(s.toToken))} · ${esc(timeLeft(s.expiresAt))}</option>`).join('');
}

/** Key requests that can still be authorized. */
function keyRequestOptionsHtml() {
  if (!state.proposals) return `<option value="" disabled selected>${tr('op.loading')}</option>`;
  const keys = state.proposals.keys.filter((k) => !k.expired);
  if (!keys.length) return `<option value="" disabled selected>${tr('op.no-pending-request')}</option>`;
  return keys.map((k) => `<option value="${esc(k.id)}">#${esc(proposalId(k.id))} · ${k.cpf ? `CPF ${esc(k.cpf)} · ` : ''}${esc(accountName(k.ownerName, k.owner))} → ${esc(accountName(k.requesterName, k.requester))}${k.wallet ? ` (${esc(accountName(k.walletName, k.wallet))})` : ''} · ${esc(timeLeft(k.expiresAt))}</option>`).join('');
}

/** Who can cancel the chosen payment: its payer and its receiver, when they are accounts of this simulator. */
function updateParty(form) {
  const party = form.querySelector('select[data-party]');
  if (!party) return;
  const id = form.querySelector('select[data-proposal]')?.value;
  const s = state.proposals?.swaps.find((x) => x.id === id);
  const sides = s ? [s.payerName, s.receiverName].filter(Boolean) : [];
  const keep = party.value;
  party.innerHTML = sides.length
    ? sides.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')
    : `<option value="" disabled selected>${tr(s ? 'op.no-party' : 'op.no-pending-payment')}</option>`;
  if (sides.includes(keep)) party.value = keep;
}

$('#op-form').addEventListener('change', (e) => {
  if (e.target.matches('select[data-proposal]')) updateParty(e.currentTarget);
  updatePauseWarning();
  const name = e.target.dataset?.wallet;
  if (name) {
    setWallet(e.currentTarget, name, e.target.value);
    if (e.target.value === OTHER_WALLET) e.currentTarget.querySelector(`input[data-for="${name}"]`).focus();
  }
});

$('#op-select').addEventListener('change', () => {
  $('#op-result').classList.add('hidden');
  renderOperationForm();
  if (usesProposals(state.operations.find((o) => o.id === $('#op-select').value))) refreshProposals();
});

function tokenSymbols(includeRd) {
  const rts = (state.deployment?.realTokenizados || []).map((t) => t.symbol);
  return includeRd ? ['BRL', ...rts] : rts;
}

/** Options of a token field: paused tokens say so; Pause offers only active tokens and Resume only paused ones. */
function tokenOptionsHtml(op, f) {
  let symbols = tokenSymbols(f.type === 'token');
  if (op.id === 'pause') symbols = symbols.filter((s) => !isPaused(s));
  if (op.id === 'unpause') symbols = symbols.filter(isPaused);
  if (!symbols.length) {
    return `<option value="" disabled selected>${tr(op.id === 'pause' ? 'op.no-active-token' : 'op.no-paused-token')}</option>`;
  }
  return symbols.map((s) => `<option value="${esc(s)}">${esc(s)}${isPaused(s) && op.id !== 'unpause'
    ? ` (${tr('token.paused-option')})` : ''}</option>`).join('');
}

/**
 * Tokens each operation moves, so it reverts while any of them is paused. "@field" is the token chosen in
 * that field. A swap burns the payer's Real Tokenizado, moves Real Digital between the reserves and mints
 * the receiver's; proposing a two-step payment is refused while accepting it would revert. Onboarding and
 * enabling wallets are not blocked by a pause.
 */
const PAUSE_BLOCKS = {
  'str-mint': ['BRL'], 'str-burn': ['BRL'], 'rd-transfer': ['BRL'],
  deposit: ['@token'], withdraw: ['@token'], 'rt-transfer': ['@token'],
  swap: ['@fromToken', '@toToken', 'BRL'], 'swap2-start': ['@fromToken', '@toToken', 'BRL'],
  freeze: ['@token'], unfreeze: ['@token'], 'forced-transfer': ['@token'],
};

/** Warns, before sending, that the operation will revert because a token it moves is paused. */
function updatePauseWarning() {
  const warn = $('#op-pause-warning');
  if (!warn) return;
  const form = $('#op-form');
  const involved = (PAUSE_BLOCKS[$('#op-select').value] || [])
    .map((x) => (x.startsWith('@') ? form.elements[x.slice(1)]?.value : x)).filter(Boolean);
  const paused = [...new Set(involved.filter(isPaused))];
  warn.classList.toggle('hidden', !paused.length);
  warn.innerHTML = paused.length ? `${PAUSE_ICON}<span>${esc(tr('op.paused-warning', { tokens: paused.join(', ') }))}</span>` : '';
}

function renderOperationForm() {
  const op = state.operations.find((o) => o.id === $('#op-select').value);
  const form = $('#op-form');
  if (!op) { form.innerHTML = ''; return; }
  $('#op-desc').innerHTML = `<span class="flow">${tr('op.flow', { n: op.flow })}</span>${esc(opDescription(op))} ${esc(tr('op.signed-by', { who: opSigner(op) }))}`;

  const previous = Object.fromEntries(new FormData(form).entries());
  const accountOptions = state.accounts.map((a) => `<option value="${esc(a.name)}">${esc(a.name)} · ${esc(a.signing)}</option>`).join('');
  const walletOptions = state.accounts.map((a) => `<option value="${esc(a.name)}">${esc(a.name)}</option>`).join('');
  const fields = op.fields.map((f) => {
    let input;
    switch (f.type) {
      case 'account':
        input = `<select name="${f.name}" required>${accountOptions}</select>`;
        break;
      case 'wallet':
        // A real select of the simulated accounts; "Other address" swaps in a text box for any 0x address.
        input = `<select name="${f.name}" data-wallet="${f.name}" required>${walletOptions}
            <option value="${OTHER_WALLET}">${tr('op.other-address')}</option></select>
          <input class="wallet-other hidden" data-for="${f.name}" placeholder="${tr('op.address-placeholder')}" pattern="0x[0-9a-fA-F]{40}">`;
        break;
      case 'token':
      case 'rt':
        input = `<select name="${f.name}" required>${tokenOptionsHtml(op, f)}</select>`;
        break;
      case 'amount':
        input = `<input name="${f.name}" required inputmode="decimal" placeholder="1.000,00">`;
        break;
      case 'number':
        input = `<input name="${f.name}" required inputmode="numeric">`;
        break;
      case 'note':
        input = `<input name="${f.name}" maxlength="200" placeholder="${esc(tr('op.reason-placeholder'))}">`;
        break;
      case 'swap-proposal':
        input = `<select name="${f.name}" required data-proposal data-pick>${swapOptionsHtml(op)}</select>`;
        break;
      case 'key-request':
        input = `<select name="${f.name}" required data-pick>${keyRequestOptionsHtml()}</select>`;
        break;
      case 'party':
        input = `<select name="${f.name}" required data-party></select>`;
        break;
      default:
        input = `<input name="${f.name}" required>`;
    }
    return `<label class="field"><span>${esc(fieldLabel(op, f))}</span>${input}</label>`;
  }).join('');

  const nodeOptions = (state.nodes.length ? state.nodes : [{ name: 'node-1', url: state.network?.rpc || '', primary: true, reachable: true }])
    .map((n) => `<option value="${esc(n.name)}" ${n.primary ? 'selected' : ''} ${n.reachable === false ? 'disabled' : ''}>${esc(n.name)} · ${esc(n.url.replace(/^https?:\/\//, ''))}${n.primary ? ` (${tr('common.primary')})` : ''}${n.reachable === false ? ` – ${tr('status.down')}` : ''}</option>`).join('');
  const nodeField = `<label class="field"><span>${tr('op.send-to-node')}</span><select name="node">${nodeOptions}</select></label>`;

  // While an operation is being sent, the form may be redrawn (the lists refresh): its button stays disabled.
  form.innerHTML = `${fields}${nodeField}<div class="op-warning hidden" id="op-pause-warning" role="status"></div>
    <button class="primary" type="submit" ${state.submitting ? 'disabled' : ''}>${tr('op.submit')}</button>`;
  // A payment or request chosen before the lists changed and no longer offered is never swapped for another,
  // which the next click would act on: the select asks to choose again.
  for (const pick of form.querySelectorAll('select[data-pick]')) {
    const was = previous[pick.name];
    if (was && was !== state.actedOn?.[pick.name] && ![...pick.options].some((o) => o.value === was)) {
      pick.insertAdjacentHTML('afterbegin', `<option value="" disabled>${esc(tr('op.proposal-gone', { id: `#${proposalId(was)}` }))}</option>`);
      pick.value = '';
    }
  }
  // The party select depends on the proposal: fill it before the previous values are put back.
  const proposalSelect = form.querySelector('select[data-proposal]');
  if (proposalSelect && previous.proposal && [...proposalSelect.options].some((o) => o.value === previous.proposal)) {
    proposalSelect.value = previous.proposal;
  }
  updateParty(form);
  for (const [k, v] of Object.entries(previous)) {
    const wallet = form.querySelector(`select[data-wallet="${k}"]`);
    if (wallet) setWallet(form, k, v);
    else if (form.elements[k]) {
      const el = form.elements[k];
      // A select keeps its default when the old value is no longer offered (or is a node that went down).
      if (el.tagName !== 'SELECT' || [...el.options].some((o) => o.value === v && !o.disabled)) el.value = v;
    }
  }
  // Paying yourself is never what is meant: default the receiver to another account.
  if (form.elements.from && form.querySelector('select[data-wallet="to"]') && form.elements.to.value === form.elements.from.value) {
    const from = form.elements.from.value;
    const prefix = from.replace(/[^-]*$/, '');
    const other = state.accounts.find((a) => a.name !== from && prefix && a.name.startsWith(prefix))
      || state.accounts.find((a) => a.name !== from);
    if (other) form.elements.to.value = other.name;
  }
  // A payment to another bank goes between two different Real Tokenizados.
  if ((op.id === 'swap' || op.id === 'swap2-start') && form.elements.fromToken.value === form.elements.toToken.value) {
    const other = tokenSymbols(false).find((s) => s !== form.elements.fromToken.value);
    if (other) form.elements.toToken.value = other;
  }
  updatePauseWarning();
}

$('#op-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const op = $('#op-select').value;
  const params = Object.fromEntries(new FormData(form).entries());
  const out = $('#op-result');
  if (state.submitting) return;
  state.submitting = true;
  // What this operation acts on may close (a payment accepted or cancelled): the redraw that follows, before or
  // after the response, does not ask to choose it again.
  state.actedOn = params;
  form.querySelector('button').disabled = true;
  out.className = 'op-result busy';
  out.textContent = tr('op.sending');
  try {
    const r = await api(`/api/operations/${op}`, { method: 'POST', body: params });
    out.className = `op-result ${r.ok ? 'ok' : 'err'}`;
    const spec = state.operations.find((o) => o.id === op);
    const txLinks = (r.transactions || [])
      .map((h) => ` <button class="link" data-details="${esc(h)}" title="${tr('op.show-details')}">${esc(shortAddr(h))}</button>`).join('');
    out.innerHTML = r.ok
      ? `${esc(spec ? tr('op.done', { op: opLabel(spec) }) : r.message)}${r.signer ? tr('op.result-signed-by', { who: `<b>${esc(r.signer)}</b>` }) : ''}${r.node ? tr('op.result-via', { node: esc(r.node) }) : ''}.${txLinks}${r.proposal
        ? `<span title="${esc(r.proposal)}">${esc(tr('op.proposal-made', { id: `#${proposalId(r.proposal)}` }))}</span>` : ''}`
      // A failure after some transactions were mined (a cancel whose allowance could not be lowered) shows them.
      : `${tr('common.failed', { error: esc(r.message) })}${txLinks}`;
    refreshBalances();
    // Proposals change with their own operations, also one that failed after some of its transactions were
    // mined (a cancel whose allowance could not be lowered). The server then sends balances-changed, which
    // refreshes the lists; without the event stream, refresh them here.
    if (!state.eventsOpen && (r.ok || (r.transactions || []).length) && (r.proposal || usesProposals(spec))) {
      refreshProposals();
    }
  } catch (err) {
    out.className = 'op-result err';
    out.textContent = tr('common.failed', { error: err.message });
  } finally {
    state.submitting = false;
    const button = $('#op-form button');
    if (button) button.disabled = false;
  }
});

// ------------------------------------------------------------------ transactions

async function loadTransactions() {
  for (const t of await api('/api/transactions?limit=200')) state.txs.set(t.id, t);
  renderTransactions();
}

/**
 * Steps the server logs under a name of their own, not an operation's. Both are flow 0, network setup: the
 * network setup deploys the contracts, and the demo setup does that and then runs the demo's flows as one step.
 */
const JOB_STEPS = { 'Demo setup': { key: 'job-step.demo', flow: 0 }, 'Network setup': { key: 'job-step.deploy', flow: 0 } };

/** Name of an operation as the server logged it (its English label), in the interface's language. */
function operationName(label) {
  const op = state.operations.find((o) => o.label === label);
  if (op) return opLabel(op);
  return JOB_STEPS[label] ? tr(JOB_STEPS[label].key) : label;
}

/** Flow number of an operation or setup step as the server logged it, or null if it has none. */
function operationFlow(label) {
  const op = state.operations.find((o) => o.label === label);
  return op ? op.flow ?? null : JOB_STEPS[label]?.flow ?? null;
}

/** An operation as "17. Pause token"; a setup step without a flow number by name only. */
function operationTitle(label) {
  const flow = operationFlow(label);
  return flow != null ? `${flow}. ${operationName(label)}` : operationName(label);
}

/**
 * The operation as "17. Pause token". When the table is too wide for its card, fitOperations() hides the
 * names, leaving the number with the full title as a tooltip. A setup step without a number keeps its name.
 */
function operationCell(label) {
  if (!label) return '–';
  const flow = operationFlow(label);
  if (flow == null) return esc(operationName(label));
  return `<span class="op-cell" data-title="${esc(operationTitle(label))}"><span class="op-number">${flow}</span><span class="op-name">. ${esc(operationName(label))}</span></span>`;
}

/** Shows the operations' names only if the table then fits its card without scrolling sideways. */
function fitOperations() {
  const table = $('#txs');
  const wrap = table.parentElement;
  if (!wrap.clientWidth) return; // tab hidden: the observer runs this again when it shows
  table.classList.remove('ops-compact');
  const compact = table.scrollWidth > wrap.clientWidth + 1;
  table.classList.toggle('ops-compact', compact);
  table.querySelectorAll('.op-cell').forEach((c) => {
    if (compact) c.title = c.dataset.title; else c.removeAttribute('title');
  });
}
// Re-check after the layout settles: when the window resizes, and when the card resizes or its tab shows.
let fitTimer = 0;
const scheduleFit = () => { clearTimeout(fitTimer); fitTimer = setTimeout(fitOperations, 50); };
new ResizeObserver(scheduleFit).observe($('#txs').parentElement);
addEventListener('resize', scheduleFit);

/** The contract a transaction called, by name when the simulator knows it. */
function contractCell(to, book) {
  if (!to) return `<span class="small">${tr('details.to-creation')}</span>`;
  const known = book.get(to.toLowerCase());
  return known ? `<span title="${esc(to)}">${esc(known.name)}</span>` : `<span class="small" title="${esc(to)}">${esc(shortAddr(to))}</span>`;
}

/** A transaction passes the search box when its operation, contract (name or address), account or hash contains the query. */
function txMatches(tx, query, book) {
  if (!query) return true;
  const contract = tx.to ? book.get(tx.to.toLowerCase())?.name : tr('details.to-creation');
  return matchesFilter(query, tx.operation && operationTitle(tx.operation), tx.operation, contract, tx.to, tx.account, tx.hash);
}

function renderTransactions() {
  const book = addressBook();
  const query = filterQuery('txs-filter');
  const rows = [...state.txs.values()].sort((a, b) => b.id - a.id).filter((tx) => txMatches(tx, query, book)).slice(0, 200).map((tx) => {
    const gas = tx.gasUsed != null ? `${num(tx.gasUsed)} <span class="small">/ ${num(tx.gasLimit)}</span>`
      : `<span class="small">${tr('txs.gas-limit', { n: num(tx.gasLimit) })}</span>`;
    const keyBytes = tx.publicKeyBytes ? `${num(tx.publicKeyBytes)} B` : tr('txs.key-recovered');
    const opens = tx.hash && tx.status !== 'rejected';
    const rowAttrs = opens
      ? ` class="clickable" tabindex="0" title="${tr('txs.open-details')}" data-details="${esc(tx.hash)}" data-node="${esc(tx.node || '')}"` : '';
    return `<tr${rowAttrs}>
      <td class="small">${time(tx.time)}</td>
      <td>${operationCell(tx.operation)}</td>
      <td>${contractCell(tx.to, book)}</td>
      <td>${esc(tx.account)}</td>
      <td>${badge(tx.dsa)} <span class="small">${esc(tx.type)}</span></td>
      <td class="num">${num(tx.size / 1024, 1)} KB</td>
      <td class="num">${num(tx.signatureBytes)} B <span class="small">/ ${keyBytes}</span></td>
      <td class="num">${gas}</td>
      <td><span class="status ${esc(tx.status)}" title="${esc(tx.error || '')}">${esc(statusLabel(tx.status))}</span>${tx.block != null ? ` <span class="small">#${tx.block}</span>` : ''}</td>
      <td><span class="hash" data-copy="${esc(tx.hash)}" title="${esc(tx.hash)}">${esc(shortAddr(tx.hash))}</span></td>
    </tr>`;
  }).join('');
  $('#txs').innerHTML = `<thead><tr><th>${tr('common.time')}</th><th>${tr('common.operation')}</th><th>${tr('txs.contract')}</th><th>${tr('txs.account')}</th><th>${tr('common.signs-with')}</th>
    <th class="num">${tr('txs.size')}</th><th class="num">${tr('txs.signature-key')}</th><th class="num">${tr('txs.gas')}</th><th>${tr('common.status')}</th>
    <th>${tr('txs.hash')}</th></tr></thead>
    <tbody>${rows || (query ? noMatchRow(10, query) : `<tr class="empty-row"><td colspan="10">${tr('txs.empty')}</td></tr>`)}</tbody>`;
  fitOperations();
}

$('#txs-filter').addEventListener('input', () => renderTransactions());

// ------------------------------------------------------------------ back to top

/** A floating button, shown once the page has scrolled, that scrolls back to the top (on every tab). */
const toTop = $('#to-top');
const updateToTop = () => toTop.classList.toggle('hidden', scrollY < 300);
addEventListener('scroll', updateToTop, { passive: true });
toTop.addEventListener('click', () => scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
updateToTop();

// ------------------------------------------------------------------ transaction details

/** Names for the addresses the simulator knows: accounts, Drex contracts and validators. */
function addressBook() {
  const book = new Map();
  const put = (addr, name, kind) => { if (addr) book.set(addr.toLowerCase(), { name, kind }); };
  put(`0x${'0'.repeat(40)}`, tr('details.zero-address'), 'zero');
  const d = state.deployment;
  if (d) {
    put(d.realDigital, 'RealDigital', 'contract');
    put(d.str, 'STR', 'contract');
    put(d.realDigitalEnableAccount, 'RealDigitalEnableAccount', 'contract');
    put(d.realDigitalDefaultAccount, 'RealDigitalDefaultAccount', 'contract');
    put(d.keyDictionary, 'KeyDictionary', 'contract');
    put(d.swapOneStep, 'SwapOneStep', 'contract');
    put(d.swapTwoSteps, 'SwapTwoSteps', 'contract');
    put(d.addressDiscovery, 'AddressDiscovery', 'contract');
    for (const t of d.realTokenizados || []) put(t.address, `RealTokenizado ${t.symbol}`, 'contract');
  }
  for (const n of state.nodes) if (n.validator) put(n.validator, tr('details.validator', { name: n.name }), 'validator');
  for (const a of state.accounts) put(a.address, a.name, 'account');
  return book;
}

function addressHtml(addr, book) {
  if (!addr) return '<span class="small">–</span>';
  const known = book.get(String(addr).toLowerCase());
  const label = known ? `<b>${esc(known.name)}</b> ` : '';
  return `${label}<span class="addr" data-copy="${esc(addr)}" title="${esc(addr)}">${esc(known ? shortAddr(addr) : addr)}</span>`;
}

const hexBytes = (h) => (h && h.length > 2 ? (h.length - 2) / 2 : 0);
const qty = (h) => (h == null ? null : BigInt(h));
const fmtInt = (n) => (n == null ? '–' : BigInt(n).toLocaleString(LOCALE));

/** Cents as R$ with BigInt precision. */
function brlBig(cents) {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const units = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${neg ? '-' : ''}R$ ${units},${(abs % 100n).toString().padStart(2, '0')}`;
}

// ---- minimal ABI decoding: static types, string, bytes and arrays of static types

const isDynamic = (t) => t === 'string' || t === 'bytes' || t.endsWith('[]') || t.startsWith('(');

function word(data, byteOffset) {
  const w = data.slice(byteOffset * 2, byteOffset * 2 + 64);
  if (w.length < 64) throw new Error('short data');
  return w;
}

function decodeStatic(type, w) {
  if (type === 'address') return { kind: 'address', value: `0x${w.slice(24)}` };
  if (type === 'bool') return { kind: 'bool', value: BigInt(`0x${w}`) !== 0n };
  if (/^uint\d*$/.test(type)) return { kind: 'uint', value: BigInt(`0x${w}`) };
  if (/^int\d*$/.test(type)) {
    let v = BigInt(`0x${w}`);
    if (v >= 1n << 255n) v -= 1n << 256n;
    return { kind: 'int', value: v };
  }
  if (/^bytes\d+$/.test(type)) return { kind: 'bytes', value: `0x${w.slice(0, Number(type.slice(5)) * 2)}` };
  throw new Error(`unsupported ${type}`);
}

function decodeAt(type, data, head) {
  if (!isDynamic(type)) return decodeStatic(type, word(data, head));
  if (type.startsWith('(')) throw new Error('tuple');
  const start = Number(BigInt(`0x${word(data, head)}`));
  const length = Number(BigInt(`0x${word(data, start)}`));
  if (type === 'string' || type === 'bytes') {
    const hex = data.slice((start + 32) * 2, (start + 32 + length) * 2);
    if (type === 'bytes') return { kind: 'bytes', value: `0x${hex}` };
    const bytes = new Uint8Array(hex.match(/../g)?.map((b) => parseInt(b, 16)) || []);
    return { kind: 'string', value: new TextDecoder().decode(bytes) };
  }
  const inner = type.slice(0, -2);
  if (isDynamic(inner)) throw new Error('nested dynamic array');
  const items = [];
  for (let i = 0; i < length; i++) items.push(decodeStatic(inner, word(data, start + 32 + i * 32)));
  return { kind: 'array', value: items };
}

/** Decodes a parameter list; returns null when the data does not fit the types. */
function decodeParams(params, hex) {
  const data = (hex || '').replace(/^0x/, '');
  try {
    return params.map((p, i) => ({ ...p, decoded: decodeAt(p.type, data, i * 32) }));
  } catch (_) {
    return null;
  }
}

function valueHtml(param, decoded, book, tokenish) {
  const v = decoded;
  switch (v.kind) {
    case 'address': return addressHtml(v.value, book);
    case 'bool': return v.value ? 'true' : 'false';
    case 'uint':
    case 'int': {
      const raw = v.value.toLocaleString(LOCALE);
      const money = tokenish && /amount|value|balance|wad/i.test(param.name) && v.value < 10n ** 30n;
      return money ? `<b>${esc(brlBig(v.value))}</b> <span class="small">${esc(raw)}</span>` : esc(raw);
    }
    case 'bytes': {
      const role = state.abi?.roles?.[v.value.toLowerCase()];
      return role ? `<b>${esc(role)}</b> <span class="addr" data-copy="${esc(v.value)}">${esc(shortAddr(v.value))}</span>`
        : `<span class="addr" data-copy="${esc(v.value)}">${esc(v.value.length > 70 ? `${v.value.slice(0, 66)}…` : v.value)}</span>`;
    }
    case 'string': return `“${esc(v.value)}”`;
    case 'array': return `[${v.value.map((x) => valueHtml(param, x, book, tokenish)).join(', ')}]`;
    default: return esc(String(v.value));
  }
}

function paramsTable(rows, book, tokenish) {
  if (!rows.length) return `<p class="small">${tr('details.no-arguments')}</p>`;
  return `<table class="data compact"><thead><tr><th>${tr('common.name')}</th><th>${tr('details.type')}</th><th>${tr('details.value')}</th></tr></thead><tbody>${rows
    .map((r) => `<tr><td>${esc(r.name || '–')}${r.indexed ? ` <span class="small">${tr('details.indexed')}</span>` : ''}</td><td><code>${esc(r.type)}</code></td>
      <td>${r.decoded ? valueHtml(r, r.decoded, book, tokenish) : `<span class="addr">${esc(r.raw)}</span>`}</td></tr>`).join('')}</tbody></table>`;
}

const kvHtml = (rows) => `<dl class="kv">${rows.filter(Boolean).map(([k, v]) => `<dt>${esc(tr(k))}</dt><dd>${v}</dd>`).join('')}</dl>`;

function hexBlock(label, hex) {
  if (!hex || hex === '0x') return '';
  return `<details class="hexblock"><summary>${esc(tr(label))} <span class="small">${tr('common.bytes', { n: num(hexBytes(hex)) })}</span></summary>
    <pre class="raw">${esc(hex)}</pre><button class="small-btn" data-copy="${esc(hex)}">${tr('common.copy')}</button></details>`;
}

function isTokenContract(name) {
  return /^(RealDigital|RealTokenizado|STR|SwapOneStep|SwapTwoSteps)/.test(name || '');
}

function renderDetails(d) {
  const tx = d.transaction;
  const rc = d.receipt || null;
  const hasReceipt = rc && rc.blockHash;
  const book = addressBook();
  const toInfo = tx.to ? book.get(tx.to.toLowerCase()) : null;
  const status = !hasReceipt ? 'pending' : (rc.status === '0x1' ? 'success' : 'reverted');
  const flexible = tx.type === '0x42';

  // Call
  const input = tx.input || '0x';
  let callHtml;
  if (!tx.to) {
    callHtml = `<p>${tr('details.creation')} ${rc?.contractAddress ? tr('details.new-contract', { address: addressHtml(rc.contractAddress, book) }) : ''}</p>${hexBlock('details.init-code', input)}`;
  } else if (input === '0x') {
    callHtml = `<p class="small">${tr('details.plain-transfer')}</p>`;
  } else {
    const selector = input.slice(0, 10).toLowerCase();
    const fn = state.abi?.functions?.[selector];
    const args = fn ? decodeParams(fn.inputs, input.slice(10)) : null;
    callHtml = fn
      ? `<p class="fn"><code>${esc(fn.signature)}</code> <span class="small">${tr('details.selector', { selector: esc(selector) })}${toInfo ? '' : ` · ${esc(fn.contracts.join(', '))}`}</span></p>
         ${args ? paramsTable(args, book, isTokenContract(toInfo?.name || fn.contracts[0])) : `<p class="small">${tr('details.abi-mismatch')}</p>`}`
      : `<p class="small">${tr('details.unknown-selector', { selector: `<code>${esc(selector)}</code>` })}</p>`;
    callHtml += hexBlock('details.call-data', input);
  }

  // Gas
  const gasLimit = qty(tx.gas);
  const gasUsed = hasReceipt ? qty(rc.gasUsed) : null;
  const usedPct = gasUsed != null && gasLimit ? Number((gasUsed * 1000n) / gasLimit) / 10 : null;
  const blockPct = gasUsed != null && d.blockGasLimit ? (Number(gasUsed) * 100) / d.blockGasLimit : null;
  const gasHtml = kvHtml([
    ['details.gas.used', gasUsed != null ? `${fmtInt(gasUsed)} <span class="small">${tr('details.gas.of-limit', { limit: fmtInt(gasLimit), pct: num(usedPct) })}</span>
      <span class="meter"><span style="width:${Math.min(100, usedPct)}%"></span></span>` : `<span class="small">${tr('details.gas.not-mined', { n: fmtInt(gasLimit) })}</span>`],
    blockPct != null && ['details.gas.block-share', `${num(blockPct, 2)}% <span class="small">${tr('details.gas.of-block', { gas: num(d.blockGasLimit) })}</span>`],
    ['details.gas.price', `${fmtInt(qty(rc?.effectiveGasPrice ?? tx.gasPrice))} wei`],
    tx.maxFeePerGas && ['details.gas.fees', `${fmtInt(qty(tx.maxFeePerGas))} / ${fmtInt(qty(tx.maxPriorityFeePerGas))} wei`],
    hasReceipt && ['details.gas.cumulative', fmtInt(qty(rc.cumulativeGasUsed))],
  ]);

  // Signature
  const keyBytes = hexBytes(tx.publicKey);
  const sigBytes = flexible ? hexBytes(tx.signature) : 65;
  const sigHtml = kvHtml([
    ['details.sig.algorithm', `${badge(d.dsa || tx.dsaType || tr('details.sig.unknown'))} <span class="small">${tr(d.quantumResistant ? 'details.sig.quantum-resistant' : 'details.sig.classical')}</span>`],
    ['details.sig.type', flexible ? `<code>0x42</code> ${tr('details.sig.flexible')}` : `<code>${esc(tx.type)}</code> ${tr('common.standard')}`],
    flexible && ['details.sig.dsa-id', `<code>${esc(tx.dsaType)}</code>`],
    ['details.sig.title', tr('common.bytes', { n: num(sigBytes) })],
    ['details.sig.key', keyBytes ? `${tr('common.bytes', { n: num(keyBytes) })}${d.hybrid ? ` <span class="small">${tr('details.sig.hybrid-key')}</span>` : ''}`
      : `<span class="small">${tr('details.sig.no-key')}</span>`],
    d.sent && ['details.sig.size', tr('common.bytes', { n: num(d.sent.size) })],
    d.sent && ['details.sig.time', `${num(d.sent.signMs, 2)} ms`],
  ]) + hexBlock('common.public-key', tx.publicKey) + hexBlock('details.sig.title', flexible ? tx.signature : (tx.r ? `${tx.r}${tx.s.slice(2)}${tx.v.slice(2).padStart(2, "0")}` : ''));

  // Events
  const logs = rc?.logs || [];
  const eventsHtml = logs.length ? logs.map((log) => {
    const emitter = book.get(log.address.toLowerCase());
    const ev = state.abi?.events?.[(log.topics[0] || '').toLowerCase()];
    let rows = null;
    if (ev) {
      const indexed = ev.inputs.filter((p) => p.indexed);
      const plain = ev.inputs.filter((p) => !p.indexed);
      const fromData = decodeParams(plain, log.data);
      rows = ev.inputs.map((p) => {
        if (p.indexed) {
          const topic = log.topics[1 + indexed.indexOf(p)] || '';
          return isDynamic(p.type) ? { ...p, raw: `${topic} (hash)` } : { ...p, decoded: decodeStatic(p.type, topic.slice(2)) };
        }
        const hit = fromData?.[plain.indexOf(p)];
        return hit || { ...p, raw: log.data };
      });
    }
    return `<div class="event">
      <div class="event-head"><span class="small">#${Number(log.logIndex)}</span> <b>${esc(ev ? ev.name : tr('details.events.unknown'))}</b>
        <span class="small">${tr('details.events.emitted-by')}</span> ${addressHtml(log.address, book)}</div>
      ${rows ? paramsTable(rows, book, isTokenContract(emitter?.name)) : `<pre class="raw">${esc(JSON.stringify({ topics: log.topics, data: log.data }, null, 2))}</pre>`}
    </div>`;
  }).join('') : `<p class="small">${tr(hasReceipt ? 'details.events.none' : 'details.not-mined')}</p>`;

  // Overview
  const when = d.blockTimestamp ? new Date(d.blockTimestamp * 1000) : null;
  const overview = kvHtml([
    ['common.status', `<span class="status ${status}">${statusLabel(status)}</span>`],
    ['common.block', hasReceipt ? `#${num(Number(rc.blockNumber))} <span class="small">${tr('details.position', { i: Number(rc.transactionIndex) })}${d.blockTransactions != null ? tr('details.position-of', { n: d.blockTransactions }) : ''}</span>` : '–'],
    when && ['common.time', `${when.toLocaleString(LOCALE)}`],
    ['details.from', addressHtml(tx.from, book)],
    ['details.to', tx.to ? addressHtml(tx.to, book) : `<span class="small">${tr('details.to-creation')}</span>`],
    ['details.value', `${fmtInt(qty(tx.value))} wei`],
    ['details.nonce', String(Number(tx.nonce))],
    ['common.chain-id', String(Number(tx.chainId))],
    d.sent && ['common.operation', `${esc(d.sent.operation ? operationTitle(d.sent.operation) : '–')}${d.sent.node ? ` <span class="small">${tr('details.via', { node: esc(d.sent.node) })}</span>` : ''}`],
    ['details.data-from', `${esc(d.node)} <span class="small">${esc(d.nodeUrl)}</span>`],
    hasReceipt && ['details.block-hash', `<span class="addr" data-copy="${esc(rc.blockHash)}">${esc(rc.blockHash)}</span>`],
  ]);

  const raw = (title, method, obj) => `<details class="hexblock"><summary>${esc(tr(title))} <code>${method}</code></summary>
    <pre class="raw">${esc(JSON.stringify(obj, null, 2))}</pre><button class="small-btn" data-copy="${esc(JSON.stringify(obj, null, 2))}">${tr('details.copy-json')}</button></details>`;

  $('#tx-dialog-title').innerHTML = `${tr('details.title')} <span class="status ${status}">${statusLabel(status)}</span>`;
  $('#tx-dialog-body').innerHTML = `
    <p class="txhash"><span class="hash" data-copy="${esc(tx.hash)}" title="${tr('common.copy')}">${esc(tx.hash)}</span></p>
    <div class="detail-grid">
      <section class="detail"><h3>${tr('tab.overview')}</h3>${overview}</section>
      <section class="detail"><h3>${tr('details.call')}${toInfo ? ` <span class="small">${tr('details.call-to', { name: esc(toInfo.name) })}</span>` : ''}</h3>${callHtml}</section>
      <section class="detail"><h3>${tr('details.sig.title')}</h3>${sigHtml}</section>
      <section class="detail"><h3>${tr('details.gas.title')}</h3>${gasHtml}</section>
      <section class="detail wide"><h3>${tr('details.events.title')} <span class="small">${logs.length}</span></h3>${eventsHtml}</section>
      <section class="detail wide"><h3>${tr('details.raw')}</h3>
        ${raw('details.title', 'eth_getTransactionByHash', tx)}
        ${raw('details.receipt', 'eth_getTransactionReceipt', d.receipt)}</section>
    </div>`;
}

async function showDetails(hash, node) {
  const dialog = $('#tx-dialog');
  $('#tx-dialog-title').textContent = tr('details.title');
  $('#tx-dialog-body').innerHTML = `<p class="muted">${tr('app.loading')}</p>`;
  if (!dialog.open) dialog.showModal();
  try {
    if (!state.abi) state.abi = await api('/api/abi');
    const d = await api(`/api/transactions/${encodeURIComponent(hash)}${node ? `?node=${encodeURIComponent(node)}` : ''}`);
    renderDetails(d);
  } catch (err) {
    $('#tx-dialog-body').innerHTML = `<p class="op-result err">${esc(err.message)}</p>`;
  }
}

// A details link, or a click anywhere on a transaction row except on something with its own action (copy).
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-details]');
  if (!b || (b.tagName === 'TR' && e.target.closest('[data-copy], a, button'))) return;
  if (b.tagName === 'TR' && getSelection()?.toString()) return; // selecting text, not opening
  showDetails(b.dataset.details, b.dataset.node);
});
document.addEventListener('keydown', (e) => {
  const row = e.target.closest?.('tr[data-details]');
  if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); showDetails(row.dataset.details, row.dataset.node); }
});
$('#tx-dialog-close').addEventListener('click', () => $('#tx-dialog').close());
// A click on the backdrop (outside the panel) closes the dialog.
$('#tx-dialog').addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  if (e.target === e.currentTarget && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) {
    e.currentTarget.close();
  }
});

// ------------------------------------------------------------------ jobs

function renderChips(container, selected) {
  $(container).innerHTML = PROFILES.map((p) => `<label class="chip"><input type="checkbox" value="${esc(p)}" ${selected.includes(p) ? 'checked' : ''}> ${badge(profileLabel(p))}</label>`).join('');
}
renderChips('#flows-dsas', PROFILES);
renderChips('#bench-dsas', ['SECP256K1:std', 'SECP256K1-MLDSA44']);

function checked(container) {
  return [...document.querySelectorAll(`${container} input:checked`)].map((i) => i.value);
}

// ------------------------------------------------------------------ load test inputs

/** The load test's bounds, as LoadTest.Config checks them on the server. */
const BENCH = { minClients: 2, maxClients: 500, maxRate: 10000, minSeconds: 5, maxSeconds: 3600 };
const BENCH_FIELDS = ['dsas', 'rates', 'seconds', 'clients', 'nodes'];
/** Fields whose error is shown: each once the user leaves it, all once they try to run. */
const benchTouched = new Set();

const wholeNumber = (text) => (/^\s*\d+\s*$/.test(text) ? Number(text) : NaN);
const csv = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);
const number = (n) => n.toLocaleString(document.documentElement.lang || 'en-US');

function isNodeUrl(text) {
  try {
    const url = new URL(text);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname;
  } catch {
    return false;
  }
}

/** The load test request and, per field, what is wrong with it ('' when nothing is). */
function benchInputs() {
  const dsas = checked('#bench-dsas');
  const seconds = wholeNumber($('#bench-seconds').value);
  const clients = wholeNumber($('#bench-clients').value);
  const rates = csv($('#bench-rates').value).map((s) => (/^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN));
  const nodes = csv($('#bench-nodes').value);
  const secondsOk = seconds >= BENCH.minSeconds && seconds <= BENCH.maxSeconds;
  let ratesError = '';
  if (!rates.length || rates.some((r) => !(r > 0) || r > BENCH.maxRate)) {
    ratesError = tr('eval.bench.invalid.rates', { max: number(BENCH.maxRate) });
  } else if (secondsOk) {
    const idle = rates.find((r) => Math.round(r * seconds) < 1);
    if (idle !== undefined) ratesError = tr('eval.bench.invalid.empty-level', { rate: number(idle), seconds });
  }
  const badNode = nodes.find((u) => !isNodeUrl(u));
  return {
    body: { dsas, rates, seconds, clients, nodes },
    errors: {
      dsas: dsas.length ? '' : tr('eval.bench.invalid.dsas'),
      rates: ratesError,
      seconds: secondsOk ? '' : tr('eval.bench.invalid.seconds', { min: BENCH.minSeconds, max: number(BENCH.maxSeconds) }),
      clients: clients >= BENCH.minClients && clients <= BENCH.maxClients
        ? '' : tr('eval.bench.invalid.clients', { min: BENCH.minClients, max: BENCH.maxClients }),
      nodes: badNode === undefined ? '' : tr('eval.bench.invalid.nodes', { url: badNode }),
    },
  };
}

/** Shows the errors of the touched fields under them; returns the request, or null while any field is wrong. */
function checkBenchInputs() {
  const { body, errors } = benchInputs();
  for (const field of BENCH_FIELDS) {
    const message = benchTouched.has(field) ? errors[field] : '';
    const note = $(`#bench-${field}-error`);
    note.textContent = message;
    note.classList.toggle('hidden', !message);
    const input = field === 'dsas' ? $('#bench-dsas') : $(`#bench-${field}`);
    input.classList.toggle('invalid', !!message);
    if (field === 'dsas') input.setAttribute('aria-invalid', String(!!message));
    else input.setCustomValidity(message);
  }
  return BENCH_FIELDS.some((f) => errors[f]) ? null : body;
}

for (const field of BENCH_FIELDS) {
  const input = $(`#bench-${field}`);
  input.addEventListener('change', () => { benchTouched.add(field); checkBenchInputs(); });
  input.addEventListener('input', () => { if (benchTouched.size) checkBenchInputs(); renderBenchPlan(); });
}

/** Says, under the form, that the whole test runs again for each selected algorithm, and what each run does. */
function renderBenchPlan() {
  const { body, errors } = benchInputs();
  const plan = $('#bench-plan');
  if (!body.dsas.length || errors.rates || errors.seconds || errors.clients) {
    plan.textContent = tr('eval.bench.plan-once');
    return;
  }
  plan.textContent = tr(body.dsas.length === 1 ? 'eval.bench.plan-one' : 'eval.bench.plan', {
    n: body.dsas.length,
    clients: 2 * body.clients,
    levels: body.rates.length,
    seconds: body.seconds,
  });
}
renderBenchPlan();

async function startJob(kind) {
  let body = {};
  if (kind === 'flows') body = { dsas: checked('#flows-dsas') };
  if (kind === 'bench') {
    BENCH_FIELDS.forEach((f) => benchTouched.add(f));
    body = checkBenchInputs();
    if (!body) {
      const first = $('#tab-evaluation .field-error:not(.hidden)')?.id.replace('-error', '');
      (first === 'bench-dsas' ? $('#bench-dsas input') : $(`#${first}`))?.focus();
      return;
    }
  }
  try {
    const job = await api(`/api/jobs/${kind}`, { method: 'POST', body });
    state.jobs.set(job.id, { ...job, log: [] });
    if (kind === 'demo' || kind === 'deploy') {
      showSetupJob(job.id);
    } else {
      selectJob(job.id);
    }
    renderJobs();
  } catch (err) {
    toast(err.message);
  }
}

document.querySelectorAll('[data-job]').forEach((b) => b.addEventListener('click', () => startJob(b.dataset.job)));
$('#btn-demo').addEventListener('click', () => startJob('demo'));
$('#btn-deploy').addEventListener('click', () => startJob('deploy'));

async function loadJobs() {
  for (const j of await api('/api/jobs')) state.jobs.set(j.id, { ...j, log: state.jobs.get(j.id)?.log || [] });
  renderJobs();
}

/** A job that has not ended: it still blocks the others. */
const isActive = (status) => status === 'running' || status === 'stopping';

$('#btn-stop-job').addEventListener('click', async () => {
  const id = state.selectedJob;
  try {
    const summary = await api(`/api/jobs/${id}/stop`, { method: 'POST' });
    onJob(summary);
  } catch (err) {
    toast(err.message);
  }
});

function renderJobs() {
  const jobs = [...state.jobs.values()].sort((a, b) => b.id - a.id);
  $('#jobs').innerHTML = jobs.length ? jobs.map((j) => `<div class="job ${j.id === state.selectedJob ? 'selected' : ''}" data-id="${j.id}">
      <span><b>${esc(jobTitle(j))}</b> <span class="status ${esc(j.status)}">${esc(statusLabel(j.status))}</span></span>
      <span class="when">${time(j.startedAt)}${j.endedAt ? ` – ${time(j.endedAt)}` : ''}</span>
    </div>`).join('') : `<p class="muted">${tr('eval.runs.empty')}</p>`;
  document.querySelectorAll('.job').forEach((el) => el.addEventListener('click', () => selectJob(Number(el.dataset.id))));
  const running = jobs.some((j) => isActive(j.status));
  document.querySelectorAll('[data-job], #btn-demo, #btn-deploy').forEach((b) => { b.disabled = running; });
}

async function selectJob(id) {
  state.selectedJob = id;
  const full = await api(`/api/jobs/${id}`);
  state.jobs.set(id, full);
  renderJobs();
  renderJobDetail();
}

function renderJobDetail() {
  const job = state.jobs.get(state.selectedJob);
  $('#job-detail').classList.toggle('hidden', !job);
  if (!job) return;
  $('#job-title').textContent = jobTitle(job);
  $('#job-status').className = `status ${job.status}`;
  $('#job-status').textContent = statusLabel(job.status) + (job.error && job.status !== 'stopped' ? `: ${job.error}` : '');
  const stop = $('#btn-stop-job');
  stop.classList.toggle('hidden', !isActive(job.status));
  const stopping = job.status === 'stopping';
  stop.disabled = stopping;
  stop.classList.toggle('stopping', stopping);
  stop.setAttribute('aria-busy', String(stopping));
  stop.textContent = tr(stopping ? 'eval.runs.stopping' : 'eval.runs.stop');
  const log = $('#job-log');
  const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 20;
  log.textContent = (job.log || []).join('\n') || tr('app.starting');
  if (atBottom) log.scrollTop = log.scrollHeight;
  $('#job-report').innerHTML = job.report ? markdown(job.report) : '';
}

let setupJob = null;
function showSetupJob(id) {
  setupJob = id;
  const box = $('#setup-job');
  box.classList.remove('hidden');
  box.innerHTML = `<pre class="console" id="setup-log">${tr('app.starting')}</pre>`;
}

function onJobLog({ id, line }) {
  const job = state.jobs.get(id);
  if (job) (job.log = job.log || []).push(line);
  if (id === state.selectedJob) renderJobDetail();
  if (id === setupJob) {
    const pre = $('#setup-log');
    if (pre) {
      pre.textContent = (job?.log || [line]).join('\n');
      pre.scrollTop = pre.scrollHeight;
    }
  }
}

async function onJob(summary) {
  const known = state.jobs.get(summary.id);
  state.jobs.set(summary.id, { ...(known || {}), ...summary, log: known?.log || [] });
  renderJobs();
  if (!isActive(summary.status)) {
    if (summary.id === state.selectedJob) selectJob(summary.id);
    if (summary.id === setupJob) {
      if (summary.status === 'done') {
        toast(tr('setup.ready'));
        $('#setup-job').classList.add('hidden');
        setupJob = null;
      }
      await Promise.all([loadAccounts(), loadDeployment()]);
      refreshBalances();
    }
  } else if (summary.id === state.selectedJob) {
    renderJobDetail();
  }
}

// ------------------------------------------------------------------ minimal Markdown for the reports

function inline(s) {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\*([^*]+)\*/g, '<i>$1</i>')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

/** Renders the reports' Markdown: headings, tables, lists, paragraphs and <details> blocks. Input is escaped first. */
function markdown(text) {
  const lines = esc(text).split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^&lt;details&gt;&lt;summary&gt;(.*)&lt;\/summary&gt;$/.test(line.trim())) {
      out.push(`<details><summary>${line.trim().replace(/^&lt;details&gt;&lt;summary&gt;(.*)&lt;\/summary&gt;$/, '$1')}</summary>`);
      i++;
    } else if (line.trim() === '&lt;/details&gt;') {
      out.push('</details>');
      i++;
    } else if (/^#{1,4} /.test(line)) {
      const level = Math.min(line.match(/^#+/)[0].length, 3);
      out.push(`<h${level}>${inline(line.replace(/^#+ /, ''))}</h${level}>`);
      i++;
    } else if (line.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++]);
      const cells = (r) => r.replace(/^\|/, '').replace(/\|\s*$/, '').split(/(?<!\\)\|/).map((c) => inline(c.trim().replace(/\\\|/g, '|')));
      const body = rows.filter((r, n) => !(n === 1 && /^\|[\s|:-]+$/.test(r)));
      out.push(`<table><thead><tr>${cells(body[0]).map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.slice(1)
        .map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
    } else if (/^\s*[-*] /.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*] /.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*] /, ''));
      out.push(`<ul>${items.map((it) => `<li>${inline(it)}</li>`).join('')}</ul>`);
    } else if (line.trim() === '') {
      i++;
    } else {
      const para = [];
      while (i < lines.length && lines[i].trim() !== '' && !/^(#|\||\s*[-*] |&lt;)/.test(lines[i])) para.push(lines[i++]);
      if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`);
      else i++;
    }
  }
  return out.join('\n');
}

// ------------------------------------------------------------------ live events

function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('block', (e) => onBlock(JSON.parse(e.data).number));
  es.addEventListener('tx', (e) => {
    const t = JSON.parse(e.data);
    state.txs.set(t.id, t);
    renderTransactions();
    if (t.status !== 'pending') refreshBalances();
  });
  es.addEventListener('job', (e) => onJob(JSON.parse(e.data)));
  es.addEventListener('job-log', (e) => onJobLog(JSON.parse(e.data)));
  es.addEventListener('accounts', () => loadAccounts().then(refreshBalances));
  es.addEventListener('nodes', () => loadNodes());
  es.addEventListener('balances-changed', () => {
    loadDeployment().then(refreshBalances);
    // Another tab or user may have proposed, accepted or cancelled: keep the lists shown up to date.
    if (usesProposals(state.operations.find((o) => o.id === $('#op-select').value))) refreshProposals();
  });
  es.onerror = () => { state.eventsOpen = false; $('#netdot').className = 'dot down'; };
  es.onopen = () => { state.eventsOpen = true; loadNetwork(); };
}

// ------------------------------------------------------------------ start

(async function start() {
  $('#runs-note').textContent = tr('eval.runs.subtitle')
    + (LANG === FALLBACK_LANGUAGE ? '' : ` ${tr('eval.runs.english-only')}`);
  renderBalances();
  renderTransactions();
  await loadNetwork();
  await Promise.all([loadNodes(), loadAccounts(), loadDeployment(), loadOperations(), loadTransactions(), loadJobs()]);
  refreshBalances();
  connectEvents();
  setInterval(loadNetwork, 15000);
  setInterval(loadNodes, 10000);
})();
