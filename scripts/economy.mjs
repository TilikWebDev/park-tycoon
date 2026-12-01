#!/usr/bin/env node
/**
 * The game's economy as tables, worked out from the game's own numbers and formulas (src/dev/economy.ts) — nothing is
 * simulated, it takes a moment. Vite only loads the TypeScript modules.
 *
 *   npm run economy                        # rides new, half full, inspected every two weeks, 40 guests per stall
 *   npm run economy -- --age 24 --load 0.7 # rides two years old, 70 % full
 *   npm run economy -- --inspect 2         # inspected monthly (0 week, 1 two weeks, 2 month, 3 never)
 *   npm run economy -- --guests 60         # a stall serves 60 guests
 *   npm run economy -- --md                # also write docs/economy.md
 */
import { writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const argv = process.argv.slice(2);
const arg = (n) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

// The game's texts module sets the page language on `document`; there is none in Node.
globalThis.document ??= { documentElement: {} };

const server = await createServer({ appType: 'custom', logLevel: 'error', server: { middlewareMode: true, hmr: false } });
try {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  i18n.setLanguage('ru');
  const t = i18n.t;
  const e = await server.ssrLoadModule('/src/dev/economy.ts');
  const o = {
    ...e.DEFAULT_OPTIONS,
    ...(arg('load') !== undefined ? { load: Number(arg('load')) } : {}),
    ...(arg('age') !== undefined ? { age: Number(arg('age')) } : {}),
    ...(arg('inspect') !== undefined ? { inspect: Number(arg('inspect')) } : {}),
    ...(arg('guests') !== undefined ? { guestsPerStall: Number(arg('guests')) } : {}),
  };
  const name = (id) => t(`b.${id}`);
  const pct = (v) => `${Math.round(v * 100)}%`;
  const months = (v) => (v === null ? 'никогда' : `${v} мес`);
  const inspectName = ['раз в неделю', 'раз в 2 недели', 'раз в месяц', 'никогда'][o.inspect] ?? '?';

  const rides = e.rideRows(o).map((r) => ({
    'аттракцион': name(r.id),
    'цена': r.cost,
    'содерж./мес': r.upkeep,
    'азарт': r.excitement,
    'интенс.': r.intensity,
    'подходит гостям': pct(r.audience),
    'мест': r.capacity,
    'цикл, с': r.cycle,
    'поездок/мес макс': r.ridersMax,
    'билет нов.': r.fairNew,
    [`билет ${o.age} мес`]: r.fairAged,
    'выручка/мес макс': r.revenueMax,
    [`чистыми/мес при ${pct(o.load)}`]: r.net,
    'окупаемость': months(r.payback),
    'веселья за поездку': r.fun,
    'поломок/мес': r.breakdowns,
    'надёжность': `${r.reliability}%`,
    'механику с/мес': r.mechanicSec,
  }));

  const shops = e.shopRows(o).map((s) => ({
    'заведение': name(s.id),
    'цена': s.cost,
    'содерж./мес': s.upkeep,
    'продажа': s.price,
    'закупка': s.goods,
    'маржа': s.margin,
    'мест': s.capacity,
    'продаж/мес макс': s.salesMax,
    'потребность': s.need ? `${t(`guest.need.${s.need}`)} −${s.amount}` : '—',
    'покупок на гостя/мес': s.perGuest ?? '—',
    'тянет гостей': s.guestsServed ?? '—',
    [`чистыми/мес (${o.guestsPerStall} гостей)`]: s.net,
    'окупаемость': months(s.payback),
  }));

  const shares = e.guestShares();
  const guests = Object.entries(shares).map(([k, v]) => ({ 'гости': k, 'доля': pct(v) }));
  const park = e.parkSummary(o);
  const needs = park.needs.map((n) => ({
    'потребность': t(`guest.need.${n.need}`),
    'гостям нужно/мес': n.demand,
    'лавки могут/мес': n.supply,
    'хватает': pct(n.supply / Math.max(1, n.demand)),
  }));

  const head = `Экономика по формулам игры (без симуляции): аттракционы ${o.age} мес, загрузка ${pct(o.load)}, осмотр ${inspectName}, на лавку ${o.guestsPerStall} гостей.`;
  const summary = [
    `Парк «по одному всего»: до ${park.guestCap} гостей, у гостя в среднем ${park.averageMoney} $, плату за вход до ${park.feeAccepted} $ принимают все.`,
    `Аттракционы: гостям нужно ${park.rideDemand} поездок в месяц, все аттракционы вместе могут ${park.rideSupply} (${pct(park.rideSupply / Math.max(1, park.rideDemand))}).`,
    `Механики: на все аттракционы ~${park.mechanics} механика по времени работы (без ходьбы), зарплата ${e.STAFF_WAGE} $/мес каждому.`,
  ];

  console.log(head + '\n');
  console.table(rides);
  console.table(shops);
  console.table(needs);
  console.table(guests);
  console.log(summary.join('\n'));

  if (argv.includes('--md')) {
    const md = (rows) => {
      const cols = Object.keys(rows[0]);
      return [`| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${cols.map((c) => r[c]).join(' | ')} |`)].join('\n');
    };
    const text = [
      '# Экономика по формулам',
      '',
      'Создано `npm run economy -- --md` — таблицы считаются из чисел и формул игры, без симуляции. Не править руками:',
      'перегенерировать после изменений баланса.',
      '',
      head,
      '',
      '## Аттракционы',
      '',
      md(rides),
      '',
      '## Еда, напитки, удобства',
      '',
      md(shops),
      '',
      '## Хватает ли лавок (парк «по одному всего»)',
      '',
      md(needs),
      '',
      '## Гости',
      '',
      md(guests),
      '',
      ...summary.map((s) => `- ${s}`),
      '',
    ].join('\n');
    writeFileSync('docs/economy.md', text);
    console.log('\nЗаписано в docs/economy.md');
  }
} finally {
  await server.close();
}
