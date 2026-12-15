// Tests the forwarder entirely on localhost. Run: node --test forwarder/test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { startSocks5, startHttpProxy } from './fake-upstream.mjs';
import { exeName } from '../src/shared/platform.mjs';

const BIN = join(import.meta.dirname, 'target', 'release', exeName('forwarder', process.platform));
const FAKE_HOST = 'dest.example.test';

let fwd, lines, target, socks, http;
let hits = 0;
const ask = async (cmd) => {
  fwd.stdin.write(cmd + '\n');
  return (await lines.next()).value;
};

// Minimal SOCKS5 client; returns every byte received until the server closes.
const socksRaw = (port, bytes) =>
  new Promise((res, rej) => {
    const s = connect(port, '127.0.0.1', () => s.write(Buffer.from(bytes)));
    const chunks = [];
    s.on('data', (d) => chunks.push(d));
    s.on('close', () => res(Buffer.concat(chunks)));
    s.on('error', rej);
    setTimeout(() => s.destroy(), 3000);
  });
const connectReq = (host, port, cmd = 1) => [
  5, 1, 0, 5, cmd, 0, 3, host.length, ...Buffer.from(host), port >> 8, port & 255,
];
const httpGet = (host) => [...Buffer.from(`GET / HTTP/1.0\r\nHost: ${host}\r\n\r\n`)];

before(async () => {
  target = createServer((c) => {
    hits++;
    c.once('data', () => c.end('HTTP/1.0 200 OK\r\n\r\nhello-there'));
    c.on('error', () => {});
  });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  const route = () => ({ host: '127.0.0.1', port: target.address().port });
  socks = await startSocks5({ user: 'u1', pass: 'p@ss:1', route });
  http = await startHttpProxy({ user: 'u2', pass: 'p2', route });
  fwd = spawn(BIN, [], { stdio: ['pipe', 'pipe', 'ignore'] });
  lines = createInterface({ input: fwd.stdout })[Symbol.asyncIterator]();
});

after(() => {
  fwd.stdin.end();
  target.close();
  socks.close();
  http.close();
});

test('upstream SOCKS5 with auth: gets through, and the domain name is passed along unchanged', async () => {
  const [st, id, port] = (await ask(`add a socks5://u1:p%40ss%3A1@127.0.0.1:${socks.port}`)).split(' ');
  assert.deepEqual([st, id], ['ok', 'a']);
  const out = await socksRaw(+port, [...connectReq(FAKE_HOST, 80), ...httpGet(FAKE_HOST)]);
  assert.deepEqual([...out.subarray(0, 4)], [5, 0, 5, 0]);
  assert.match(out.toString(), /hello-there$/);
  assert.deepEqual(socks.seen.at(-1), { atyp: 3, host: FAKE_HOST, port: 80 });
});

test('upstream HTTP CONNECT with Basic auth', async () => {
  const [, , port] = (await ask(`add b http://u2:p2@127.0.0.1:${http.port}`)).split(' ');
  const out = await socksRaw(+port, [...connectReq(FAKE_HOST, 443), ...httpGet(FAKE_HOST)]);
  assert.match(out.toString(), /hello-there$/);
  assert.deepEqual(http.seen.at(-1), { host: FAKE_HOST, port: 443 });
});

test('wrong password: returns a SOCKS error, does not connect directly', async () => {
  const [, , port] = (await ask(`add c socks5://u1:wrong@127.0.0.1:${socks.port}`)).split(' ');
  const before = hits;
  const out = await socksRaw(+port, connectReq(FAKE_HOST, 80));
  assert.deepEqual([...out.subarray(0, 4)], [5, 0, 5, 5]);
  assert.equal(hits, before);
});

test('upstream is dead: returns a SOCKS error', async () => {
  const dead = createServer();
  await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const deadPort = dead.address().port;
  await new Promise((r) => dead.close(r));
  const [, , port] = (await ask(`add d socks5://127.0.0.1:${deadPort}`)).split(' ');
  const out = await socksRaw(+port, connectReq(FAKE_HOST, 80));
  assert.deepEqual([...out.subarray(0, 4)], [5, 0, 5, 5]);
});

test('UDP ASSOCIATE is refused', async () => {
  const [, , port] = (await ask(`add a socks5://u1:p%40ss%3A1@127.0.0.1:${socks.port}`)).split(' ');
  const out = await socksRaw(+port, connectReq(FAKE_HOST, 80, 3));
  assert.deepEqual([...out.subarray(0, 4)], [5, 0, 5, 7]);
});

test('add again with the same id: keeps the port, changes the upstream', async () => {
  const p1 = (await ask(`add e socks5://u1:wrong@127.0.0.1:${socks.port}`)).split(' ')[2];
  const p2 = (await ask(`add e http://u2:p2@127.0.0.1:${http.port}`)).split(' ')[2];
  assert.equal(p1, p2);
  const out = await socksRaw(+p2, [...connectReq(FAKE_HOST, 80), ...httpGet(FAKE_HOST)]);
  assert.match(out.toString(), /hello-there$/);
});

test('del closes the port; a bad URL reports err', async () => {
  const [, , port] = (await ask(`add f socks5://127.0.0.1:1`)).split(' ');
  assert.equal(await ask('del f'), 'ok f');
  await assert.rejects(socksRaw(+port, [5, 1, 0]), /ECONNREFUSED/);
  assert.match(await ask('add g ftp://x:1'), /^err g /);
  assert.match(await ask('add g socks5://no-port'), /^err g /);
});

// Why these tests exist: the next time an upstream returns 503, the UI has to be able to say so,
// instead of leaving the user to guess as happened on 2026-12-04.
const stat = async (id) => JSON.parse((await ask(`stat ${id}`)).split(' ').slice(2).join(' '));

test('stat counts the connections that opened', async () => {
  const [, , port] = (await ask(`add s1 http://u2:p2@127.0.0.1:${http.port}`)).split(' ');
  assert.deepEqual(await stat('s1'), {
    opened: 0, failed: 0, recent: 0, recentOk: 0, hosts: [], last: null, lastAt: 0, live: 0, cap: 256,
  });
  await socksRaw(+port, [...connectReq(FAKE_HOST, 443), ...httpGet(FAKE_HOST)]);
  const st = await stat('s1');
  assert.deepEqual([st.opened, st.recentOk, st.failed, st.recent, st.last], [1, 1, 0, 0, null]);
});

test("stat keeps the upstream's refusal text verbatim, along with the destination name", async () => {
  const bad = await startHttpProxy({ refuse: '503 Service Unavailable\r\nX-Proxy-Error: no exit available' });
  try {
    const [, , port] = (await ask(`add s2 http://127.0.0.1:${bad.port}`)).split(' ');
    const out = await socksRaw(+port, connectReq(FAKE_HOST, 443));
    assert.deepEqual([...out.subarray(0, 4)], [5, 0, 5, 5], 'the client must still receive a SOCKS error');
    const st = await stat('s2');
    assert.deepEqual([st.opened, st.recentOk, st.failed, st.recent], [0, 0, 1, 1]);
    // Knowing which destination failed is what lets us say "only the ad domains are failing" or "everything is failing".
    assert.deepEqual(st.hosts, [`${FAKE_HOST}:443`]);
    assert.equal(
      st.last,
      `${FAKE_HOST}:443 -> upstream refused: HTTP/1.1 503 Service Unavailable | X-Proxy-Error: no exit available`,
    );
    assert.ok(st.lastAt > Date.now() - 60000, 'lastAt must be a real timestamp');
  } finally {
    bad.close();
  }
});

test('stat for a missing id: reports err, does not throw', async () => {
  assert.match(await ask('stat no-such-id'), /^err no-such-id /);
});

test('hitting the OUTIS_MAX_CONNS cap refuses the excess instead of spawning more threads', async () => {
  // A dedicated forwarder with a cap of 2, so it does not touch the shared instance used by the other tests.
  const capped = spawn(BIN, [], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, OUTIS_MAX_CONNS: '2' } });
  const cappedLines = createInterface({ input: capped.stdout })[Symbol.asyncIterator]();
  const askCapped = async (cmd) => {
    capped.stdin.write(cmd + '\n');
    return (await cappedLines.next()).value;
  };
  // Hung upstream: accepts the connection and never answers, so the connection just sits there occupying a slot.
  // Windows resets these sockets when the forwarder closes its end; unhandled, that reset crashes the test file.
  const hung = createServer((s) => s.on('error', () => {}));
  await new Promise((r) => hung.listen(0, '127.0.0.1', r));
  const held = [];
  try {
    const [, , port] = (await askCapped(`add t http://127.0.0.1:${hung.address().port}`)).split(' ');
    // The first two connections take every slot; they never finish because the upstream does not answer.
    for (let i = 0; i < 2; i++) {
      const s = connect(+port, '127.0.0.1', () => s.write(Buffer.from(connectReq(FAKE_HOST, 443))));
      s.on('error', () => {});
      held.push(s);
    }
    await new Promise((r) => setTimeout(r, 300));
    const full = JSON.parse((await askCapped('stat t')).split(' ').slice(2).join(' '));
    assert.deepEqual([full.live, full.cap], [2, 2], 'both slots are taken');

    // The third connection must be closed right away, without waiting for the upstream timeout.
    const extra = await new Promise((res) => {
      const s = connect(+port, '127.0.0.1', () => s.write(Buffer.from(connectReq(FAKE_HOST, 443))));
      const chunks = [];
      s.on('data', (d) => chunks.push(d));
      s.on('close', () => res(Buffer.concat(chunks)));
      s.on('error', () => res(Buffer.alloc(0)));
      setTimeout(() => s.destroy(), 2000);
    });
    assert.equal(extra.length, 0, 'closed right away, no SOCKS reply');

    const afterRefusal = JSON.parse((await askCapped('stat t')).split(' ').slice(2).join(' '));
    assert.equal(afterRefusal.live, 2, 'a refused attempt must not count toward the slots in use');
    assert.match(afterRefusal.last, /hit the cap of 2 simultaneous connections/);
  } finally {
    for (const s of held) s.destroy();
    capped.stdin.end();
    hung.close();
  }
});
