// Tests for the UI pieces (components.mjs + app-components.mjs). They are pure functions returning strings,
// so comparing strings is enough, with no DOM. They focus on two things: user-supplied data never leaks out
// as HTML, and the conventions many screens rely on (start/stop get their own symbol, loading
// locks the button, the pill tone matches the avatar tone...).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLang } from './i18n.mjs';
import {
  Avatar,
  Button,
  EmptyState,
  Field,
  IconButton,
  Menu,
  Modal,
  NavItem,
  PageHeader,
  Pill,
  SearchInput,
  Segmented,
  StatTile,
  Switch,
} from './components.mjs';
import {
  CheckRow,
  CheckSummary,
  CountryBadge,
  ProfileCard,
  RunButton,
  SessionRow,
  StatusPill,
  toneOf,
} from './app-components.mjs';

// Pin the language: under Node there is no `navigator`, so assertions below are written against the English texts.
setLang('en');

const XSS = '<img src=x onerror=alert(1)>';
const s = (v) => String(v);
const noXss = (out) => assert.ok(!s(out).includes('<img'), `raw HTML leaked:\n${s(out)}`);

// --- Button -----------------------------------------------------------------

test('Button: start/stop variants get their own symbol, no icon needed', () => {
  assert.match(s(Button({ label: 'Start', variant: 'start' })), /btn-start-icon/);
  assert.match(s(Button({ label: 'Stop', variant: 'stop' })), /rounded-\[2px\] bg-current/);
  // With an icon the icon wins, so two symbols are never shown side by side.
  const withIcon = s(Button({ label: 'Start', variant: 'start', icon: 'play' }));
  assert.match(withIcon, /data-lucide="play"/);
  assert.ok(!withIcon.includes('btn-start-icon'));
});

test('Button: loading shows a spinner and locks the button, preventing a double press', () => {
  const out = s(Button({ label: 'Starting…', loading: true, icon: 'play' }));
  assert.match(out, /animate-spin/);
  assert.ok(!out.includes('data-lucide="play"'), 'the spinner takes the icon place');
  assert.match(out, /\sdisabled[\s>]/);
});

test('Button: an unknown variant/size falls back to the default instead of producing an empty class', () => {
  const out = s(Button({ label: 'x', variant: 'no-such', size: 'xxl' }));
  assert.match(out, /btn-secondary/);
  assert.match(out, /h-ctl-md/);
});

test('Button and IconButton escape the label and extra attributes', () => {
  noXss(Button({ label: XSS, attrs: { 'data-id': XSS } }));
  const ib = s(IconButton({ icon: 'x', label: '"><script>' }));
  assert.ok(!ib.includes('"><script>'));
  assert.match(ib, /aria-label="&quot;&gt;&lt;script&gt;"/);
});

// --- Pill, Avatar, status ---------------------------------------------------

test('toneOf: starting uses the running tone so the pill and avatar share a colour', () => {
  assert.equal(toneOf('running'), 'running');
  assert.equal(toneOf('starting'), 'running');
  assert.equal(toneOf('error'), 'error');
  assert.equal(toneOf('stopped'), 'neutral');
  assert.equal(toneOf(undefined), 'neutral');
});

test('StatusPill: exactly four states, an unknown state counts as stopped', () => {
  assert.match(s(StatusPill('running')), /pill-running[\s\S]*Running/);
  assert.match(s(StatusPill('starting')), /animate-spin[\s\S]*Starting…/);
  assert.match(s(StatusPill('error')), /pill-error[\s\S]*Proxy error/);
  assert.match(s(StatusPill('stopped')), /pill-neutral[\s\S]*Stopped/);
  assert.match(s(StatusPill('???')), /Stopped/);
});

test('Pill and Avatar: an unknown tone falls back to neutral, content is escaped', () => {
  assert.match(s(Pill({ label: 'x', tone: 'purple' })), /pill-neutral/);
  noXss(Pill({ label: XSS }));
  noXss(Avatar({ initials: XSS }));
  assert.match(s(Avatar({ initials: 'AB', size: 20 })), /width:20px;height:20px;font-size:7px/);
});

// --- Field, Switch, Segmented ----------------------------------------------

test('Field: with an error the hint is hidden and is-invalid is set', () => {
  const ok = s(Field({ id: 'f', label: 'Name', hint: 'Hint' }));
  assert.match(ok, /field-hint/);
  assert.ok(!ok.includes('is-invalid'));
  const bad = s(Field({ id: 'f', hint: 'Hint', error: 'Wrong' }));
  assert.ok(!bad.includes('field-hint'), 'the hint is not shown on top of the error');
  assert.match(bad, /is-invalid/);
  assert.match(bad, /field-error[\s\S]*Wrong/);
});

test('Field: a value typed by the user cannot break out of the value attribute', () => {
  const out = s(Field({ id: 'f', value: '" autofocus onfocus="alert(1)' }));
  assert.ok(!out.includes('" autofocus'));
  assert.match(out, /value="&quot; autofocus onfocus=&quot;alert\(1\)"/);
});

test('SearchInput: the clear button is always in the DOM but hidden while the box is empty', () => {
  // The header is not re-rendered while typing (to keep the caret), so callers toggle `hidden` themselves.
  const clearBtn = (out) => /<button[^>]*class="([^"]*)"[^>]*data-action="clear-search"/.exec(s(out))?.[1];
  assert.match(clearBtn(SearchInput({ id: 'q' })) ?? '', /\bhidden\b/);
  assert.doesNotMatch(clearBtn(SearchInput({ id: 'q', value: 'abc' })) ?? 'missing', /\bhidden\b|missing/);
});

test('Switch reflects its state through aria-checked', () => {
  assert.match(s(Switch({ id: 's', label: 'L', checked: true })), /aria-checked="true"/);
  assert.match(s(Switch({ id: 's', label: 'L' })), /aria-checked="false"/);
});

test('Segmented: marks the selected cell correctly, divides evenly when equal, a count of 0 is still shown', () => {
  const out = s(
    Segmented({
      options: [
        { key: 'all', label: 'All', count: 3 },
        { key: 'on', label: 'Running', count: 0 },
      ],
      value: 'on',
      equal: true,
    }),
  );
  assert.match(out, /grid grid-cols-2/);
  assert.match(out, /aria-selected="true"\s+data-value="on"/);
  assert.match(out, /aria-selected="false"\s+data-value="all"/);
  assert.match(out, />0<\/span>/, 'a count of 0 is different from no count');
  // A number of cells with no pre-written class must not produce a dynamic class (Tailwind would not see it).
  const five = s(Segmented({ options: [1, 2, 3, 4, 5].map((k) => ({ key: k, label: k })), equal: true }));
  assert.ok(!five.includes('grid-cols-5'));
});

// --- Content blocks ---------------------------------------------------------

test('NavItem: aria-current only on the open item; a badge of 0 is still shown', () => {
  assert.match(s(NavItem({ key: 'p', icon: 'x', label: 'P', active: true })), /aria-current="page"/);
  // A closed item has no aria-current; per ARIA, empty means false.
  assert.ok(!s(NavItem({ key: 'p', icon: 'x', label: 'P' })).includes('aria-current="page"'));
  assert.match(s(NavItem({ key: 'p', icon: 'x', label: 'P', badge: 0 })), />0<\/span/);
});

test('Menu: divider and dangerous item', () => {
  const out = s(Menu({ items: [{ label: 'Edit', icon: 'pen' }, { divider: true }, { label: 'Delete', danger: true }] }));
  assert.match(out, /h-px bg-line/);
  assert.match(out, /is-danger[\s\S]*Delete/);
  noXss(Menu({ items: [{ label: XSS }] }));
});

test('PageHeader, EmptyState, StatTile, Modal drop optional parts when not passed', () => {
  const h = s(PageHeader({ title: 'T' }));
  assert.ok(!h.includes('<p'));
  const e = s(EmptyState({ title: 'Empty' }));
  assert.ok(!e.includes('<p'));
  assert.match(s(StatTile({ label: 'L', value: 2, dot: 'on' })), /bg-accent/);
  const m = s(Modal({ id: 'm', title: 'T', body: 'b' }));
  assert.match(m, /data-action="close-modal"/);
  assert.ok(!m.includes('border-t'), 'with no footer there is no divider line');
  noXss(PageHeader({ title: XSS, description: XSS }));
});

// --- Domain pieces ----------------------------------------------------------

test('RunButton: the running flag beats status; a broken proxy with a live process still shows Stop', () => {
  assert.match(s(RunButton({ id: 'p1', status: 'error', running: true })), /btn-stop[\s\S]*Stop/);
  assert.match(s(RunButton({ id: 'p1', status: 'stopped' })), /btn-start[\s\S]*Start/);
  assert.match(s(RunButton({ id: 'p1', status: 'running' })), /btn-stop/);
  const starting = s(RunButton({ id: 'p1', status: 'starting' }));
  assert.match(starting, /\sdisabled[\s>]/);
  assert.ok(!starting.includes('toggle-run'), 'while starting it can no longer be pressed');
});

test('CountryBadge: two uppercase letters, "??" when the code is missing', () => {
  assert.match(s(CountryBadge('vn')), />VN<\/span>/);
  assert.match(s(CountryBadge(null)), />\?\?<\/span>/);
  assert.match(s(CountryBadge('usa')), />US<\/span>/);
});

test('CountryBadge escapes the country code (it comes from proxy data, which is untrusted)', () => {
  const out = s(CountryBadge('<b'));
  assert.ok(!out.includes('<B'), `tag leaked: ${out}`);
  assert.match(out, />&lt;B<\/span>/);
});

const profile = (o = {}) => ({
  id: 'p1',
  name: 'Shop A',
  initials: 'SA',
  status: 'stopped',
  debugPort: 9333,
  proxySummary: 'socks5 · vn',
  proxyCountry: 'vn',
  timezone: 'Asia/Ho_Chi_Minh',
  language: 'vi-VN',
  diskSize: '12 MB',
  lastOpened: 'yesterday',
  ...o,
});

test('ProfileCard escapes every user-set field', () => {
  noXss(
    ProfileCard(
      profile({
        name: XSS,
        proxySummary: XSS,
        timezoneLabel: XSS,
        localeLabel: XSS,
        diskSize: XSS,
        proxyIssue: { level: 'down', label: XSS, detail: '"><img src=x>' },
      }),
    ),
  );
});

test('ProfileCard: the debug port is shown only while running; a proxy missing from the store is highlighted in yellow', () => {
  assert.ok(!s(ProfileCard(profile())).includes(':9333'));
  assert.match(s(ProfileCard(profile({ status: 'running' }))), /:9333/);
  assert.match(s(ProfileCard(profile({ proxyMissing: true }))), /text-warn-soft-ink/);
  assert.match(s(ProfileCard(profile({ status: 'error' }))), /text-danger-soft-ink/);
  assert.match(s(ProfileCard(profile(), { selected: true })), /is-selected/);
  assert.match(s(ProfileCard(profile({ temporary: true }))), /Temporary/);
});

test('ProfileCard and SessionRow hide proxy warnings of level "noise"', () => {
  // "noise" is a sporadic error on an ad domain; the page still loads fully, and reporting it would only alarm the user.
  const issue = { level: 'noise', label: 'Noise', short: 'noise', detail: 'd', fails: 1, oks: 99 };
  assert.ok(!s(ProfileCard(profile({ proxyIssue: issue }))).includes('Noise'));
  assert.ok(!s(SessionRow(profile({ status: 'running', proxyIssue: issue }))).includes('failed'));
});

test('SessionRow: counts failures, the ws URL has the right port, missing figures show a dash', () => {
  const out = s(
    SessionRow(
      profile({
        status: 'running',
        uptime: '5m',
        proxyIssue: { level: 'down', short: 'down', detail: 'd', fails: 3, oks: 7 },
      }),
    ),
  );
  assert.match(out, /3\/10 failed/);
  assert.match(out, /ws:\/\/127\.0\.0\.1:9333/);
  assert.match(out, /pill-error/, 'the avatar is red when the proxy is down');
  assert.match(out, />—</);
  assert.match(s(SessionRow(profile({ frozen: true }))), /Resume/);
  // Windows has no SIGSTOP: a Freeze button there could only ever fail.
  assert.match(s(SessionRow(profile({ freezable: true }))), /toggle-freeze/);
  assert.doesNotMatch(s(SessionRow(profile({ freezable: false }))), /toggle-freeze/);
  noXss(SessionRow(profile({ name: XSS, proxySummary: XSS })));
});

test('CheckRow and CheckSummary', () => {
  assert.match(s(CheckRow({ label: 'IP', status: 'pass' })), /Pass/);
  assert.match(s(CheckRow({ label: 'IP', status: 'warn' })), /Warn/);
  const fail = s(CheckRow({ label: 'IP', status: 'fail', mono: true }));
  assert.match(fail, /border-danger-soft-line/);
  assert.match(fail, /font-mono/);
  assert.match(s(CheckSummary({ passed: true, text: 'ok' })), /pill-running/);
  assert.match(s(CheckSummary({ passed: false, text: 'x' })), /pill-error/);
  noXss(CheckRow({ label: XSS, status: 'pass' }));
});

test('a long toast wraps inside a capped box instead of a stretched pill', async () => {
  // Engine and launch errors run to four lines. In a `rounded-full` pill as wide as half the window, the round ends cut
  // into the wrapped text, and the dot shrank beside it.
  const { TOAST_CLASS, TOAST_DOT_CLASS } = await import('./components.mjs');
  assert.doesNotMatch(TOAST_CLASS, /\brounded-full\b/, 'a multi-line toast needs a radius that fits any height');
  assert.match(TOAST_CLASS, /\bmax-w-\[/, 'the toast needs its own width cap, not half the window');
  assert.match(TOAST_DOT_CLASS, /\bshrink-0\b/, 'the tone dot must keep its size next to long text');
});
