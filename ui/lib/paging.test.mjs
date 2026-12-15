import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAGE_SIZE, fold, matches, pageList, paginate } from './paging.mjs';

test('default is 20 items per page', () => {
  assert.equal(PAGE_SIZE, 20);
  const r = paginate(Array.from({ length: 45 }, (_, i) => i));
  assert.deepEqual(r.items, Array.from({ length: 20 }, (_, i) => i));
  assert.equal(r.pages, 3);
  assert.equal(r.total, 45);
  assert.deepEqual([r.from, r.to], [1, 20]);
});

test('the last page takes the remainder', () => {
  const r = paginate(Array.from({ length: 45 }, (_, i) => i), 3);
  assert.deepEqual(r.items, [40, 41, 42, 43, 44]);
  assert.deepEqual([r.from, r.to], [41, 45]);
});

test('a page beyond the end is clamped to the last page, a garbage page goes to page 1', () => {
  const list = Array.from({ length: 25 }, (_, i) => i);
  assert.equal(paginate(list, 9).page, 2, 'a list that shrank while still on page 9 would turn up empty');
  assert.equal(paginate(list, 0).page, 1);
  assert.equal(paginate(list, 'abc').page, 1);
});

test('an empty list still has one page, from/to are 0', () => {
  const r = paginate([]);
  assert.deepEqual([r.page, r.pages, r.total, r.from, r.to], [1, 1, 0, 0, 0]);
});

test('search ignores case and Vietnamese diacritics', () => {
  assert.equal(fold('Múi Giờ Đà Nẵng'), 'mui gio da nang'); // lang-exempt: diacritic folding is the subject of this test
  assert.ok(matches(['auto (theo máy)'], 'THEO MAY')); // lang-exempt: diacritic folding is the subject of this test
  assert.ok(matches(['Đà Nẵng'], 'da nang')); // lang-exempt: diacritic folding is the subject of this test
});

test('every word must be present, in whichever value', () => {
  const px = ['us-socks', 'socks5://1.2.3.4:1080', ['p1', 'p2'], null];
  assert.ok(matches(px, 'us 1080'));
  assert.ok(matches(px, 'p2'), 'found inside a nested array');
  assert.ok(!matches(px, 'us 9999'));
  assert.ok(matches(px, '   '), 'an empty query matches everything');
  assert.ok(!matches([null, undefined, ''], 'null'), 'an empty value does not turn into the word "null"');
});

test('the page number bar has the … gap when there are many pages', () => {
  assert.deepEqual(pageList(1, 1), [1]);
  assert.deepEqual(pageList(3, 7), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(pageList(5, 10), [1, null, 4, 5, 6, null, 10]);
  assert.deepEqual(pageList(1, 10), [1, 2, 3, 4, null, 10]);
  assert.deepEqual(pageList(10, 10), [1, null, 7, 8, 9, 10]);
});
