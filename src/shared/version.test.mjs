// Run: node --test src/shared/version.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VERSION } from './version.mjs';

test('VERSION is the version in package.json, the one file a release bumps', () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'));
  assert.equal(VERSION, pkg.version, 'the API, the UI and the MCP handshake must report the version being released');
});
