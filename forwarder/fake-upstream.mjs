// A fake upstream proxy for trying the forwarder without a real proxy: SOCKS5 with user/password and HTTP CONNECT with Basic auth.
// Run on its own: node forwarder/fake-upstream.mjs [user] [pass]  -> prints the URLs to put into profiles.json.
import { createServer, connect } from 'node:net';

const listen = (srv) =>
  new Promise((res) => srv.listen(0, '127.0.0.1', () => res(srv.address().port)));

// `route(host, port)` lets a test point a fake domain name at a local server.
// `seen` records the destination the client asked for, to check whether the domain name was passed along unchanged.
export async function startSocks5({ user, pass, route = (host, port) => ({ host, port }) } = {}) {
  const seen = [];
  const srv = createServer((c) => {
    let buf = Buffer.alloc(0);
    let step = 'greet';
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (step === 'greet') {
          if (buf.length < 2 || buf.length < 2 + buf[1]) return;
          const methods = buf.subarray(2, 2 + buf[1]);
          buf = buf.subarray(2 + buf[1]);
          const want = user ? 2 : 0;
          if (!methods.includes(want)) return c.end(Buffer.from([5, 0xff]));
          c.write(Buffer.from([5, want]));
          step = user ? 'auth' : 'request';
        } else if (step === 'auth') {
          if (buf.length < 2 || buf.length < 3 + buf[1]) return;
          const ulen = buf[1];
          const plen = buf[2 + ulen];
          if (buf.length < 3 + ulen + plen) return;
          const u = buf.subarray(2, 2 + ulen).toString();
          const p = buf.subarray(3 + ulen, 3 + ulen + plen).toString();
          buf = buf.subarray(3 + ulen + plen);
          if (u !== user || p !== pass) return c.end(Buffer.from([1, 1]));
          c.write(Buffer.from([1, 0]));
          step = 'request';
        } else if (step === 'request') {
          if (buf.length < 5) return;
          const atyp = buf[3];
          const alen = atyp === 1 ? 4 : atyp === 4 ? 16 : 1 + buf[4];
          if (buf.length < 4 + alen + 2) return;
          const addr = buf.subarray(4, 4 + alen);
          const host =
            atyp === 3
              ? addr.subarray(1).toString()
              : atyp === 1
                ? [...addr].join('.')
                : addr.toString('hex').match(/.{4}/g).join(':');
          const port = buf.readUInt16BE(4 + alen);
          const rest = buf.subarray(4 + alen + 2);
          seen.push({ atyp, host, port });
          c.off('data', onData);
          const to = route(host, port);
          const up = connect(to.port, to.host, () => {
            c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
            if (rest.length) up.write(rest);
            c.pipe(up).pipe(c);
          });
          up.on('error', () => c.end(Buffer.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0])));
          c.on('error', () => up.destroy());
          return;
        }
      }
    };
    c.on('data', onData);
    c.on('error', () => {});
  });
  const port = await listen(srv);
  return { port, seen, close: () => srv.close() };
}

// `refuse`: a status line (with headers if you like) to return instead of connecting to the destination,
// used to reproduce the scene where a real upstream returns 503 without saying why.
export async function startHttpProxy({ user, pass, refuse = null, route = (host, port) => ({ host, port }) } = {}) {
  const seen = [];
  const srv = createServer((c) => {
    let buf = Buffer.alloc(0);
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      c.off('data', onData);
      const [first, ...headers] = buf.subarray(0, end).toString().split('\r\n');
      const rest = buf.subarray(end + 4);
      const [method, hostport] = first.split(' ');
      const auth = headers.find((h) => /^proxy-authorization:/i.test(h))?.split(' ').pop();
      if (user && auth !== Buffer.from(`${user}:${pass}`).toString('base64')) {
        return c.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
      }
      if (method !== 'CONNECT') return c.end('HTTP/1.1 405 Method Not Allowed\r\n\r\n');
      const i = hostport.lastIndexOf(':');
      const host = hostport.slice(0, i);
      const port = Number(hostport.slice(i + 1));
      seen.push({ host, port });
      if (refuse) return c.end(`HTTP/1.1 ${refuse}\r\n\r\n`);
      const to = route(host, port);
      const up = connect(to.port, to.host, () => {
        c.write('HTTP/1.1 200 Connection established\r\n\r\n');
        if (rest.length) up.write(rest);
        c.pipe(up).pipe(c);
      });
      up.on('error', () => c.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
      c.on('error', () => up.destroy());
    };
    c.on('data', onData);
    c.on('error', () => {});
  });
  const port = await listen(srv);
  return { port, seen, close: () => srv.close() };
}

if (import.meta.main) {
  const [user = 'demo', pass = 'demo-pass'] = process.argv.slice(2);
  const s = await startSocks5({ user, pass });
  const h = await startHttpProxy({ user, pass });
  console.log(`socks5://${user}:${pass}@127.0.0.1:${s.port}`);
  console.log(`http://${user}:${pass}@127.0.0.1:${h.port}`);
  console.log('The fake proxy connects straight out to this machine\'s network; Ctrl+C to stop.');
}
