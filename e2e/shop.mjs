// A fake multi-screen web shop, for trying long workflows in a real Chrome.
//
// Why this instead of trying a real site directly: a real site changes at any moment, and there is no way to make it
// break in exactly the way you want. Here every failure mode is a flag on the URL, so running again any number of
// times gives exactly that result.
//
// Main flow: / -> /search -> /item/:id -> /cart -> /checkout -> /done
// Extra screens for the newer op group: /signup (select, checkbox, file), /drag (drag and drop),
// /stock (paginated list, for while + extractAll), /api/customer (JSON, for the http op).
// Fake sign-in for ensureLogin: /login -> /2fa -> /account, plus /checkpoint and /logout.
// Fixed accounts (see ACCOUNTS): the right password moves on to the TOTP step; the "checkpoint" account is always sent
// to the verification page, like a real site that distrusts the sign-in context.
// Six screens, with forms, a list with duplicate names (to try `nth`), an element that appears late (to try waiting),
// and a long page (to try scrolling).
//
// Failure flags, set on the query of ANY page and carried over to the next page:
//   slow=N     the main button only appears after N ms   (tries timeouts and waitFor)
//   rename=1   the main button gets a new name             (tries a site that changes its wording)
//   gone=1     the main button disappears entirely         (tries an element that no longer exists)
//   shuffle=1  the result list is reversed                 (tries `nth` pointing at the wrong item)
//   twin=1     the main button becomes two buttons that both CONTAIN the old name (tries loose matching clicking the
//              wrong one)
//
// Run: node e2e/shop.mjs [port]   (default 7788)

import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { totp, parseTotp } from '../src/credential/totp.mjs';
import { jsString } from '../src/browser/apiguard.mjs';

const ITEMS = [
  { id: 1, name: 'Mechanical keyboard', price: 1290000, brand: 'Keychron' },
  { id: 2, name: 'Mechanical keyboard', price: 2490000, brand: 'HHKB' }, // same name on purpose: to try nth
  { id: 3, name: 'Wireless mouse', price: 890000, brand: 'Logitech' },
  { id: 4, name: '27-inch monitor', price: 6900000, brand: 'Dell' },
  { id: 5, name: 'Noise-cancelling headphones', price: 3200000, brand: 'Sony' },
];

const money = (n) => `${n.toLocaleString('en-US')} VND`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Keep the failure flags when moving to another page, or they drop off at step 2. */
const flags = (u) => {
  const p = new URLSearchParams();
  for (const k of ['slow', 'rename', 'gone', 'shuffle', 'twin']) if (u.searchParams.has(k)) p.set(k, u.searchParams.get(k));
  const s = p.toString();
  return s ? `?${s}` : '';
};
const link = (href, u) => href + (href.includes('?') ? '&' : '') + flags(u).replace('?', href.includes('?') ? '&' : '?');

const layout = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${esc(title)} · Demo shop</title>
<style>body{font:16px/1.6 system-ui;margin:0;padding:24px;max-width:760px}
nav{display:flex;gap:16px;margin-bottom:24px}a{color:#06c}
.item{border:1px solid #ccc;padding:12px;margin:8px 0;border-radius:8px}
label{display:block;margin:12px 0 4px}input,textarea{width:100%;padding:8px;font:inherit}
button{padding:10px 18px;font:inherit;cursor:pointer}</style></head><body>${body}</body></html>`;

/**
 * The main button of each screen, where every failure flag plugs in.
 * `slow` builds the button with JS after N ms, just like a button that only shows once an API answers.
 */
function mainButton(u, { name, onclick }) {
  if (u.searchParams.has('gone')) return '<p>(button removed by the gone=1 flag)</p>';
  // The old button disappears, replaced by two buttons whose names both CONTAIN the old name. This is the real shape
  // often seen when a site adds a feature: "Save" becomes "Save draft" + "Save and publish".
  if (u.searchParams.has('twin')) {
    return `<button onclick="location.href='/wrong-click'">Cancel ${esc(name.toLowerCase())}</button>
            <button id="main" onclick="${esc(onclick)}">Confirm ${esc(name.toLowerCase())}</button>`;
  }
  const label = u.searchParams.has('rename') ? `Renamed: ${name}` : name;
  const html = `<button id="main" onclick="${esc(onclick)}">${esc(label)}</button>`;
  const slow = Number(u.searchParams.get('slow') ?? 0);
  if (!slow) return html;
  return `<div id="wait">Loading…</div><script>setTimeout(()=>{document.getElementById('wait').outerHTML=${jsString(html)}},${slow})</script>`;
}

const cart = new Map(); // fake session: one cart for the whole server, enough for testing

function page(u) {
  const p = u.pathname;
  const q = flags(u);
  const nav = `<nav><a href="/${q}">Home</a><a href="/cart${q}">Cart</a></nav>`;

  if (p === '/') {
    return layout('Home', `${nav}
      <h1>Demo shop</h1>
      <form action="/search" method="get">
        <label for="q">Search products</label>
        <input id="q" name="q" placeholder="product name">
        ${[...new URLSearchParams(q)].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}
        <p><button type="submit">Search</button></p>
      </form>`);
  }

  if (p === '/search') {
    const term = (u.searchParams.get('q') ?? '').toLowerCase();
    let hit = ITEMS.filter((i) => `${i.name} ${i.brand}`.toLowerCase().includes(term));
    if (u.searchParams.has('shuffle')) hit = [...hit].reverse();
    return layout(`Results: ${term}`, `${nav}
      <h1>Results for "${esc(term)}"</h1>
      ${hit.length === 0 ? '<p>No products found.</p>' : ''}
      ${hit.map((i) => `<div class="item"><h2>${esc(i.name)}</h2>
        <p>${esc(i.brand)} — ${money(i.price)}</p>
        <p><a href="/item/${i.id}${q}">View details</a></p></div>`).join('')}`);
  }

  const m = p.match(/^\/item\/(\d+)$/);
  if (m) {
    const it = ITEMS.find((i) => i.id === Number(m[1]));
    if (!it) return null;
    // A long page on purpose: the button sits at the bottom and cannot be clicked without scrolling.
    const parts = Array.from({ length: 24 }, (_, k) => `<p>Description part ${k + 1}: ${esc(it.name)} by ${esc(it.brand)}, genuine product, 12-month warranty.</p>`).join('');
    return layout(`${it.name} (${it.brand})`, `${nav}
      <h1>${esc(it.name)}</h1><p id="price">Price: ${money(it.price)}</p><p>Brand: ${esc(it.brand)}</p>
      ${parts}
      ${mainButton(u, { name: 'Add to cart', onclick: `location.href='/cart?add=${it.id}${q.replace('?', '&')}'` })}`);
  }

  if (p === '/cart') {
    const add = u.searchParams.get('add');
    if (add) cart.set(add, (cart.get(add) ?? 0) + 1);
    const lines = [...cart].map(([id, qty]) => ({ ...ITEMS.find((i) => i.id === Number(id)), qty }));
    const total = lines.reduce((s, d) => s + d.price * d.qty, 0);
    return layout('Cart', `${nav}
      <h1>Cart</h1>
      ${lines.length === 0 ? '<p>Your cart is empty.</p>' : lines.map((d) => `<div class="item">${esc(d.name)} (${esc(d.brand)}) × ${d.qty} — ${money(d.price * d.qty)}</div>`).join('')}
      <p id="total">Total: ${money(total)}</p>
      ${lines.length ? mainButton(u, { name: 'Checkout', onclick: `location.href='/checkout${q}'` }) : ''}`);
  }

  if (p === '/checkout') {
    return layout('Checkout', `${nav}
      <h1>Checkout</h1>
      <form action="/done" method="get">
        <label for="name">Full name</label><input id="name" name="name" required>
        <label for="address">Address</label><input id="address" name="address" required>
        <label for="note">Note</label><textarea id="note" name="note" rows="3"></textarea>
        ${[...new URLSearchParams(q)].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}
        <p>${mainButton(u, { name: 'Place order', onclick: 'this.form.submit()' })}</p>
      </form>`);
  }

  // A page that counts mouse events, to measure whether the humanize layer really sends anything.
  if (p === '/mouse-count') {
    const js = [
      "let mv=0,dn=0,up=0;",
      "const v=()=>document.getElementById('count').textContent='move='+mv+' down='+dn+' up='+up;",
      "addEventListener('mousemove',()=>{mv++;v()});",
      "addEventListener('mousedown',()=>{dn++;v()});",
      "addEventListener('mouseup',()=>{up++;v()});",
    ].join('');
    return layout('Mouse counter', '<h1>Mouse counter</h1><p id="count">move=0 down=0 up=0</p><script>' + js + '</script>');
  }

  // Pages for the coordinate mouse, shortcuts, popups, conditional waits, downloads and XHR (e2e/e2e-tools.mjs).
  // The canvas sits at a FIXED viewport position (left 40, top 200), so a workflow can click it by x/y.
  if (p === '/canvas') {
    const js = [
      "const c=document.getElementById('c'),res=document.getElementById('result'),dr=document.getElementById('drag');",
      "const xy=e=>Math.round(e.offsetX)+','+Math.round(e.offsetY);",
      "c.addEventListener('click',e=>{res.textContent='click '+e.button+' at '+xy(e)});",
      "c.addEventListener('contextmenu',e=>{e.preventDefault();res.textContent='right click at '+xy(e)});",
      "c.addEventListener('dblclick',()=>{res.textContent='double click'});",
      "let held=null;",
      "c.addEventListener('mousedown',e=>{held={x:e.offsetX,n:0}});",
      "c.addEventListener('mousemove',e=>{if(held&&e.buttons===1)held.n++});",
      "addEventListener('mouseup',e=>{if(held&&Math.abs(e.offsetX-held.x)>20)dr.textContent='drag from '+Math.round(held.x)+' to '+Math.round(e.offsetX)+' in '+held.n+' moves';held=null});",
    ].join('');
    return layout('Drawing area', '<h1>Drawing area</h1><p id="result">no click yet</p><p id="drag">no drag yet</p>' +
      '<canvas id="c" width="400" height="200" style="position:fixed;left:40px;top:200px;outline:1px solid #000"></canvas><script>' + js + '</script>');
  }
  if (p === '/keys') {
    const js = "document.getElementById('t').addEventListener('keydown',e=>{document.getElementById('result').textContent='keydown '+" +
      "[e.ctrlKey&&'Control',e.altKey&&'Alt',e.shiftKey&&'Shift',e.metaKey&&'Meta'].filter(Boolean).join('+')+' '+e.key});";
    return layout('Shortcuts', '<h1>Shortcuts</h1><label for="t">Notes</label><textarea id="t">abc def</textarea><p id="result">none yet</p><script>' + js + '</script>');
  }
  if (p === '/popup') {
    return layout('Popup', `<h1>Popup</h1>
      <button onclick="window.open('/popup-page','_blank')">Open payment</button>
      <button onclick="setTimeout(()=>window.open('/popup-page?late=1','_blank'),1500)">Open later</button>`);
  }
  if (p === '/popup-page') return layout('Payment', '<h1>Payment window</h1>');
  if (p === '/redirect') {
    return layout('Redirect', `<h1>Redirect</h1><p id="s">ready</p>
      <button onclick="document.getElementById('s').textContent='Saving';setTimeout(()=>{document.getElementById('s').textContent='';location.href='/redirect-done'},1500)">Save</button>`);
  }
  if (p === '/redirect-done') return layout('Saved', '<h1>Saved</h1>');
  if (p === '/download') return layout('Download', '<h1>Download</h1><p><a href="/file/report.csv">Download report</a></p>');
  if (p === '/xhr') {
    return layout('XHR', `<h1>XHR</h1><label for="q">Keyword</label><input id="q" value="keyboard">
      <button onclick="fetch('/api/search?q='+encodeURIComponent(document.getElementById('q').value)).then(r=>r.json()).then(j=>{document.getElementById('result').textContent=j.data.items.length+' results'})">Search</button>
      <p id="result">not searched yet</p>`);
  }
  if (p === '/api/search') {
    return { json: { data: { q: u.searchParams.get('q'), items: [{ name: 'Mechanical keyboard', price: 1200000 }, { name: 'Office keyboard', price: 350000 }] } } };
  }

  // JS dialogs: alert/confirm block the renderer completely. To check whether automation hangs.
  if (p === '/dialog') {
    const kind = u.searchParams.get('kind') ?? 'alert';
    return layout('Dialog', `<h1>Dialog</h1>
      <button id="x" onclick="${kind}('hello')">Open ${esc(kind)}</button>`);
  }

  // The "wrong click" page: to know for sure the workflow clicked the dangerous button and not the right one.
  if (p === '/wrong-click') return layout('WRONG CLICK', '<h1>WRONG CLICK</h1><p>The workflow clicked the dangerous button.</p>');

  // --- screens for the newer op group ------------------------------------------

  // A form with every kind of field: select, checkbox, radio, file. Each kind needs a different CDP command, so it
  // cannot be merged with the checkout form above.
  if (p === '/signup') {
    return layout('Sign up', `<h1>Sign up</h1>
      <form method="get" action="/signup-done">
        <label for="city">City</label>
        <select id="city" name="city"><option value="">— choose —</option>
          <option value="hn">Hanoi</option><option value="dn">Da Nang</option><option value="hcm">Ho Chi Minh City</option></select>
        <label for="plan">Plan</label>
        <select id="plan" name="plan"><option value="free">Free</option><option value="pro">Professional</option></select>
        <p><input type="checkbox" id="terms" name="terms" value="1"> <label for="terms" style="display:inline">Accept the terms</label></p>
        <p><input type="checkbox" id="mail" name="mail" value="1" checked> <label for="mail" style="display:inline">Receive marketing email</label></p>
        <label for="avatar">Avatar</label>
        <input type="file" id="avatar" name="avatar">
        <p><button type="submit">Sign up</button></p>
      </form>`);
  }
  if (p === '/signup-done') {
    const v = (k) => esc(u.searchParams.get(k) ?? '');
    return layout('Signed up', `<h1>Signed up</h1>
      <p id="result">city=${v('city')} plan=${v('plan')} terms=${v('terms') || '0'} mail=${v('mail') || '0'}</p>`);
  }

  // Drag and drop: two lists, and the text on the page changes when a card is dropped in the right place. There is
  // no HTML5 drag API here, only mouse events, because those are what CDP dispatchMouseEvent can do.
  if (p === '/drag') {
    const js = [
      "let held=null;",
      "for (const el of document.querySelectorAll('.card')) {",
      "  el.addEventListener('mousedown', (e)=>{ held=el; });",
      "}",
      "document.addEventListener('mouseup', (e)=>{",
      "  const o = document.elementFromPoint(e.clientX, e.clientY);",
      "  const box = o && o.closest('.box');",
      "  if (held && box) { box.appendChild(held); document.getElementById('result').textContent = 'Dropped ' + held.textContent + ' into ' + box.dataset.name; }",
      "  held=null;",
      "});",
    ].join('\n');
    return layout('Drag and drop', `<h1>Drag and drop</h1>
      <style>.box{border:2px dashed #888;min-height:90px;padding:8px;margin:8px 0}.card{background:#eee;padding:12px;margin:4px;cursor:grab}</style>
      <div class="box" data-name="To do"><h2>To do</h2>
        <div class="card" role="button" tabindex="0">Write report</div><div class="card" role="button" tabindex="0">Send email</div></div>
      <div class="box" data-name="Done"><h2>Done</h2></div>
      <p id="result">Nothing dropped yet.</p>
      <script>${js}</script>`);
  }

  // A paginated list: to try `while` + `extractAll`. Two rows per page, and the last page has NO "Next page" button;
  // that is exactly the loop's stop condition.
  if (p === '/stock') {
    const pageNo = Math.max(1, Number(u.searchParams.get('t') ?? 1));
    const last = pageNo * 2 >= ITEMS.length;
    const rows = ITEMS.slice((pageNo - 1) * 2, pageNo * 2)
      .map((it) => `<div class="item"><a href="${link(`/item/${it.id}`, u)}">${esc(it.name)} (${esc(it.brand)})</a></div>`)
      .join('');
    return layout(`Inventory page ${pageNo}`, `<h1>Inventory</h1><p id="page">Page ${pageNo}</p>${rows}
      ${last ? '<p>No more items.</p>' : `<button onclick="location.href='${link(`/stock?t=${pageNo + 1}`, u)}'">Next page</button>`}`);
  }

  // A small JSON API, to try the `http` op fetching values and then typing them into a form. Same origin as the
  // pages, so no CORS, and it runs offline.
  if (p === '/api/customer') {
    // The name stays accented: it crosses a UTF-8 JSON body, and the workflow then types it through the insertText path.
    const name = 'Nguyễn Văn Khách'; // lang-exempt: accented test input (UTF-8 JSON, insertText typing)
    return { json: { ok: true, data: { name, address: '12 Le Loi Street, District 1', points: 1200 } } };
  }

  if (p === '/done') {
    const name = u.searchParams.get('name') ?? '';
    const code = `ORD-${String([...name].reduce((s, c) => s + c.charCodeAt(0), 0) % 9000 + 1000)}`;
    cart.clear();
    return layout('Order placed', `<h1>Order placed</h1>
      <p>Thank you, ${esc(name)}.</p>
      <p id="code">Order number: ${code}</p>
      <p>Deliver to: ${esc(u.searchParams.get('address') ?? '')}</p>
      <p>Note: ${esc(u.searchParams.get('note') ?? '(none)')}</p>`);
  }
  return null;
}

// --- Fake sign-in ----------------------------------------------------------------------------------
// Fake values, only for the fixture; e2e-login.mjs creates a credential with exactly these values.
const ACCOUNTS = {
  'an@shop.test': { password: 'pw-shop-1234', totp: 'JBSWY3DPEHPK3PXPJBSWY3DP' },
  'checkpoint@shop.test': { password: 'pw-shop-1234', totp: 'JBSWY3DPEHPK3PXPJBSWY3DP', checkpoint: true },
};
const sessions = new Map(); // sid -> email
const pendingCodes = new Map(); // temporary token after the password step -> email
const usedCodes = new Set(); // a TOTP is accepted only once, like a real site

const cookieOf = (req, name) => (req.headers.cookie ?? '').split(/;\s*/).map((x) => x.split('=')).find(([k]) => k === name)?.[1] ?? null;
const readForm = (req) =>
  new Promise((res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => res(Object.fromEntries(new URLSearchParams(b))));
  });

async function signIn(req, res, u) {
  const html = (status, title, body, headers = {}) =>
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(layout(title, body));
  const goTo = (to, headers = {}) => res.writeHead(303, { location: to, ...headers }).end();
  const p = u.pathname;
  if (p === '/login' && req.method === 'GET') {
    return html(200, 'Sign in', `<h1>Sign in</h1><form method="post" action="/login">
      <label for="e">Email</label><input id="e" name="email" autocomplete="username">
      <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
      <p><button type="submit">Sign in</button></p></form>`);
  }
  if (p === '/login') {
    const f = await readForm(req);
    const acct = ACCOUNTS[f.email];
    if (!acct || acct.password !== f.password) return html(200, 'Sign in', '<h1>Wrong password</h1><p><a href="/login">Try again</a></p>');
    if (acct.checkpoint) return goTo('/checkpoint');
    const tmp = randomBytes(8).toString('hex');
    pendingCodes.set(tmp, f.email);
    return goTo('/2fa', { 'set-cookie': `pending=${tmp}; Path=/; HttpOnly` });
  }
  if (p === '/2fa' && req.method === 'GET') {
    return html(200, 'Two-factor authentication', `<h1>Two-factor authentication</h1><form method="post" action="/2fa">
      <label for="c">Verification code</label><input id="c" name="code" inputmode="numeric" autocomplete="one-time-code">
      <p><button type="submit">Confirm</button></p></form>`);
  }
  if (p === '/2fa') {
    const email = pendingCodes.get(cookieOf(req, 'pending'));
    const f = await readForm(req);
    const conf = email && parseTotp(ACCOUNTS[email].totp);
    const now = Date.now();
    const valid = conf && [now, now - 30_000].map((t) => totp(conf, t).code).includes(f.code) && !usedCodes.has(`${email}:${f.code}`);
    if (!valid) return html(200, 'Two-factor authentication', '<h1>Wrong verification code</h1>');
    usedCodes.add(`${email}:${f.code}`);
    pendingCodes.delete(cookieOf(req, 'pending'));
    const sid = randomBytes(12).toString('hex');
    sessions.set(sid, email);
    return goTo('/account', { 'set-cookie': [`sid=${sid}; Path=/; HttpOnly; Max-Age=86400`, 'pending=; Path=/; Max-Age=0'] });
  }
  if (p === '/checkpoint') return html(200, 'Verification', '<h1>Verify your identity</h1><p>We need to confirm it is you.</p>');
  if (p === '/account') {
    const email = sessions.get(cookieOf(req, 'sid'));
    if (!email) return goTo('/login');
    return html(200, `Account ${email}`, `<h1>Hello ${esc(email)}</h1><p><a href="/logout">Sign out</a></p>`);
  }
  if (p === '/logout') {
    sessions.delete(cookieOf(req, 'sid'));
    return goTo('/login', { 'set-cookie': 'sid=; Path=/; Max-Age=0' });
  }
  return false;
}

const port = Number(process.argv[2] ?? 7788);
createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/reset') { cart.clear(); sessions.clear(); res.writeHead(200).end('ok'); return; }
  if (['/login', '/2fa', '/checkpoint', '/account', '/logout'].includes(u.pathname)) {
    await signIn(req, res, u);
    return;
  }
  // A file served as an attachment: the browser downloads it instead of showing it.
  if (u.pathname === '/file/report.csv') {
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="report.csv"' })
      .end('name,price\r\nMechanical keyboard,1200000\r\n');
    return;
  }
  const html = page(u);
  if (html === null) { res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }).end(layout('404', '<h1>No such page</h1>')); return; }
  // A few routes return JSON (for the `http` op) instead of HTML.
  if (typeof html === 'object') { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(html.json)); return; }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
}).listen(port, '127.0.0.1', () => console.log(`demo shop: http://127.0.0.1:${port}/`));
