// Download and install the pinned fingerprint-chromium build into the data folder (OUTIS_DATA_DIR), the same way the
// app does on first launch, then print the binary path. CI uses it before the real-browser e2e suites.
// Usage: OUTIS_DATA_DIR=<dir> node scripts/install-engine.mjs
import { createEngineInstaller } from '../src/engine/engines.mjs';
import { DATA_ROOT } from '../src/profile/config.mjs';

const installer = createEngineInstaller({ root: DATA_ROOT });
let last = 0;
let extracting = false;
installer.on('change', (s) => {
  // One progress line per 10%, on stderr, so stdout carries only the binary path.
  const pct = s.total ? Math.floor((s.received / s.total) * 10) * 10 : 0;
  if (s.state === 'downloading' && pct > last) process.stderr.write(`downloading ${(last = pct)}%\n`);
  if (s.state === 'extracting' && !extracting) process.stderr.write((extracting = true) && 'extracting\n');
});
try {
  const s = await installer.install();
  if (s.state !== 'installed') throw new Error(s.error ?? `engine is ${s.state}`);
  console.log(s.bin);
} catch (e) {
  console.error(`install failed: ${e.message}`);
  process.exit(1);
}
