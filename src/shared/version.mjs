// The app version, read once from package.json: the one file `npm run release:bump` changes (see scripts/release.mjs).
// The desktop payload keeps package.json at its root too (desktop/prepare.mjs), so the same path works in the app.
import { readFileSync } from 'node:fs';

export const VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
