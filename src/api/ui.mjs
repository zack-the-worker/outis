// Serving the UI page and its static files from ui/, with a strict CSP; only when the API runs with `ui` on.
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import * as launcher from '../profile/launcher.mjs';
import { VERSION } from '../shared/version.mjs';

// ---------------------------------------------------------------------------
// Serve the UI page (only when `ui` is enabled)
// ---------------------------------------------------------------------------
export const UI_DIR = resolve(launcher.ROOT, 'ui');
export const UI_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

// Pages allowed to load: itself, Google fonts, Lucide icons. Nothing else.
export const UI_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' https://unpkg.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function serveUi(pathname, token) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  // resolve() has already collapsed "..", so we only need to be sure the result is still inside ui/.
  const file = resolve(UI_DIR, '.' + rel);
  if (file !== UI_DIR && !file.startsWith(UI_DIR + sep)) return null;
  const type = UI_MIME[extname(file).toLowerCase()];
  if (!type) return null;
  // Open once and check what was opened, rather than stat-then-read: the file could be swapped between the two.
  let body;
  try {
    const fd = openSync(file, 'r');
    try {
      if (!fstatSync(fd).isFile()) return null;
      body = readFileSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    return null; // missing, or a folder on Windows (which cannot be opened)
  }

  const headers = {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  };
  if (!type.startsWith('text/html')) return [200, body, headers];

  // The token goes into HTML only. replaceAll rather than replace: a stray marker
  // at the top of the file (in a comment, say) would swallow the one and only replacement.
  // Use a replacer function so "$&" in the token is not read as a capture group.
  // The version is MAJOR.MINOR.PATCH from package.json (test/version.test.mjs), so it is safe inside the inline script.
  const html = body.toString('utf8').replaceAll('%API_TOKEN%', () => token).replaceAll('%APP_VERSION%', () => VERSION);
  return [200, Buffer.from(html), { ...headers, 'content-security-policy': UI_CSP }];
}

// `lib` holds the launcher's functions; tests swap in a fake so no browser has to open.
// `signal`, `store` and `openBrowser` can be injected so tests run without
// spawning real processes, without writing to the real directory, and without a browser.
// `tickMs` and `beatMs` are the two beats of the event stream; tests shorten them so
// they do not have to wait several seconds to see one beat.
