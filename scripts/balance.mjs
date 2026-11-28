#!/usr/bin/env node
/**
 * Balance stand from the terminal: runs the game's simulation headlessly (no browser, no save) on a park built by
 * a "sensible player" and prints month-by-month numbers. Vite only loads the TypeScript modules.
 *
 *   npm run balance                                  # 24 months, default plan, normal research
 *   npm run balance -- --months 12 --fee 10
 *   npm run balance -- --funding 3 --plan carousel,burger,drinks,toilet
 */
import { createServer } from 'vite';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((out, a, i, all) => (a.startsWith('--') ? [...out, [a.slice(2), all[i + 1]]] : out), []),
);
const months = Number(args.months ?? 24);

const server = await createServer({ appType: 'custom', logLevel: 'error', server: { middlewareMode: true, hmr: false } });
try {
  const m = await server.ssrLoadModule('/src/dev/balance.ts');
  const plan = args.plan ? String(args.plan).split(',') : m.DEFAULT_PLAN;
  const opts = {
    fee: args.fee !== undefined ? Number(args.fee) : undefined,
    funding: args.funding !== undefined ? Number(args.funding) : undefined,
    reserve: args.reserve !== undefined ? Number(args.reserve) : undefined,
  };
  const rows = m.runBalance(months, plan, opts);

  console.table(
    rows.map((r) => ({
      mo: r.month,
      money: r.money,
      profit: r.income - r.expense,
      rides: r.report.income.rides,
      food: r.report.income.food,
      entry: r.report.income.entry,
      upkeep: r.report.expense.upkeep,
      wages: r.report.expense.wages,
      goods: r.report.expense.goods,
      research: r.report.expense.research ?? 0,
      interest: r.report.expense.interest,
      guests: r.guests,
      'happy%': r.happy,
      rating: r.rating,
      rain: r.rainDays,
      built: r.built.join(' '),
    })),
  );

  const ex = m.exits;
  const avg = (f) => (ex.length ? Math.round(ex.reduce((a, e) => a + f(e), 0) / ex.length) : 0);
  const why = {};
  for (const e of ex) why[e.why] = (why[e.why] ?? 0) + 1;
  console.log(
    `Guests who left: ${ex.length} · stayed ${avg((e) => e.age)} s · spent ${avg((e) => e.spent)} · kept ${avg((e) => e.money)} · ` +
      `why: ${Object.entries(why).map(([k, v]) => `${k} ${Math.round((v / ex.length) * 100)}%`).join(', ')}`,
  );

  const { world } = m.last;
  console.log('\nBuildings (per month since built):');
  console.table(
    [...world.buildings.values()]
      .filter((b) => b.def.category !== 'decor')
      .map((b) => {
        const age = Math.max(0.01, (world.time - b.built) / 120);
        const revenue = b.revenue / age;
        const net = revenue - b.def.upkeep - (b.visits * b.def.goods) / age;
        return {
          building: b.def.id,
          cost: b.def.cost,
          visits: Math.round(b.visits / age),
          revenue: Math.round(revenue),
          upkeep: b.def.upkeep,
          net: Math.round(net),
          payback: net > 0 ? `${Math.round(b.def.cost / net)} mo` : 'never',
        };
      }),
  );
} finally {
  await server.close();
}
