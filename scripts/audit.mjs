#!/usr/bin/env node
/**
 * Balance audit from the terminal: runs the balance stand in several player styles and checks where the game is
 * balanced and where it isn't (src/dev/audit.ts). Prints the verdicts and writes the full report to
 * docs/balance-audit.md.
 *
 *   npm run audit                         # all styles, 36 months, the base player 3 times (~ several minutes)
 *   npm run audit -- --quick              # 24 months, the base player once
 *   npm run audit -- --months 48 --runs 5
 *   npm run audit -- --only base,fee      # just these styles (base, fee, pricey, cheap, nostaff, noresearch)
 */
import { writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const arg = (n) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const quick = flag('quick');
const months = Number(arg('months') ?? (quick ? 24 : 36));
const runs = Number(arg('runs') ?? (quick ? 1 : 3));
const only = arg('only')?.split(',');

// The game's texts module sets the page language on `document`; there is none in Node.
globalThis.document ??= { documentElement: {} };

const server = await createServer({ appType: 'custom', logLevel: 'error', server: { middlewareMode: true, hmr: false } });
try {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  i18n.setLanguage('ru');
  const audit = await server.ssrLoadModule('/src/dev/audit.ts');
  const started = Date.now();
  const { sums, verdicts } = audit.runAudit({
    months,
    runs,
    only,
    onRun: (sc, r, of) => process.stdout.write(`  ${sc.title}: прогон ${r}/${of}…\n`),
  });
  const icon = { ok: '✅', warn: '⚠️ ', bad: '❌' };
  console.log('');
  for (const area of [...new Set(verdicts.map((v) => v.area))]) {
    console.log(`— ${area}`);
    for (const v of verdicts.filter((x) => x.area === area)) console.log(`  ${icon[v.level]} ${v.text}`);
  }
  const count = (l) => verdicts.filter((v) => v.level === l).length;
  const date = new Date().toISOString().slice(0, 16).replace('T', ' ');
  writeFileSync('docs/balance-audit.md', audit.auditMarkdown(sums, verdicts, date) + '\n');
  console.log(`\nИтог: ✅ ${count('ok')} · ⚠️  ${count('warn')} · ❌ ${count('bad')} — ${Math.round((Date.now() - started) / 1000)} с.`);
  console.log('Подробный отчёт: docs/balance-audit.md');
} finally {
  await server.close();
}
