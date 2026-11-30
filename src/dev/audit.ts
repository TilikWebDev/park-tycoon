/**
 * Balance audit (dev only, not part of the game): runs the balance stand (`balance.ts` — the game's own World and
 * Simulation, headless) in several player styles, a few times each (results vary from run to run), and checks the
 * numbers against the limits in LIMITS: when the park starts to earn, whether money runs out or piles up, how guests
 * feel and why they leave, which buildings pay back and which nobody visits, breakdowns and dirt, whether the entrance
 * fee, prices, staff and research matter. Every check gives ok / warn / bad with the numbers behind it.
 * Run from the terminal: `npm run audit` (scripts/audit.mjs); the full report goes to docs/balance-audit.md.
 */
import { BUILDING_BY_ID } from '../game/buildings';
import { MONTH_SECONDS } from '../game/economy';
import { t } from '../i18n';
import { DEFAULT_PLAN, exits, last, runBalance, type BalanceOptions, type MonthRow } from './balance';

export type Level = 'ok' | 'warn' | 'bad';
export interface Verdict {
  level: Level;
  area: string;
  text: string;
}

/**
 * What counts as balanced. Pairs are [ok up to / from, warn up to / from]; past the second number it's "bad".
 * Tune here, not in the checks.
 */
export const LIMITS = {
  /** The first month the park earns more than it spends (construction aside): ok ≤ 6, warn ≤ 10. */
  firstProfitMonth: [6, 10],
  /** Months ending with money below zero: ok 0, warn ≤ 2. */
  negativeMonths: [0, 2],
  /** Average monthly profit over the last third of the run: too tight below these (ok ≥ 150, warn ≥ 0)… */
  lateProfitLow: [150, 0],
  /** …and "nothing to spend it on" above these (ok ≤ 1500, warn ≤ 3000). */
  lateProfitHigh: [1500, 3000],
  /** Leaving guests: sad (ok ≤ 30 %, warn ≤ 45 %), broke (ok ≤ 8 %, warn ≤ 15 %). */
  sadShare: [30, 45],
  brokeShare: [8, 15],
  /** Guests in a good mood, average over the second half (ok ≥ 70 %, warn ≥ 55 %). */
  happyShare: [70, 55],
  /** A building's payback in months (ok ≤ 12, warn ≤ 24); toilets and ATMs are services and aren't judged. */
  payback: [12, 24],
  /** Share of guests turning away from a building's price (ok ≤ 15 %, warn ≤ 30 %). */
  refusalShare: [15, 30],
  /** Visits a month below this: nobody goes there. */
  idleVisits: 6,
  /** Breakdowns per ride per month (ok ≤ 1.5, warn ≤ 3). */
  breakdowns: [1.5, 3],
  /** Litter + vomit on the paths per guest in the park, second half (ok ≤ 0.5, warn ≤ 1.2). */
  dirtPerGuest: [0.5, 1.2],
  /** The roller coaster built by this month (ok ≤ 30, warn ≤ 36). */
  coasterMonth: [30, 36],
  /** A complaint that more than this share of the sad leavers had is worth a look. */
  complaintShare: 0.3,
};

/** Thoughts that aren't complaints (good moments, and "I'm going home" itself) — left out of the reasons for leaving. */
const NOT_COMPLAINTS = new Set(['thrilled', 'happy', 'yum', 'relief', 'scenery', 'leaving']);

/** Services: they earn nothing themselves (their worth is in the guests' mood); paybacks aren't judged. */
const SERVICES = new Set(['toilet', 'atm', 'firstaid']);

interface Exit {
  age: number;
  spent: number;
  money: number;
  happy: number;
  visits: number;
  kid: boolean;
  why: string;
  thoughts: string[];
}

interface BuildingStat {
  id: string;
  builtMonth: number;
  visitsPm: number;
  netPm: number;
  payback: number | null;
  refusalShare: number;
  breakdownsPm: number;
  visitShare: number;
}

interface RunResult {
  rows: MonthRow[];
  exits: Exit[];
  buildings: BuildingStat[];
}

export interface Scenario {
  id: string;
  title: string;
  runs: number;
  opts: BalanceOptions;
}

export const SCENARIOS: Scenario[] = [
  { id: 'base', title: 'Обычный игрок', runs: 3, opts: {} },
  { id: 'fee', title: 'Платный вход (аттракционы бесплатно)', runs: 2, opts: { payEntry: true } },
  { id: 'ads', title: 'Без рекламы', runs: 1, opts: { ads: false } },
  { id: 'pricey', title: 'Цены ×1,5', runs: 1, opts: { priceFactor: 1.5 } },
  { id: 'cheap', title: 'Цены ×0,7', runs: 1, opts: { priceFactor: 0.7 } },
  { id: 'nostaff', title: 'Без персонала', runs: 1, opts: { noStaff: true } },
  { id: 'noresearch', title: 'Без исследований', runs: 1, opts: { funding: 0 } },
];

/** Averages of one scenario over its runs. */
export interface Summary {
  scenario: Scenario;
  months: number;
  runs: RunResult[];
  firstProfitMonth: number | null;
  negativeMonths: number;
  lateProfit: number;
  endMoney: number;
  endLoan: number;
  visitorsPm: number;
  happy: number;
  rating: number;
  sad: number;
  broke: number;
  time: number;
  avgSpent: number;
  avgStay: number;
  coasterMonth: number | null;
  researchDoneMonth: number | null;
  dirtPerGuest: number;
  brokenRides: number;
  refusalShare: number;
  buildings: BuildingStat[];
  /** Thought → share of sad leavers who had it, and of all leavers. */
  complaints: { key: string; sadShare: number; allShare: number }[];
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const round = (x: number, d = 0) => Math.round(x * 10 ** d) / 10 ** d;

function runOnce(months: number, opts: BalanceOptions): RunResult {
  const rows = runBalance(months, DEFAULT_PLAN, opts);
  const world = last.world!;
  const all = [...world.buildings.values()].filter((b) => b.def.category !== 'decor');
  const totalVisits = all.reduce((a, b) => a + b.visits, 0) || 1;
  const buildings = all.map((b) => {
    const age = Math.max(0.05, (world.time - b.built) / MONTH_SECONDS);
    const revenuePm = b.revenue / age;
    const goodsPm = (b.visits * (b.def.goods ?? 0)) / age;
    const netPm = revenuePm - b.def.upkeep - goodsPm;
    return {
      id: b.def.id,
      builtMonth: Math.max(1, Math.ceil(b.built / MONTH_SECONDS)),
      visitsPm: b.visits / age,
      netPm,
      payback: netPm > 0 ? b.def.cost / netPm : null,
      refusalShare: b.visits + b.refusals > 0 ? (100 * b.refusals) / (b.visits + b.refusals) : 0,
      breakdownsPm: b.def.category === 'ride' ? b.breakdowns / age : 0,
      visitShare: (100 * b.visits) / totalVisits,
    };
  });
  return { rows, exits: exits.map((e) => ({ ...e, thoughts: [...e.thoughts] })), buildings };
}

function summarize(scenario: Scenario, months: number, runs: RunResult[]): Summary {
  const lateFrom = Math.floor((months * 2) / 3);
  const half = Math.floor(months / 2);
  const per = <T>(f: (r: RunResult) => T) => runs.map(f);
  const firsts = per((r) => r.rows.find((x) => x.month > 1 && x.income - x.expense > 0)?.month ?? null);
  const exitsAll = runs.flatMap((r) => r.exits);
  const share = (why: string) => (exitsAll.length ? (100 * exitsAll.filter((e) => e.why === why).length) / exitsAll.length : 0);
  const sadExits = exitsAll.filter((e) => e.why === 'sad');
  const thoughtKeys = new Set(exitsAll.flatMap((e) => e.thoughts).filter((k) => !NOT_COMPLAINTS.has(k)));
  const complaints = [...thoughtKeys]
    .map((key) => ({
      key,
      sadShare: sadExits.length ? (100 * sadExits.filter((e) => e.thoughts.includes(key)).length) / sadExits.length : 0,
      allShare: (100 * exitsAll.filter((e) => e.thoughts.includes(key)).length) / Math.max(1, exitsAll.length),
    }))
    .sort((a, b) => b.sadShare - a.sadShare);
  // Buildings: averaged by kind over the runs (a park may have two toilets).
  const byId = new Map<string, BuildingStat[]>();
  for (const r of runs) for (const b of r.buildings) byId.set(b.id, [...(byId.get(b.id) ?? []), b]);
  const buildings = [...byId.entries()].map(([id, list]) => {
    const pay = list.map((b) => b.payback);
    return {
      id,
      builtMonth: round(avg(list.map((b) => b.builtMonth))),
      visitsPm: avg(list.map((b) => b.visitsPm)),
      netPm: avg(list.map((b) => b.netPm)),
      // Never pays back in any of the runs → null; otherwise the average of the ones that do.
      payback: pay.every((p) => p === null) ? null : avg(pay.filter((p): p is number => p !== null)),
      refusalShare: avg(list.map((b) => b.refusalShare)),
      breakdownsPm: avg(list.map((b) => b.breakdownsPm)),
      visitShare: avg(list.map((b) => b.visitShare)),
    };
  });
  buildings.sort((a, b) => a.builtMonth - b.builtMonth);
  const firstsKnown = firsts.filter((x): x is number => x !== null);
  const builtMonth = (id: string) => {
    const ms = per((r) => r.rows.find((x) => x.built.includes(id))?.month ?? null).filter((x): x is number => x !== null);
    return ms.length ? round(avg(ms)) : null;
  };
  const doneMonths = per((r) => r.rows.find((x) => x.researchLeft === 0)?.month ?? null).filter((x): x is number => x !== null);
  const totalRefusals = buildings.length ? avg(buildings.filter((b) => b.visitsPm > 0).map((b) => b.refusalShare)) : 0;
  return {
    scenario,
    months,
    runs,
    firstProfitMonth: firstsKnown.length === runs.length ? round(avg(firstsKnown), 1) : null,
    negativeMonths: avg(per((r) => r.rows.filter((x) => x.money < 0).length)),
    lateProfit: avg(per((r) => avg(r.rows.slice(lateFrom).map((x) => x.income - x.expense)))),
    endMoney: avg(per((r) => r.rows[r.rows.length - 1].money)),
    endLoan: avg(per((r) => r.rows[r.rows.length - 1].loan)),
    visitorsPm: avg(per((r) => avg(r.rows.slice(lateFrom).map((x) => x.visitors)))),
    happy: avg(per((r) => avg(r.rows.slice(half).map((x) => x.happy)))),
    rating: avg(per((r) => r.rows[r.rows.length - 1].rating)),
    sad: share('sad'),
    broke: share('broke'),
    time: share('time'),
    avgSpent: avg(exitsAll.map((e) => e.spent)),
    avgStay: avg(exitsAll.map((e) => e.age)),
    coasterMonth: builtMonth('coaster'),
    researchDoneMonth: doneMonths.length === runs.length ? round(avg(doneMonths)) : null,
    dirtPerGuest: avg(per((r) => avg(r.rows.slice(half).map((x) => x.dirt / Math.max(1, x.guests))))),
    brokenRides: avg(per((r) => avg(r.rows.slice(half).map((x) => x.broken)))),
    refusalShare: totalRefusals,
    buildings,
    complaints,
  };
}

/** ok / warn / bad for "smaller is better" (x ≤ a ok, ≤ b warn) or "bigger is better" (x ≥ a ok, ≥ b warn). */
function grade(x: number, [a, b]: number[], biggerIsBetter = false): Level {
  if (biggerIsBetter) return x >= a ? 'ok' : x >= b ? 'warn' : 'bad';
  return x <= a ? 'ok' : x <= b ? 'warn' : 'bad';
}

const name = (id: string) => t(`b.${id}`);
export const thoughtText = (key: string) => t(`thought.${key}`).replace(/\s*\{b\}\s*/g, ' … ').trim();

/** All the checks: the base player in depth, the other styles compared with it. */
export function judge(sums: Summary[]): Verdict[] {
  const out: Verdict[] = [];
  const v = (level: Level, area: string, text: string) => out.push({ level, area, text });
  const base = sums.find((s) => s.scenario.id === 'base');
  if (!base) return out;
  const L = LIMITS;

  // ---- money curve ----
  const fp = base.firstProfitMonth;
  v(fp === null ? 'bad' : grade(fp, L.firstProfitMonth), 'Деньги', fp === null ? 'Парк так и не вышел в плюс ни в одном месяце' : `Первый месяц в плюсе — ${fp}-й`);
  v(grade(base.negativeMonths, L.negativeMonths), 'Деньги', `Месяцев с деньгами ниже нуля: ${round(base.negativeMonths, 1)}`);
  const lp = round(base.lateProfit);
  const lowLevel = grade(lp, L.lateProfitLow, true);
  const highLevel = grade(lp, L.lateProfitHigh);
  if (lowLevel !== 'ok') v(lowLevel, 'Деньги', `Поздняя игра впритык: прибыль ${lp}/мес в последней трети`);
  else if (highLevel !== 'ok') v(highLevel, 'Деньги', `В поздней игре денег слишком много: +${lp}/мес, к концу ${round(base.endMoney)} — тратить не на что`);
  else v('ok', 'Деньги', `Поздняя игра: +${lp}/мес — есть на что копить, но не в избытке`);
  // A loan taken late for a big ride is fine (RCT: the player's choice); not paying it back with money lying idle isn't.
  // (The player pays back at the start of a month; the money is read at its end, with that month's profit in it.)
  if (base.endLoan > 0 && base.endMoney > base.endLoan + 1500 + Math.max(0, base.lateProfit)) {
    v('warn', 'Деньги', `К концу (${base.months} мес.) не погашен кредит ${round(base.endLoan)}, хотя на счету ${round(base.endMoney)}`);
  } else if (base.endLoan > 0) v('ok', 'Деньги', `Кредит гасится: к концу осталось ${round(base.endLoan)} (на счету ${round(base.endMoney)})`);

  // ---- pace ----
  const cm = base.coasterMonth;
  v(cm === null ? 'bad' : grade(cm, L.coasterMonth), 'Темп', cm === null ? `Горки не построены за ${base.months} мес.` : `Горки построены на ${cm}-м месяце`);
  const rd = base.researchDoneMonth;
  v(rd === null ? 'warn' : 'ok', 'Темп', rd === null ? `Исследования не закончены за ${base.months} мес.` : `Всё исследовано к ${rd}-му месяцу`);

  // ---- guests ----
  v(grade(base.sad, L.sadShare), 'Гости', `Уходят грустными: ${round(base.sad)} % (по времени — ${round(base.time)} %)`);
  v(grade(base.broke, L.brokeShare), 'Гости', `Уходят без денег: ${round(base.broke)} %`);
  v(grade(base.happy, L.happyShare, true), 'Гости', `В хорошем настроении во второй половине: ${round(base.happy)} %`);
  for (const c of base.complaints.filter((c) => c.sadShare >= L.complaintShare * 100).slice(0, 5)) {
    v('warn', 'Гости', `Частая причина грусти: «${thoughtText(c.key)}» — у ${round(c.sadShare)} % грустных`);
  }

  // ---- buildings ----
  for (const b of base.buildings) {
    if (b.visitsPm < L.idleVisits) {
      v('bad', 'Здания', `${name(b.id)}: почти никто не ходит — ${round(b.visitsPm, 1)} посещений/мес`);
      continue;
    }
    if (!SERVICES.has(b.id)) {
      const pb = b.payback;
      const lvl = pb === null ? 'bad' : grade(pb, L.payback);
      if (lvl !== 'ok') v(lvl, 'Здания', pb === null ? `${name(b.id)}: не окупается (${round(b.netPm)}/мес чистыми)` : `${name(b.id)}: окупается долго — ${round(pb)} мес.`);
    }
    const rl = grade(b.refusalShare, L.refusalShare);
    if (rl !== 'ok') v(rl, 'Здания', `${name(b.id)}: из-за цены отказываются ${round(b.refusalShare)} % гостей`);
    if (BUILDING_BY_ID.get(b.id)?.category === 'ride') {
      const bl = grade(b.breakdownsPm, L.breakdowns);
      if (bl !== 'ok') v(bl, 'Поломки', `${name(b.id)}: ${round(b.breakdownsPm, 1)} поломок/мес`);
    }
  }
  const okBuildings = base.buildings.filter((b) => b.visitsPm >= L.idleVisits && (SERVICES.has(b.id) || (b.payback !== null && b.payback <= L.payback[0])));
  v('ok', 'Здания', `Окупаются за год и востребованы: ${okBuildings.length} из ${base.buildings.length}`);

  // ---- systems ----
  v(grade(base.dirtPerGuest, L.dirtPerGuest), 'Чистота', `Мусора на гостя (вторая половина): ${round(base.dirtPerGuest, 2)}`);
  v(base.brokenRides <= 0.5 ? 'ok' : 'warn', 'Поломки', `Сломанных аттракционов одновременно в среднем: ${round(base.brokenRides, 1)}`);

  // ---- other player styles against the base ----
  const pct = (a: number, b: number) => (b === 0 ? 0 : Math.round(((a - b) / Math.abs(b)) * 100));
  const vs = (s: Summary) => `прибыль ${round(s.lateProfit)}/мес (${pct(s.lateProfit, base.lateProfit) >= 0 ? '+' : ''}${pct(s.lateProfit, base.lateProfit)} %), грустных ${round(s.sad)} %, гостей ${round(s.visitorsPm)}/мес`;
  for (const s of sums) {
    const id = s.scenario.id;
    if (id === 'fee') {
      const gain = pct(s.lateProfit, base.lateProfit);
      const fewer = -pct(s.visitorsPm, base.visitorsPm);
      if (gain > 15 && fewer < 10) v('warn', 'Плата за вход', `Почти без минусов: ${vs(s)} — гости слишком легко её платят`);
      else if (gain < -20) v('warn', 'Плата за вход', `Невыгодна: ${vs(s)}`);
      else v('ok', 'Плата за вход', `Компромисс: ${vs(s)}`);
    } else if (id === 'ads') {
      // The base player advertises once everything is built; this one doesn't.
      const gain = pct(s.lateProfit, base.lateProfit);
      const fewer = -pct(s.visitorsPm, base.visitorsPm);
      if (fewer < 5) v('warn', 'Маркетинг', `Реклама почти не приводит гостей — без неё ${vs(s)}`);
      else if (gain > 30) v('warn', 'Маркетинг', `Реклама разоряет — без неё ${vs(s)}`);
      else if (gain < -30) v('warn', 'Маркетинг', `Реклама слишком выгодна — без неё ${vs(s)}`);
      else v('ok', 'Маркетинг', `Реклама — трата с отдачей: без неё ${vs(s)}`);
    } else if (id === 'pricey') {
      if (s.lateProfit >= base.lateProfit) v('warn', 'Цены', `Завышенные (×1,5) выгоднее честных: ${vs(s)} — гости слишком терпимы к ценам`);
      else v('ok', 'Цены', `Завышать невыгодно (×1,5): ${vs(s)}, отказы ${round(s.refusalShare)} %`);
    } else if (id === 'cheap') {
      if (s.lateProfit >= base.lateProfit) v('warn', 'Цены', `Заниженные (×0,7) выгоднее честных: ${vs(s)}`);
      else v('ok', 'Цены', `Занижать невыгодно (×0,7): ${vs(s)}`);
    } else if (id === 'nostaff') {
      if (s.lateProfit >= base.lateProfit * 0.95 && s.sad <= base.sad + 5) v('warn', 'Персонал', `Почти не нужен: без него ${vs(s)}`);
      else v('ok', 'Персонал', `Нужен: без него ${vs(s)}, мусора на гостя ${round(s.dirtPerGuest, 2)}, сломано ${round(s.brokenRides, 1)}`);
    } else if (id === 'noresearch') {
      const built = s.buildings.length;
      if (s.lateProfit >= base.lateProfit) v('warn', 'Исследования', `Не нужны: без них ${vs(s)} (зданий ${built} против ${base.buildings.length})`);
      else v('ok', 'Исследования', `Нужны: без них ${vs(s)} (зданий ${built} против ${base.buildings.length})`);
    }
  }
  return out;
}

export interface AuditOptions {
  months?: number;
  /** Runs of the base player (others run once). */
  runs?: number;
  /** Scenario ids to run (default: all). */
  only?: string[];
  /** Called before each run, for a progress line. */
  onRun?: (scenario: Scenario, run: number, of: number) => void;
}

export function runAudit(o: AuditOptions = {}): { sums: Summary[]; verdicts: Verdict[] } {
  const months = o.months ?? 36;
  const sums: Summary[] = [];
  for (const sc of SCENARIOS) {
    if (o.only && !o.only.includes(sc.id)) continue;
    const runs = sc.id === 'base' ? (o.runs ?? sc.runs) : sc.runs;
    const results: RunResult[] = [];
    for (let r = 0; r < runs; r++) {
      o.onRun?.(sc, r + 1, runs);
      results.push(runOnce(months, sc.opts));
    }
    sums.push(summarize(sc, months, results));
  }
  return { sums, verdicts: judge(sums) };
}

const ICON: Record<Level, string> = { ok: '✅', warn: '⚠️', bad: '❌' };

/** The full report as Markdown (docs/balance-audit.md). */
export function auditMarkdown(sums: Summary[], verdicts: Verdict[], date: string): string {
  const L: string[] = [];
  const n = (l: Level) => verdicts.filter((x) => x.level === l).length;
  const base = sums.find((s) => s.scenario.id === 'base');
  L.push('# Аудит баланса', '');
  L.push(`Сгенерировано \`npm run audit\` ${date}. Стенд гоняет настоящую симуляцию игры (src/game) без браузера: парк`);
  L.push('строит «разумный игрок» по списку `DEFAULT_PLAN` (src/dev/balance.ts). Пороги проверок — `LIMITS` в src/dev/audit.ts.');
  L.push('');
  L.push(`**Итог: ✅ ${n('ok')} · ⚠️ ${n('warn')} · ❌ ${n('bad')}** — ${sums.map((s) => `${s.scenario.title}: ${s.runs.length} прогон(а) × ${s.months} мес.`).join('; ')}.`);
  L.push('');
  const areas = [...new Set(verdicts.map((x) => x.area))];
  for (const a of areas) {
    L.push(`## ${a}`, '');
    const list = verdicts.filter((x) => x.area === a).sort((x, y) => ['bad', 'warn', 'ok'].indexOf(x.level) - ['bad', 'warn', 'ok'].indexOf(y.level));
    for (const x of list) L.push(`- ${ICON[x.level]} ${x.text}`);
    L.push('');
  }

  L.push('## Сценарии', '');
  const cols = sums.map((s) => s.scenario.title);
  L.push(`| | ${cols.join(' | ')} |`, `| --- | ${cols.map(() => '---:').join(' | ')} |`);
  const row = (label: string, f: (s: Summary) => string) => L.push(`| ${label} | ${sums.map(f).join(' | ')} |`);
  row('Первый месяц в плюсе', (s) => (s.firstProfitMonth === null ? '—' : String(s.firstProfitMonth)));
  row('Месяцев в минусе', (s) => String(round(s.negativeMonths, 1)));
  row('Прибыль/мес, последняя треть', (s) => String(round(s.lateProfit)));
  row('Деньги в конце', (s) => String(round(s.endMoney)));
  row('Кредит в конце', (s) => String(round(s.endLoan)));
  row('Гостей за месяц (поздно)', (s) => String(round(s.visitorsPm)));
  row('В хорошем настроении, %', (s) => String(round(s.happy)));
  row('Уходят грустными / без денег / по времени, %', (s) => `${round(s.sad)} / ${round(s.broke)} / ${round(s.time)}`);
  row('Тратит гость, $', (s) => String(round(s.avgSpent)));
  row('Пробыл в парке, с', (s) => String(round(s.avgStay)));
  row('Рейтинг в конце', (s) => String(round(s.rating)));
  row('Горки построены, мес.', (s) => (s.coasterMonth === null ? '—' : String(s.coasterMonth)));
  row('Всё исследовано, мес.', (s) => (s.researchDoneMonth === null ? '—' : String(s.researchDoneMonth)));
  row('Мусора на гостя', (s) => String(round(s.dirtPerGuest, 2)));
  row('Сломано одновременно', (s) => String(round(s.brokenRides, 1)));
  L.push('');

  if (base) {
    L.push('## Здания (обычный игрок)', '');
    L.push('Посещений и денег — в месяц с момента постройки; «доля» — от всех посещений парка.', '');
    L.push('| Здание | Построено, мес. | Посещений | Доля, % | Чистыми, $ | Окупаемость | Отказы из-за цены, % | Поломок |');
    L.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const b of base.buildings) {
      const ride = BUILDING_BY_ID.get(b.id)?.category === 'ride';
      const pay = SERVICES.has(b.id) ? 'услуга' : b.payback === null ? 'никогда' : `${round(b.payback)} мес.`;
      L.push(`| ${name(b.id)} | ${b.builtMonth} | ${round(b.visitsPm)} | ${round(b.visitShare, 1)} | ${round(b.netPm)} | ${pay} | ${round(b.refusalShare)} | ${ride ? round(b.breakdownsPm, 1) : '—'} |`);
    }
    L.push('');
    L.push('## На что жаловались уходящие (обычный игрок)', '');
    L.push('| Мысль | у грустных, % | у всех, % |', '| --- | ---: | ---: |');
    for (const c of base.complaints.slice(0, 12)) L.push(`| ${thoughtText(c.key)} | ${round(c.sadShare)} | ${round(c.allShare)} |`);
    L.push('');
    L.push('## По месяцам (обычный игрок, первый прогон)', '');
    L.push('| Мес. | Деньги | Прибыль | Гостей | Настроение, % | Рейтинг | Мусор | Сломано | Построено |');
    L.push('| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const r of base.runs[0].rows) {
      L.push(`| ${r.month} | ${r.money} | ${r.income - r.expense} | ${r.guests} | ${r.happy} | ${r.rating} | ${r.dirt} | ${r.broken} | ${r.built.map(name).join(', ')} |`);
    }
    L.push('');
  }
  return L.join('\n');
}
