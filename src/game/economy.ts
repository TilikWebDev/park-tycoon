/**
 * Park economy, tycoon style: a calendar, monthly reports of income and expenses, running costs, wages,
 * a bank loan with monthly interest and a park entrance fee. All amounts are whole coins.
 */

export type IncomeKind = 'entry' | 'rides' | 'food';
export type ExpenseKind = 'construction' | 'upkeep' | 'wages' | 'goods' | 'interest' | 'research';
export const INCOME_KINDS: IncomeKind[] = ['entry', 'rides', 'food'];
export const EXPENSE_KINDS: ExpenseKind[] = ['construction', 'upkeep', 'wages', 'goods', 'research', 'interest'];

/** Real seconds in one game month; running costs are charged every game day. */
export const MONTH_SECONDS = 120;
export const DAYS_PER_MONTH = 30;
export const DAY_SECONDS = MONTH_SECONDS / DAYS_PER_MONTH;
/** The first month of a new park is March (index 2), like the season opening. */
export const FIRST_MONTH = 2;

/** Wage of one worker per month. */
export const STAFF_WAGE = 40;

export const LOAN_STEP = 1000;
export const MAX_LOAN = 50_000;
/** A new park starts with this debt (the money it starts with). */
export const START_LOAN = 5_000;
/** Interest per month, share of the loan. */
export const INTEREST_RATE = 0.01;

export const MAX_ENTRANCE_FEE = 50;
export const MAX_PRICE = 50;
/**
 * When the park charges for entry, guests expect rides and shops to be cheaper — the more so the higher the fee
 * (3 % per coin, at most 40 %): an entrance fee is a choice between ticket money at the gate and inside, not a free
 * extra (it was a flat 15 %, and the balance audit showed a fee of 10 doubling the profit).
 */
export function feePriceExpectation(fee: number): number {
  return fee > 0 ? Math.max(0.6, 1 - 0.03 * fee) : 1;
}

export interface MonthReport {
  /** Months since the park opened (0 = first month). */
  month: number;
  income: Record<IncomeKind, number>;
  expense: Record<ExpenseKind, number>;
}

export function emptyReport(month: number): MonthReport {
  return {
    month,
    income: { entry: 0, rides: 0, food: 0 },
    expense: { construction: 0, upkeep: 0, wages: 0, goods: 0, interest: 0, research: 0 },
  };
}

export function totalIncome(r: MonthReport): number {
  return INCOME_KINDS.reduce((s, k) => s + (r.income[k] ?? 0), 0);
}

export function totalExpense(r: MonthReport): number {
  // Reports from older saves lack newer kinds (research).
  return EXPENSE_KINDS.reduce((s, k) => s + (r.expense[k] ?? 0), 0);
}

/** Above the fair price guests pay less and less often; at this many times the fair price — nobody. */
export const MAX_PRICE_RATIO = 1.5;

/**
 * Will a guest pay `price` for something whose fair price is `fair`? Up to the fair price — always; up to
 * MAX_PRICE_RATIO times it — less and less likely; above that — never. Free is always fine.
 * (Was "up to twice": a ride full of the few who still paid made overcharging by half more profitable than fair
 * prices — the balance audit showed +84 %. Now a little over fair can still pay off, overcharging doesn't.)
 */
export function willPay(price: number, fair: number, roll: number): boolean {
  if (price <= 0) return true;
  const ratio = price / Math.max(1, fair);
  return ratio <= 1 || roll < (MAX_PRICE_RATIO - ratio) / (MAX_PRICE_RATIO - 1);
}

/**
 * Visitors who come with this entrance fee, 0..1, for a park whose rides are worth `rideValue` (sum of their default
 * ticket prices): up to `comfortableFee` everyone, then fewer and fewer.
 */
export function feeTolerance(fee: number, rideValue: number): number {
  if (fee <= 0) return 1;
  return Math.max(0, Math.min(1, 1.4 - fee / (5 + rideValue * 0.6)));
}

/** The highest entrance fee that keeps every visitor (the finance window tells the player). */
export function comfortableFee(rideValue: number): number {
  return Math.floor(0.4 * (5 + rideValue * 0.6));
}
