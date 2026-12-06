/**
 * The public hall of fame at scores.ipgoblin.com: every table, server-rendered,
 * no script. Names are already restricted to [A-Z0-9 ._!?-], and everything is
 * escaped anyway.
 */

import { GAMES } from './games.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const num = (n) => Number(n).toLocaleString('en-US');

function progress(game, e) {
  if (e.won) return '<span class="won" title="Beat the Root Daemon">&#9733; won</span>';
  return GAMES[game].canWin ? `level ${e.level}` : `lv ${e.level}`;
}

function table(game, t) {
  if (!t.top.length) {
    return `<p class="empty">Nobody yet. The top spot is up for grabs.</p>`;
  }
  const body = t.top.map((e) => `
      <tr${e.rank === 1 ? ' class="first"' : ''}>
        <td class="rank">${e.rank === 1 ? '&#128081;' : e.rank}</td>
        <td class="name">${esc(e.name)}</td>
        <td class="score">${num(e.score)}</td>
        <td class="prog">${progress(game, e)}</td>
      </tr>`).join('');
  return `
    <table class="board">
      <caption class="sr">${esc(GAMES[game].title)} high scores</caption>
      <thead><tr><th scope="col">#</th><th scope="col">Name</th><th scope="col">Score</th><th scope="col">Reached</th></tr></thead>
      <tbody>${body}
      </tbody>
    </table>`;
}

/** What it takes to get on the table. */
function cutoff(t) {
  const open = t.size - t.top.length;
  if (t.cutoff > 0) return `To get on, beat <strong>${num(t.cutoff)}</strong>.`;
  if (open === t.size) return 'Any score gets on.';
  return `${open} ${open === 1 ? 'place' : 'places'} left, so any score gets on.`;
}

function card(game, t) {
  const g = GAMES[game];
  return `
  <section class="game" aria-labelledby="h-${game}">
    <header class="game-head">
      <h2 id="h-${game}">${esc(g.title)}</h2>
      <p class="blurb">${esc(g.blurb)}</p>
    </header>
    ${table(game, t)}
    <p class="cutoff">${cutoff(t)}</p>
    <a class="play" href="${esc(g.url)}">Play ${esc(g.title)} &rarr;</a>
  </section>`;
}

const CSS = `
  :root { --bg:#0d1408; --panel:rgba(16,28,10,.92); --slime:#7dff3c; --gold:#ffc63c; --ink:#e7ffd8; --muted:#9bbd83; --border:rgba(125,255,60,.28); }
  * { box-sizing:border-box; }
  body { margin:0; min-height:100vh; padding:40px 16px 56px; color:var(--ink);
    font-family:ui-monospace,"SFMono-Regular","Courier New",monospace;
    background:radial-gradient(circle at 20% 0%,#26401356 0%,transparent 55%),linear-gradient(180deg,#0d1408 0%,#16240d 100%);
    background-attachment:fixed; }
  a { color:var(--slime); }
  .wrap { max-width:960px; margin:0 auto; }
  .kicker { margin:0; font-size:.8rem; color:var(--muted); letter-spacing:.06em; }
  h1 { margin:.2em 0 .1em; font-size:clamp(2rem,7vw,3.4rem); letter-spacing:.12em; color:var(--gold);
    text-shadow:0 0 18px rgba(255,198,60,.35); }
  .sub { margin:0 0 28px; color:var(--muted); font-size:.9rem; line-height:1.6; }
  .games { display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:18px; }
  .game { display:flex; flex-direction:column; padding:20px; border:1px solid var(--border); border-radius:14px; background:var(--panel); }
  .game-head { display:flex; align-items:baseline; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:14px; }
  h2 { margin:0; font-size:1.25rem; letter-spacing:.1em; color:var(--gold); }
  .blurb { margin:0; font-size:.75rem; color:var(--muted); text-transform:uppercase; letter-spacing:.08em; }
  .board { width:100%; border-collapse:collapse; font-size:.9rem; }
  .board th { text-align:left; font-weight:normal; font-size:.68rem; letter-spacing:.1em; text-transform:uppercase;
    color:var(--muted); padding:0 6px 6px; border-bottom:1px solid var(--border); }
  .board td { padding:6px; border-bottom:1px solid rgba(125,255,60,.08); }
  .board .rank { width:2.4em; color:var(--muted); text-align:right; }
  .board .name { letter-spacing:.06em; word-break:break-all; }
  .board .title { display:inline-block; margin-left:4px; padding:1px 6px; border:1px solid rgba(255,198,60,.38);
    border-radius:999px; color:var(--gold); font-size:.62rem; letter-spacing:.04em; vertical-align:1px; }
  .board .score, .board th:nth-child(3) { text-align:right; color:var(--gold); font-variant-numeric:tabular-nums; }
  .board .prog, .board th:nth-child(4) { text-align:right; color:var(--muted); font-size:.75rem; white-space:nowrap; }
  .board tr.first .name { color:var(--gold); font-weight:700; }
  .won { color:var(--gold); }
  .empty { margin:0; padding:14px; border:1px dashed var(--border); border-radius:10px; color:var(--muted); font-size:.85rem; }
  .cutoff { margin:14px 0 0; font-size:.82rem; color:var(--muted); }
  .cutoff strong { color:var(--gold); }
  .play { align-self:flex-start; margin-top:auto; padding:9px 16px; border:1px solid var(--slime); border-radius:999px;
    text-decoration:none; font-weight:700; letter-spacing:.04em; }
  .cutoff + .play { margin-top:18px; }
  .play:hover, .play:focus-visible { background:var(--slime); color:#0d1408; outline:none; }
  footer { margin-top:32px; font-size:.78rem; line-height:1.7; color:var(--muted); }
  .also { margin:22px 0 0; font-size:.85rem; color:var(--muted); }
  .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
`;

/** A whole page: the arcade's look, with `css` added and `main` inside. */
function shell({ title, description, css = '', main }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<meta name="theme-color" content="#0d1408">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Crect width='16' height='16' fill='%230d1408'/%3E%3Cpath d='M3 5h10v6H3z' fill='%238ede4f'/%3E%3Cpath d='M5 7h2v2H5zm4 0h2v2H9z' fill='%23d8382f'/%3E%3C/svg%3E">
<style>
${CSS}${css}</style>
</head>
<body>
<main class="wrap">${main}</main>
</body>
</html>
`;
}

export function renderPage(tables) {
  const cards = Object.entries(tables).map(([game, t]) => card(game, t)).join('');
  return shell({
    title: 'High scores &mdash; the goblin arcade',
    description: 'The top ten runs in GOBLIN HOARD and GHOUL TIME, the goblin arcade at ipgoblin.com.',
    main: `
  <p class="kicker"><a href="https://ipgoblin.com/#arcade">ipgoblin.com</a> / the goblin arcade</p>
  <h1>HIGH SCORES</h1>
  <p class="sub">The top ten in each game. Nothing is ever reset: a name stays on the table until ten
    better runs push it off.</p>
  <div class="games">${cards}
  </div>
  <p class="also">Faster than a goblin? <a href="/speed">The Goblin Grand Prix</a> ranks the hundred
    fastest speed tests.</p>
  <footer>
    <p>One line per player: your best run. Names and scores are all the goblins keep &mdash;
      no accounts, no cookies. The JSON behind this page is at <a href="/v1/boards?limit=10">/v1/boards</a>.</p>
    <p><a href="https://github.com/RTPDataSolutions/ipgoblin.com">Source on GitHub</a></p>
  </footer>
`,
  });
}

/* ------------------------------------------------------- the grand prix */

const SPEED_CSS = `
  .race { display:flex; flex-direction:column; padding:20px; border:1px solid var(--border); border-radius:14px; background:var(--panel); }
  .gp .who { word-break:break-word; }
  .gp .name { letter-spacing:.06em; }
  .gp .isp { display:block; margin-top:2px; font-size:.72rem; color:var(--muted); letter-spacing:0; }
  .gp .flag { margin-right:4px; }
  .gp .mbps, .gp th.num { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
  .gp td.down { color:var(--gold); font-weight:700; }
  .gp td.up, .gp td.ping { color:var(--muted); font-size:.82rem; }
  .gp tr.first .name { color:var(--gold); font-weight:700; }
  @media (max-width:520px) {
    .race { padding:14px 10px; }
    .gp { font-size:.82rem; }
    .gp td, .gp th { padding-left:4px; padding-right:4px; }
  }
`;

/** Speeds as the speed test shows them. */
function mbps(v) {
  const n = Number(v);
  if (n >= 100) return String(Math.round(n));
  return n >= 10 ? n.toFixed(1) : n.toFixed(2);
}

function ms(v) {
  const n = Number(v);
  return n >= 100 ? String(Math.round(n)) : n.toFixed(1);
}

/** Regional indicator letters, which most systems draw as a flag. */
function flag(country) {
  if (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country)) return '';
  const emoji = String.fromCodePoint(...[...country].map((c) => 0x1f1a5 + c.charCodeAt(0)));
  return `<span class="flag" role="img" aria-label="${esc(country)}">${emoji}</span>`;
}

function speedRows(top) {
  return top.map((e) => `
      <tr${e.rank === 1 ? ' class="first"' : ''}>
        <td class="rank">${e.rank === 1 ? '&#128081;' : e.rank}</td>
        <td class="who"><span class="name">${esc(e.name)}</span>${e.title
          ? `<span class="title">${esc(e.title)}</span>` : ''}${e.country || e.isp
          ? `<span class="isp">${flag(e.country)}${esc(e.isp || e.country)}</span>` : ''}</td>
        <td class="mbps down">${mbps(e.down)}</td>
        <td class="mbps up">${mbps(e.up)}</td>
        <td class="mbps ping">${ms(e.ping)}</td>
      </tr>`).join('');
}

function speedCutoff(b) {
  const open = b.size - b.top.length;
  if (b.cutoff > 0) return `To get on, beat <strong>${mbps(b.cutoff)} Mbps</strong> down.`;
  if (open === b.size) return 'Any verified result gets on.';
  return `${open} ${open === 1 ? 'place' : 'places'} left, so any verified result gets on.`;
}

export function renderSpeedPage(b) {
  const board = b.top.length
    ? `
    <table class="board gp">
      <caption class="sr">The Goblin Grand Prix: the fastest speed tests</caption>
      <thead><tr><th scope="col">#</th><th scope="col">Goblin</th><th scope="col" class="num">Down</th><th scope="col" class="num">Up</th><th scope="col" class="num">Ping</th></tr></thead>
      <tbody>${speedRows(b.top)}
      </tbody>
    </table>`
    : '<p class="empty">Nobody yet. The fastest goblin in the land is whoever runs the test first.</p>';

  return shell({
    title: 'The Goblin Grand Prix &mdash; the fastest speed tests at ipgoblin.com',
    description: 'The hundred fastest connections the goblins have raced at ipgoblin.com, ranked by download speed.',
    css: SPEED_CSS,
    main: `
  <p class="kicker"><a href="https://ipgoblin.com/#speedtest">ipgoblin.com</a> / the speed test</p>
  <h1>GOBLIN GRAND PRIX</h1>
  <p class="sub">The hundred fastest connections the goblins have raced, ranked by download. Every
    result is checked against receipts from the speed server, and nothing is ever reset: a line stays
    on until a hundred faster ones push it off. Speeds in Mbps, ping in milliseconds.</p>
  <section class="race" aria-label="The board">${board}
    <p class="cutoff">${speedCutoff(b)}</p>
    <a class="play" href="https://ipgoblin.com/#speedtest">Race the goblins &rarr;</a>
  </section>
  <footer>
    <p>One line per tester per network: their fastest run from each provider they race from. A name,
      the speeds, a country and the network are all the goblins keep &mdash; no IP addresses, no
      accounts, no cookies. The JSON behind this page is
      at <a href="/v1/speed/leaderboard">/v1/speed/leaderboard</a>.</p>
    <p><a href="/">The arcade high scores</a> &middot;
      <a href="https://github.com/RTPDataSolutions/ipgoblin.com">Source on GitHub</a></p>
  </footer>
`,
  });
}
