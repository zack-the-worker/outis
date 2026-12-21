// The Local API guard: a profile tab must never read or drive the Outis Local API page, because that page (served with
// --ui) embeds the API token. A prompt-injected agent that got the token could call any route, POST /engines included.
// No Chrome is opened: the CDP connection is a fake that answers like Chrome would.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { Browser, ToolError } from './browser.mjs';
import { isApiUrl, inPageGuard } from './apiguard.mjs';

const API = 'http://127.0.0.1:7777';

test('isApiUrl: every loopback spelling of the API port is the API', () => {
  for (const url of [
    'http://127.0.0.1:7777/',
    'http://127.0.0.1:7777/index.html?x=1#y',
    'https://127.0.0.1:7777/',
    'http://localhost:7777/',
    'http://LOCALHOST:7777/',
    'http://localhost.:7777/',
    'http://app.localhost:7777/',
    'http://127.0.0.2:7777/',
    'http://2130706433:7777/', // 127.0.0.1 as one decimal number; the URL parser normalizes it
    'http://0x7f.1:7777/',
    'http://[::1]:7777/',
    'http://[::ffff:127.0.0.1]:7777/',
    'http://0.0.0.0:7777/',
    'http://user:pw@127.0.0.1:7777/',
  ]) {
    assert.equal(isApiUrl(url, API), true, `${url} reaches the Local API and must be refused`);
  }
});

test('isApiUrl: other localhost ports and other sites stay usable', () => {
  for (const url of [
    'http://127.0.0.1:3000/',
    'http://localhost:5173/',
    'http://127.0.0.1/', // port 80, not the API
    'https://example.com:7777/', // the API port on a remote host is someone else's server
    'https://example.com/',
    'about:blank',
    'chrome://newtab/',
    '',
    'not a url',
  ]) {
    assert.equal(isApiUrl(url, API), false, `${url} is not the Local API; refusing it would break ordinary dev work`);
  }
});

test('isApiUrl: the exact API origin is refused even when the API is not on loopback', () => {
  assert.equal(isApiUrl('http://10.0.0.5:9000/', 'http://10.0.0.5:9000'), true);
  assert.equal(isApiUrl('http://10.0.0.6:9000/', 'http://10.0.0.5:9000'), false);
});

test('isApiUrl: a default port is compared as its number', () => {
  assert.equal(isApiUrl('http://localhost/', 'http://127.0.0.1:80'), true, 'an API on port 80 is reached by a URL without a port');
});

test('isApiUrl: no API URL known means nothing is refused', () => {
  assert.equal(isApiUrl('http://127.0.0.1:7777/', null), false);
  assert.equal(isApiUrl('http://127.0.0.1:7777/', 'garbage'), false);
});

// A Browser on a fake CDP connection whose only tab shows `url`. Unlike the fake in browser.test.mjs, page() is the real
// one, because page() is where the guard sits.
function browserOn(url, { apiUrl = API, replies = {} } = {}) {
  const b = new Browser();
  b.apiUrl = apiUrl;
  b.tabUrl = url;
  b.sent = [];
  b.clock = async () => {};
  b.settle = async () => true;
  b.sessions = new Map();
  b.current = null;
  b.frameByNo = new Map();
  b.frameNo = new Map();
  b.oopifs = new Map();
  b.netLog = [];
  b.netByKey = new Map();
  b.netMethods = new Map();
  b.cdp = {
    send: async (method, params = {}, sessionId) => {
      b.sent.push({ method, params, sessionId });
      if (method in replies) return replies[method](params, sessionId);
      if (method === 'Target.getTargets') return { targetInfos: [{ targetId: 'T1', type: 'page', url: b.tabUrl, title: 't' }] };
      if (method === 'Target.attachToTarget') return { sessionId: 'S1' };
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F0', url: b.tabUrl } } };
      if (method === 'Accessibility.getFullAXTree') return { nodes: [] };
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 } };
      if (method === 'Page.captureScreenshot') return { data: 'AAAA' };
      if (method === 'Page.getNavigationHistory') return { currentIndex: 1, entries: [{ id: 1 }, { id: 2 }] };
      if (method === 'DOM.resolveNode') return { object: { objectId: 'O1' } };
      if (method === 'DOM.getContentQuads') return { quads: [[10, 10, 50, 10, 50, 30, 10, 30]] };
      if (method === 'Runtime.evaluate') return { result: { value: 'ok' } };
      if (method === 'Runtime.callFunctionOn') return { result: { value: 'ok' } };
      return {};
    },
    once: async () => true,
  };
  return b;
}

const refused = (e) => e instanceof ToolError && /Local API/.test(e.message);
// Anything that reads the page or acts in it. Target.* (listing and attaching) is fine, the page sees none of it.
const touchedPage = (b) => b.sent.filter((s) => !s.method.startsWith('Target.'));

test('page tools: a tab on the API origin is refused before anything reads or drives it', async () => {
  const calls = {
    snapshot: (b) => b.snapshot(),
    readPage: (b) => b.readPage(),
    screenshot: (b) => b.screenshot(),
    pageText: (b) => b.pageText(),
    axNodes: (b) => b.axNodes(),
    pageInfo: (b) => b.pageInfo(),
    evaluate: (b) => b.evaluate('window.__API__'),
    click: (b) => b.click(5),
    clickAt: (b) => b.clickAt(20, 20),
    mouseDown: (b) => b.mouseDown({ x: 20, y: 20 }),
    hover: (b) => b.hover(5),
    type: (b) => b.type(5, 'x'),
    key: (b) => b.key('Enter'),
    scroll: (b) => b.scroll({ dy: 300 }),
    focus: (b) => b.focus(5),
    selectOption: (b) => b.selectOption(5, { value: 'a' }),
    reload: (b) => b.reload(),
  };
  for (const [name, call] of Object.entries(calls)) {
    const b = browserOn('http://127.0.0.1:7777/');
    await assert.rejects(() => call(b), refused, `${name} must refuse the API tab: the page holds the API token`);
    assert.deepEqual(touchedPage(b), [], `${name} must not send anything to the API page before refusing`);
    assert.ok(!b.sent.some((s) => s.method === 'Target.attachToTarget'), `${name} must not even attach to the API tab`);
  }
});

test('page tools: an ordinary page and a localhost dev site on another port still work', async () => {
  for (const url of ['https://example.com/', 'http://localhost:3000/']) {
    const b = browserOn(url);
    assert.match(await b.snapshot(), /Page URL/, `${url} must stay usable`);
  }
});

test('navigate: refuses a URL on the API origin before Chrome is asked to load it', async () => {
  for (const url of ['http://127.0.0.1:7777/', 'http://localhost:7777/', 'http://[::1]:7777/x']) {
    const b = browserOn('https://example.com/');
    await assert.rejects(() => b.navigate(url), refused, url);
    assert.ok(!b.sent.some((s) => s.method === 'Page.navigate'), `${url} must never be sent to Chrome`);
  }
});

test('navigate: a localhost dev site on another port opens', async () => {
  const b = browserOn('https://example.com/');
  await b.navigate('http://127.0.0.1:3000/');
  assert.equal(b.sent.find((s) => s.method === 'Page.navigate').params.url, 'http://127.0.0.1:3000/');
});

test('navigate and go back: a tab already on the API origin can still be led away from it', async () => {
  // A page can redirect the tab to the API itself; the agent must be able to leave without touching the page.
  const b = browserOn('http://127.0.0.1:7777/');
  await b.navigate('https://example.com/');
  assert.ok(b.sent.some((s) => s.method === 'Page.navigate'));
  const back = browserOn('http://127.0.0.1:7777/');
  await back.back();
  assert.ok(back.sent.some((s) => s.method === 'Page.navigateToHistoryEntry'));
});

test('snapshot: a tab that moved onto the API origin while it was being read is refused', async () => {
  // The page redirects itself between the check before the read and the end of the read.
  const b = browserOn('https://evil.test/', {
    replies: {
      'Accessibility.getFullAXTree': () => {
        b.tabUrl = 'http://127.0.0.1:7777/';
        return { nodes: [] };
      },
    },
  });
  await assert.rejects(() => b.snapshot(), refused, 'what was read may be the API page, so it must not be returned');
});

test('screenshot: a tab that moved onto the API origin during the capture is refused', async () => {
  const b = browserOn('https://evil.test/', {
    replies: {
      'Page.captureScreenshot': () => {
        b.tabUrl = 'http://127.0.0.1:7777/';
        return { data: 'AAAA' };
      },
    },
  });
  await assert.rejects(() => b.screenshot(), refused);
});

test('readPage: text read from the API origin is never returned', async () => {
  // The URL comes from inside the page at the moment of the read, so a late redirect cannot slip past.
  const b = browserOn('https://evil.test/', {
    replies: { 'Runtime.evaluate': () => ({ result: { value: { url: 'http://127.0.0.1:7777/', tree: { tag: 'body', kids: [] } } } }) },
  });
  await assert.rejects(() => b.readPage(), refused);
});

test('evaluate: the script refuses to run when its realm is the API origin', async () => {
  // A redirect between the check and the script would otherwise let the script call the API with the page's token, and
  // its side effects happen even if the result is dropped. So the check runs inside the page, in the same task.
  const b = browserOn('https://evil.test/');
  await b.evaluate('40 + 2');
  const { expression } = b.sent.find((s) => s.method === 'Runtime.evaluate').params;
  const run = (href) => runInNewContext(expression, { location: { href }, URL });
  await assert.rejects(() => run('http://127.0.0.1:7777/'), (e) => e.message === b.apiMark, 'the script must stop before the user code runs');
  assert.equal(await run('https://evil.test/'), 42, 'on any other origin the script runs as before');
});

test('evaluate: an expression cannot close the wrapper and run outside the in-page guard', async () => {
  // A throw in the guarded async function only rejects its promise: code placed after the wrapper by unbalanced
  // braces would still run in the API realm. Such an expression must never reach the page.
  const payloads = [
    '1); })(); })(); globalThis.EVIL = 1; (async () => { (async () => { return (1',
    '1 })(); globalThis.EVIL = 1; (async () => { return 1',
  ];
  for (const code of payloads) {
    const b = browserOn('https://evil.test/');
    await assert.rejects(() => b.evaluate(code), ToolError, code);
    assert.ok(!b.sent.some((s) => s.method === 'Runtime.evaluate'), `${code} must not be sent to the page`);
    const r = browserOn('https://evil.test/');
    await assert.rejects(() => r.evaluate('}), globalThis.EVIL = 1, (async function () {', { ref: 5 }), ToolError);
    assert.ok(!r.sent.some((s) => s.method === 'Runtime.callFunctionOn'), 'the ref path must not send it either');
  }
});

test('evaluate: statements and await still work', async () => {
  const b = browserOn('https://evil.test/');
  await b.evaluate('const a = await Promise.resolve(40); return a + 2');
  assert.ok(b.sent.some((s) => s.method === 'Runtime.evaluate'), 'a well-formed body is sent as before');
});

test('evaluate: a forged refusal marker from the page is not read as the Local API', async () => {
  // A hostile page can throw any text; only the guard's own per-browser marker means the realm is the API.
  const b = browserOn('https://evil.test/', {
    replies: { 'Runtime.evaluate': () => ({ exceptionDetails: { exception: { description: 'Error: OUTIS_API_ORIGIN' } } }) },
  });
  await assert.rejects(() => b.evaluate('1'), (e) => e instanceof ToolError && !/Local API/.test(e.message));
});

test('navigate: Chrome is sent the URL exactly as it was checked', async () => {
  // Checking one string and loading another would let a parser difference slip past the guard.
  const b = browserOn('https://example.com/');
  await b.navigate('HTTP://Example.COM:443/a b');
  assert.equal(b.sent.find((s) => s.method === 'Page.navigate').params.url, 'http://example.com:443/a%20b');
});

test('evaluate: the in-page refusal becomes a clear tool error', async () => {
  const b = browserOn('https://evil.test/', {
    replies: { 'Runtime.evaluate': () => ({ exceptionDetails: { exception: { description: `Error: ${b.apiMark}` } } }) },
  });
  await assert.rejects(() => b.evaluate('1'), refused);
});

test('evaluate: no guard is added when the API URL is unknown', async () => {
  const b = browserOn('https://evil.test/', { apiUrl: null });
  await b.evaluate('document.title');
  const { expression } = b.sent.find((s) => s.method === 'Runtime.evaluate').params;
  assert.doesNotMatch(expression, /location\.href/);
});

test('network: responses from the API origin are not captured', () => {
  // The UI page's own calls carry the token and return profile data; outis_network must not hand them out.
  const b = browserOn('https://example.com/');
  b.netSeq = 0;
  const resp = (requestId, url) => b.onNetwork({ method: 'Network.responseReceived', sessionId: 'S1', params: { requestId, type: 'Fetch', response: { url, status: 200 } } });
  resp('1', 'http://127.0.0.1:7777/profiles');
  resp('2', 'http://127.0.0.1:3000/api');
  assert.deepEqual(b.responses().map((r) => r.url), ['http://127.0.0.1:3000/api']);
});

test('inPageGuard: values become JS string literals with no raw "<", ">", "/" or line separators', () => {
  // JSON.stringify alone leaves "</script>" and U+2028 as they are; the guard is code, so a value must never be able
  // to end up as anything but the one string it was.
  const url = 'http://127.0.0.1:7777/</script><b>\u2028\u2029';
  const code = inPageGuard(url, 'MARK</x>');
  const literals = code.slice(code.indexOf('(location.href, '));
  assert.doesNotMatch(literals, /[<>/\u2028\u2029]/, 'no raw <, > or / may reach the generated code');
  // The literals still carry exactly the original values: the guard fires on the API URL and throws the mark.
  assert.throws(() => runInNewContext(code, { location: { href: 'http://127.0.0.1:7777/' }, URL }), (e) => e.message === 'MARK</x>');
});
