/**
 * grandprix.js - the Goblin Grand Prix: the speed test leaderboard, kept by
 * scores.ipgoblin.com.
 *
 * Shows the top ten under the speed test. When a test finishes, speedtest.js
 * announces it (a `goblin:speedtest` event) with the receipts the speed server
 * signed while it ran, and this offers to carve the result onto the board.
 * Nothing is posted unless the tester asks.
 *
 * Optional by design: if the scoreboard cannot be reached, the speed test
 * works exactly as before and the board stays hidden.
 */
(() => {
  const root = document.getElementById('gp');
  const form = document.getElementById('gp-entry');
  if (!root || !form || !window.fetch || !window.AbortController) return;

  const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  const base = local ? 'http://127.0.0.1:8789' : 'https://scores.ipgoblin.com';
  const SHOWN = 10;
  const NAME_MAX = 10;
  const TIMEOUT_MS = 8000;
  const STORE_PLAYER = 'goblin-grand-prix.player';
  const STORE_NAME = 'goblin-grand-prix.name';

  // Offered to a first-timer so carving is one click. Typing replaces it.
  const GOBLIN_NAMES = [
    'GRIMBLE', 'SNAGTOOTH', 'WORTNOSE', 'GRUBNUK', 'SKITTER', 'MUDFLAP', 'NIBBLES',
    'GRISTLE', 'SNIVEL', 'KNUCKLES', 'FESTER', 'DRIBBLE', 'GOBBO', 'SCABBY', 'BOGWART',
  ];

  const el = {
    rows: document.getElementById('gp-rows'),
    status: document.getElementById('gp-status'),
    name: document.getElementById('gp-name'),
    post: document.getElementById('gp-post'),
    skip: document.getElementById('gp-skip'),
    msg: document.getElementById('gp-msg'),
    result: document.getElementById('gp-result'),
  };

  const store = {
    get(key) {
      try { return localStorage.getItem(key) || ''; } catch { return ''; }
    },
    set(key, value) {
      try { localStorage.setItem(key, value); } catch { /* private browsing */ }
    },
  };

  /** The scoreboard's own name rules, so what you type is what goes up. */
  const cleanName = (raw) => String(raw ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ._!?-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX)
    .trim();

  // Not an account: a random id, so your best run on each network is one line
  // on the board.
  let player = store.get(STORE_PLAYER);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(player)) {
    player = crypto.randomUUID
      ? crypto.randomUUID()
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    store.set(STORE_PLAYER, player);
  }

  let pending = null;
  let busy = false;

  async function request(path, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const init = body === undefined
      ? { signal: ctrl.signal }
      : {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      };
    let res;
    try {
      res = await fetch(base + path, init);
    } catch {
      throw new Error('The scoreboard is out of reach. Try again in a moment.');
    } finally {
      clearTimeout(timer);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.error) || `The scoreboard said ${res.status}.`);
    return data;
  }

  /** Speeds the way the speed test shows them. */
  function mbps(v) {
    const n = Number(v);
    if (n >= 100) return String(Math.round(n));
    return n >= 10 ? n.toFixed(1) : n.toFixed(2);
  }

  const ms = (v) => (Number(v) >= 100 ? String(Math.round(v)) : Number(v).toFixed(1));

  function cell(text, className) {
    const td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text;
    return td;
  }

  function row(e) {
    const tr = document.createElement('tr');
    if (e.rank === 1) tr.classList.add('first');
    if (e.you) tr.classList.add('you');

    tr.append(cell(e.rank === 1 ? '👑' : String(e.rank), 'gp-rank'));

    const who = document.createElement('td');
    who.className = 'gp-who';
    const name = document.createElement('span');
    name.className = 'gp-name-cell';
    name.textContent = e.name;
    who.append(name);
    if (e.title) {
      const title = document.createElement('span');
      title.className = 'gp-title-label';
      title.textContent = e.title;
      who.append(' ', title);
    }
    if (e.you) {
      const tag = document.createElement('span');
      tag.className = 'gp-you';
      tag.textContent = 'you';
      who.append(' ', tag);
    }
    if (e.isp || e.country) {
      const where = document.createElement('span');
      where.className = 'gp-isp';
      if (e.country && /^[A-Z]{2}$/.test(e.country)) {
        const flag = document.createElement('img');
        flag.src = `https://flagcdn.com/w20/${e.country.toLowerCase()}.png`;
        flag.alt = e.country;
        flag.width = 16;
        flag.height = 12;
        flag.loading = 'lazy';
        where.append(flag, ' ');
      }
      where.append(e.isp || e.country);
      who.append(where);
    }
    tr.append(who);

    tr.append(cell(mbps(e.down), 'gp-num gp-down'), cell(mbps(e.up), 'gp-num'), cell(ms(e.ping), 'gp-num'));
    return tr;
  }

  function gapRow() {
    const tr = document.createElement('tr');
    tr.className = 'gp-gap';
    const td = cell('…');
    td.colSpan = 5;
    tr.append(td);
    return tr;
  }

  /** What it takes to get on, or where you stand. */
  function standing(board) {
    if (board.yours) return `You are #${board.yours.rank} of ${board.size}. Don't get knocked off.`;
    const open = board.size - board.top.length;
    if (board.cutoff > 0) return `Beat ${mbps(board.cutoff)} Mbps down to get on the board.`;
    if (open === board.size) return 'Nobody yet. The first verified result takes the crown.';
    return `${open} ${open === 1 ? 'place' : 'places'} left, so any verified result gets on.`;
  }

  function render(board) {
    const lines = board.top.slice(0, SHOWN).map(row);
    if (board.yours && board.yours.rank > SHOWN) lines.push(gapRow(), row(board.yours));
    el.rows.replaceChildren(...lines);
    root.classList.toggle('is-empty', !board.top.length);
    el.status.textContent = standing(board);
    root.hidden = false;
  }

  function say(text, error = false) {
    el.msg.textContent = text;
    el.msg.classList.toggle('is-error', error);
  }

  function setBusy(on) {
    busy = on;
    el.name.disabled = on;
    el.post.disabled = on;
    el.skip.disabled = on;
  }

  function offer(result) {
    pending = result;
    el.result.hidden = true;
    el.name.value = cleanName(store.get(STORE_NAME)) || GOBLIN_NAMES[Math.floor(Math.random() * GOBLIN_NAMES.length)];
    say('');
    setBusy(false);
    form.hidden = false;
  }

  function withdraw() {
    pending = null;
    form.hidden = true;
    el.result.hidden = true;
    say('');
  }

  function posted(data) {
    const { yours, posted: run } = data;
    // Name the line the run went on: the network the speed server saw the
    // test on, which is not always the one the page loaded on.
    const on = run.isp ? ` on ${run.isp}` : '';
    let text;
    if (!yours && data.cutoff > 0) {
      text = `Carved${on}, but not fast enough for the top ${data.size} yet. Beat ${mbps(data.cutoff)} Mbps to get on.`;
    } else if (!yours) {
      text = `Carved${on}.`;
    } else if (run.improved) {
      text = `Carved! ${run.name} is #${yours.rank} in the Goblin Grand Prix${on}.`;
    } else {
      text = `Carved, but your best${on} is still faster. It stays #${yours.rank}.`;
    }
    el.result.replaceChildren(text, ' ');
    const link = document.createElement('a');
    link.href = '#gp';
    link.textContent = 'See the board';
    el.result.append(link);
    el.result.hidden = false;
  }

  async function post() {
    if (!pending || busy) return;
    const name = cleanName(el.name.value);
    if (!/[A-Z0-9]/.test(name)) {
      say('Give the goblins a name to carve.', true);
      return;
    }
    el.name.value = name;
    setBusy(true);
    say('The goblins are checking your receipts…');
    try {
      const title = window.GoblinFun ? window.GoblinFun.selectedTitle() : '';
      const data = await request('/v1/speed/results', { ...pending, player, name, title: title || null });
      store.set(STORE_NAME, name);
      pending = null;
      form.hidden = true;
      say('');
      posted(data);
      render(data);
    } catch (err) {
      say(err.message, true);
    } finally {
      setBusy(false);
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    post();
  });
  el.skip.addEventListener('click', withdraw);
  el.name.maxLength = NAME_MAX;
  el.name.addEventListener('input', () => {
    const v = el.name.value;
    const clean = v.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
      .replace(/[^A-Z0-9 ._!?-]/g, '').slice(0, NAME_MAX);
    if (clean !== v) el.name.value = clean;
    say('');
  });

  document.addEventListener('goblin:speedtest-start', withdraw);
  document.addEventListener('goblin:speedtest', (e) => {
    if (e.detail && Array.isArray(e.detail.receipts) && e.detail.receipts.length) offer(e.detail);
  });

  request(`/v1/speed/leaderboard?limit=${SHOWN}&player=${encodeURIComponent(player)}`)
    .then(render)
    .catch(() => {});
})();
