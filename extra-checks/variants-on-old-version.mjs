#!/usr/bin/env node
// extra-checks/variants-on-old-version.mjs: runs the response-time task of an OLDER habit-tests.mjs
// (for example the unchanged 1.2.1 of 24 Nov 2026) once on each response-time variant of the
// local app, to show where that version stops. It does not change the old file: it writes a
// copy next to this script with two test-only export lines added, runs it, and deletes the copy.
//
//   node extra-checks\variants-on-old-version.mjs <path of the old habit-tests.mjs>
//
// Uses local-app.mjs of this folder (it has the variants) and the Playwright of this folder.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const oldFile = process.argv[2];
if (!oldFile || !fs.existsSync(oldFile)) {
  console.error('Usage: node extra-checks/variants-on-old-version.mjs <path of the old habit-tests.mjs>');
  process.exit(2);
}
const copy = path.join(here, `old-copy-${process.pid}.mjs`);
fs.writeFileSync(copy, fs.readFileSync(oldFile, 'utf8') +
  '\n// test-only exports (temporary copy)\nexport { runTimedTask, setTimeZone as __setTz };\nexport function __setBrowser(b) { browser = b; }\n');
let browser = null;
let code = 0;
try {
  const { startLocalApp, SEED_PASSWORD, RT_VARIANTS } = await import(pathToFileURL(path.join(here, '..', 'local-app.mjs')).href);
  const old = await import(pathToFileURL(copy).href);
  old.__setTz(null);
  browser = await chromium.launch();
  old.__setBrowser(browser);
  console.log(`old version: ${path.resolve(oldFile)}`);
  for (const v of RT_VARIANTS) {
    const members = [{ index: 1, displayName: 'Rita 1 local', email: 'rita1@local.test', password: SEED_PASSWORD }];
    const app = await startLocalApp({ mode: 'spa', variant: v.id, delays: { default: [50, 300] }, seed: 5,
      seedData: { memberA: { displayName: 'Anna Seed', email: 'anna.seed@local.test', password: SEED_PASSWORD }, members } });
    try {
      const build = { id: `local-${v.id}`, platform: 'local', url: app.url, memberA: app.memberA };
      const patterns = app.savePatterns.map((p) => ({ ...p, method: p.method.toUpperCase(), re: new RegExp(p.url) }));
      const t = await old.runTimedTask({ build, member: members[0], round: 1, position: 1, sessionShort: 'old', savePatterns: patterns, dryRun: false });
      console.log(`${v.id.padEnd(21)} ${t.actions.map((a) => `a${a.action} ${a.ok ? a.ms : 'FAIL'}`).join('  ')}`);
      console.log(`${''.padEnd(21)} ${t.failure ? `stops at: ${t.failure}` : 'all 9 actions ended'}`);
    } finally {
      await app.close();
    }
  }
} catch (e) {
  console.error(`Error: ${e?.message || e}`);
  code = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  fs.rmSync(copy, { force: true });
}
process.exit(code);
