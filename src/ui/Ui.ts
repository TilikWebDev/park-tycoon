import { BUILDING_BY_ID, BUILDINGS, MENU, NEEDS, type BuildingDef, type MenuId, type Rotation } from '../game/buildings';
import { BIN_COST, PATH_COST, QUEUE_COST } from '../game/config';
import {
  EXPENSE_KINDS,
  FIRST_MONTH,
  INCOME_KINDS,
  LOAN_STEP,
  MAX_ENTRANCE_FEE,
  MAX_LOAN,
  MAX_PRICE,
  STAFF_WAGE,
  totalExpense,
  totalIncome,
  type MonthReport,
} from '../game/economy';
import type { Simulation } from '../game/Simulation';
import { STAFF_KINDS, type Building, type StaffKind, type World } from '../game/World';
import { language, t } from '../i18n';
import { ageMonths, fairPrice, ratingLevel, rideRatings } from '../game/ratings';
import type { CameraRig } from '../render/CameraRig';
import { QUALITIES, type Quality } from '../render/ParkView';

const QUALITY_KEY = 'park-tycoon-quality';

/** 'pan', 'path', 'queue', 'bin', 'bulldoze' or a building id. */
export type Tool = string;

/** Actions the UI asks the input controller to do. */
export type Command = 'move' | 'rotateMove' | 'finishMove' | 'rotatePlacement';

type Point = { x: number; y: number };

const NEED_ICONS: Record<string, string> = { fun: '🎢', hunger: '🍔', thirst: '🥤', bladder: '🚻' };

const MENU_ICONS: Record<MenuId, string> = { rides: '🎠', food: '🍔', facilities: '🚻', decor: '🌳' };

/**
 * DOM overlay: HUD (money, guests, mood, rotate), bottom bar with build categories, a menu next to the tapped
 * building (stats, move, demolish; turning is only offered while moving), move controls (⟳ ✓ ✕) next to a lifted building, toasts.
 */
export class Ui {
  tool: Tool = 'pan';
  /** Rotation for the next building placed with the build tool. */
  placeRot: Rotation = 0;

  private readonly commands = new Set<(cmd: Command, b?: Building) => void>();
  private readonly moveCtrl: HTMLElement;
  private readonly moveHint: HTMLElement;
  private readonly holdRing: HTMLElement;

  private readonly listeners = new Set<(tool: Tool) => void>();
  private readonly toolButtons = new Map<Tool, HTMLButtonElement>();
  private readonly menuButtons = new Map<MenuId, HTMLButtonElement>();
  private readonly cards = new Map<string, HTMLButtonElement>();
  private readonly fmt = new Intl.NumberFormat(language);
  private readonly money: HTMLElement;
  private readonly date: HTMLElement;
  private readonly finance: HTMLElement;
  private readonly finCells = new Map<string, HTMLElement>();
  private readonly staffPanel: HTMLElement;
  private readonly staffCells = new Map<string, HTMLElement>();
  private readonly guests: HTMLElement;
  private readonly mood: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly menu: HTMLElement;
  private readonly selected: HTMLElement;
  private readonly toastEl: HTMLElement;
  private openMenu: MenuId | null = null;
  private toastTimer = 0;
  private shown: Building | null = null;

  constructor(
    root: HTMLElement,
    private readonly world: World,
    private readonly sim: Simulation,
    rig: CameraRig,
    private readonly anchorOf: (b: Building) => Point,
    onReset: () => void,
    setQuality: (q: Quality) => void,
  ) {
    root.innerHTML = '';
    const hud = el('div', 'hud');
    this.money = this.hudItem(hud, '💰', t('money'));
    this.money.parentElement!.classList.add('clickable');
    this.money.parentElement!.addEventListener('click', () => this.toggleFinance());
    this.guests = this.hudItem(hud, '👥', t('guests'));
    this.mood = this.hudItem(hud, '😊', t('mood'));
    this.date = this.hudItem(hud, '📅', '');
    const finBtn = hudButton('💼', t('finance'));
    finBtn.addEventListener('click', () => this.toggleFinance());
    const staffBtn = hudButton('👷', t('staff'));
    staffBtn.addEventListener('click', () => this.toggleStaff());
    hud.append(finBtn, staffBtn, el('div', 'hud-spacer'));
    const rotate = el('button', 'hud-btn rotate', '⟳');
    rotate.title = t('rotate');
    rotate.addEventListener('click', () => rig.rotateStep(1));
    // TEMP: development reset; remove before release (see PROGRESS.md).
    const reset = hudButton('🗑️', t('reset'), 'reset');
    reset.title = t('reset');
    reset.addEventListener('click', () => confirm(t('reset.confirm')) && onReset());
    let quality = (localStorage.getItem(QUALITY_KEY) as Quality) || 'medium';
    if (!QUALITIES.includes(quality)) quality = 'medium';
    const qualityBtn = hudButton('🎨', '', 'quality');
    const showQuality = () => {
      qualityBtn.querySelector('.label')!.textContent = t(`quality.${quality}`);
      qualityBtn.title = `${t('quality')}: ${t(`quality.${quality}`)}`;
    };
    qualityBtn.addEventListener('click', () => {
      quality = QUALITIES[(QUALITIES.indexOf(quality) + 1) % QUALITIES.length];
      localStorage.setItem(QUALITY_KEY, quality);
      setQuality(quality);
      showQuality();
    });
    showQuality();
    setQuality(quality);
    hud.append(qualityBtn, rotate, reset);

    this.hint = el('div', 'notices');
    this.panel = el('div', 'ctx');
    this.panel.hidden = true;
    this.menu = el('div', 'menu');
    this.menu.hidden = true;
    this.selected = el('div', 'selected');
    this.selected.hidden = true;
    this.toastEl = el('div', 'toast');
    this.toastEl.style.opacity = '0';

    this.moveCtrl = el('div', 'move-ctrl');
    this.moveCtrl.hidden = true;
    this.moveHint = el('div', 'move-hint', t('move.hint'));
    const turn = el('button', 'round turn', '⟳');
    turn.title = t('turn.building');
    turn.addEventListener('click', () => this.emit('rotateMove'));
    const buttons = el('div', 'move-buttons');
    buttons.append(turn);
    this.moveCtrl.append(this.moveHint, buttons);

    // Ring that fills while a building is held, like the arrow meter in farm games.
    this.holdRing = el('div', 'hold-ring');
    this.holdRing.innerHTML = '<svg viewBox="0 0 48 48"><circle class="bg" cx="24" cy="24" r="19"/><circle class="fg" cx="24" cy="24" r="19"/></svg><span>✥</span>';
    this.holdRing.hidden = true;

    this.finance = this.buildFinance();
    this.staffPanel = this.buildStaff();
    this.staffPanel.hidden = true;
    this.finance.hidden = true;

    root.append(hud, this.hint, this.panel, this.finance, this.staffPanel, this.moveCtrl, this.holdRing, this.menu, this.selected, this.toastEl, this.buildBar());
    this.setTool('pan');
    this.refresh();
    setInterval(() => this.refresh(), 250);
  }

  onToolChange(fn: (tool: Tool) => void): void {
    this.listeners.add(fn);
  }

  onCommand(fn: (cmd: Command, b?: Building) => void): void {
    this.commands.add(fn);
  }

  private emit(cmd: Command, b?: Building): void {
    for (const fn of this.commands) fn(cmd, b);
  }

  /** Turns the building about to be placed by 90°. */
  rotatePlacement(): void {
    this.placeRot = ((this.placeRot + 1) % 4) as Rotation;
    this.emit('rotatePlacement');
  }

  /** Shows/hides ⟳ next to the selected building; `ok` = it fits where it is drawn now. */
  setMoveState(active: boolean, ok: boolean): void {
    this.moveCtrl.hidden = !active;
    this.moveHint.textContent = ok ? t('move.hint') : t('move.bad');
    this.moveCtrl.classList.toggle('bad', !ok);
    if (active) {
      this.hidePanel();
      this.toggleMenu(null);
    }
  }

  showHoldRing(x: number, y: number, ms: number): void {
    const r = this.holdRing;
    r.hidden = false;
    r.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -130%)`;
    r.style.setProperty('--hold', `${ms}ms`);
    r.classList.remove('run');
    void r.offsetWidth; // restart the CSS animation
    r.classList.add('run');
  }

  hideHoldRing(): void {
    this.holdRing.hidden = true;
    this.holdRing.classList.remove('run');
  }

  /** Per frame: keeps the building menu and move controls next to their building as the camera moves. */
  frame(moveAnchor: Point | null): void {
    if (moveAnchor) place(this.moveCtrl, moveAnchor);
    if (this.shown) place(this.panel, this.anchorOf(this.shown));
  }

  setTool(tool: Tool): void {
    this.tool = tool;
    for (const [id, b] of this.toolButtons) b.classList.toggle('active', id === tool);
    for (const [id, c] of this.cards) c.classList.toggle('active', id === tool);
    if (tool !== 'pan') this.hidePanel();
    this.renderSelected();
    this.syncMenuButtons();
    for (const fn of this.listeners) fn(tool);
  }

  toast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toastEl.style.opacity = '0'), 1800);
  }

  showBuilding(b: Building): void {
    this.shown = b;
    this.panel.hidden = false;
    this.toggleMenu(null);
    this.renderPanel();
    place(this.panel, this.anchorOf(b));
  }

  hidePanel(): void {
    this.shown = null;
    this.panelKey = '';
    this.panel.hidden = true;
  }

  /** Price with − / + buttons; guests compare it with the fair price (the building's default). */
  private priceRow(b: Building): HTMLElement {
    const r = el('div', 'panel-row price-row');
    const minus = el('button', 'step', '−');
    const plus = el('button', 'step', '+');
    const value = el('b', '', this.price(b.price));
    const set = (p: number) => {
      b.price = Math.max(0, Math.min(MAX_PRICE, p));
      this.renderPanel();
    };
    minus.addEventListener('click', () => set(b.price - 1));
    plus.addEventListener('click', () => set(b.price + 1));
    const ctrl = el('span', 'stepper');
    ctrl.append(minus, value, plus);
    r.append(el('span', '', t('panel.price')), ctrl);
    return r;
  }

  // ---------- finance ----------

  private toggleFinance(): void {
    this.finance.hidden = !this.finance.hidden;
    if (!this.finance.hidden) {
      this.staffPanel.hidden = true;
      this.hidePanel();
      this.toggleMenu(null);
      this.refreshFinance();
    }
  }

  // ---------- staff ----------

  private toggleStaff(): void {
    this.staffPanel.hidden = !this.staffPanel.hidden;
    if (!this.staffPanel.hidden) {
      this.finance.hidden = true;
      this.hidePanel();
      this.toggleMenu(null);
      this.refreshStaff();
    }
  }

  /** Hire / fire staff and see how clean the park is. Built once, numbers refreshed. */
  private buildStaff(): HTMLElement {
    const f = el('div', 'finance');
    const head = el('div', 'panel-head', `👷 ${t('staff')}`);
    const close = el('button', 'panel-close', '✕');
    close.addEventListener('click', () => (this.staffPanel.hidden = true));
    head.append(close);
    f.append(head);
    for (const kind of STAFF_KINDS) {
      const block = el('div', 'fin-block');
      const count = el('b');
      this.staffCells.set(kind, count);
      const minus = el('button', 'step', '−');
      const plus = el('button', 'step', '+');
      const set = (k: StaffKind, n: number) => {
        this.world.hired[k] = Math.max(0, Math.min(50, n));
        this.refreshStaff();
      };
      minus.addEventListener('click', () => set(kind, this.world.hired[kind] - 1));
      plus.addEventListener('click', () => set(kind, this.world.hired[kind] + 1));
      const stepper = el('span', 'stepper');
      stepper.append(minus, count, plus);
      const row = el('div', 'fin-row');
      row.append(el('span', '', `${t(`staff.${kind}`)}`), stepper);
      block.append(row, el('div', 'fin-hint', `${t(`staff.${kind}.hint`)} · ${this.price(STAFF_WAGE)}${t('perMonth')}`));
      f.append(block);
    }
    const dirt = el('div', 'fin-block');
    for (const key of ['litter', 'vomit', 'fullBins']) {
      const row = el('div', 'fin-row');
      const v = el('b');
      this.staffCells.set(key, v);
      row.append(el('span', '', t(`dirt.${key}`)), v);
      dirt.append(row);
    }
    f.append(dirt);
    return f;
  }

  private refreshStaff(): void {
    for (const kind of STAFF_KINDS) this.staffCells.get(kind)!.textContent = String(this.world.hired[kind]);
    const d = this.world.dirtStats();
    this.staffCells.get('litter')!.textContent = this.fmt.format(d.litter);
    this.staffCells.get('vomit')!.textContent = this.fmt.format(d.vomit);
    this.staffCells.get('fullBins')!.textContent = `${d.fullBins} / ${d.bins}`;
  }

  /** Built once; refresh only updates numbers, so buttons stay clickable. */
  private buildFinance(): HTMLElement {
    const f = el('div', 'finance');
    const head = el('div', 'panel-head', `💼 ${t('finance')}`);
    const close = el('button', 'panel-close', '✕');
    close.addEventListener('click', () => (this.finance.hidden = true));
    head.append(close);
    f.append(head);

    const table = el('table', 'fin-table');
    const tr = (label: string, key: string, cls = '') => {
      const r = el('tr', cls);
      const a = el('td', '', label);
      const now = el('td', 'num');
      const prev = el('td', 'num');
      this.finCells.set(`${key}:now`, now);
      this.finCells.set(`${key}:prev`, prev);
      r.append(a, now, prev);
      table.append(r);
    };
    const header = el('tr', 'fin-head');
    header.append(el('td'), el('td', 'num', t('fin.thisMonth')), el('td', 'num', t('fin.lastMonth')));
    table.append(header);
    const section = (label: string) => {
      const r = el('tr', 'fin-section');
      const c = el('td', '', label);
      c.colSpan = 3;
      r.append(c);
      table.append(r);
    };
    section(t('fin.income'));
    for (const k of INCOME_KINDS) tr(t(`fin.${k}`), `i.${k}`);
    section(t('fin.expense'));
    for (const k of EXPENSE_KINDS) tr(t(`fin.${k}`), `e.${k}`);
    tr(t('fin.profit'), 'profit', 'fin-total');
    f.append(table);

    const loan = el('div', 'fin-block');
    const loanValue = el('b');
    this.finCells.set('loan', loanValue);
    const repay = el('button', 'fin-btn', `− ${this.fmt.format(LOAN_STEP)} ${t('fin.repay')}`);
    const borrow = el('button', 'fin-btn', `+ ${this.fmt.format(LOAN_STEP)} ${t('fin.borrow')}`);
    repay.addEventListener('click', () => this.world.repay() && this.refreshFinance());
    borrow.addEventListener('click', () => this.world.borrow() && this.refreshFinance());
    const loanRow = el('div', 'fin-row');
    loanRow.append(el('span', '', t('fin.loan')), loanValue);
    const loanBtns = el('div', 'fin-row');
    loanBtns.append(repay, borrow);
    loan.append(loanRow, loanBtns, el('div', 'fin-hint', t('fin.loanHint')));
    f.append(loan);

    const fee = el('div', 'fin-block');
    const feeValue = el('b');
    this.finCells.set('fee', feeValue);
    const minus = el('button', 'step', '−');
    const plus = el('button', 'step', '+');
    const setFee = (v: number) => {
      this.world.entranceFee = Math.max(0, Math.min(MAX_ENTRANCE_FEE, v));
      this.refreshFinance();
    };
    minus.addEventListener('click', () => setFee(this.world.entranceFee - 1));
    plus.addEventListener('click', () => setFee(this.world.entranceFee + 1));
    const stepper = el('span', 'stepper');
    stepper.append(minus, feeValue, plus);
    const feeRow = el('div', 'fin-row');
    feeRow.append(el('span', '', t('fin.fee')), stepper);
    fee.append(feeRow, el('div', 'fin-hint', t('fin.feeHint')));
    f.append(fee);
    return f;
  }

  private refreshFinance(): void {
    const reports = this.world.reports;
    const now = reports[reports.length - 1];
    const prev: MonthReport | undefined = reports[reports.length - 2];
    const put = (key: string, v: number | undefined, sign = 1) => {
      const c = this.finCells.get(key)!;
      c.textContent = v === undefined ? '—' : this.fmt.format(v * sign || 0); // no "-0"
      c.classList.toggle('neg', v !== undefined && v * sign < 0);
    };
    for (const k of INCOME_KINDS) {
      put(`i.${k}:now`, now.income[k]);
      put(`i.${k}:prev`, prev?.income[k]);
    }
    for (const k of EXPENSE_KINDS) {
      put(`e.${k}:now`, now.expense[k], -1);
      put(`e.${k}:prev`, prev?.expense[k], -1);
    }
    put('profit:now', totalIncome(now) - totalExpense(now));
    put('profit:prev', prev && totalIncome(prev) - totalExpense(prev));
    this.finCells.get('loan')!.textContent = `${this.fmt.format(this.world.loan)} / ${this.fmt.format(MAX_LOAN)}`;
    this.finCells.get('fee')!.textContent = this.world.entranceFee ? this.price(this.world.entranceFee) : t('free');
  }

  private hudItem(hud: HTMLElement, icon: string, title: string): HTMLElement {
    const item = el('div', 'hud-item');
    item.title = title;
    const value = el('span');
    item.append(el('span', '', icon), value);
    hud.append(item);
    return value;
  }

  // ---------- bottom bar and build menu ----------

  private buildBar(): HTMLElement {
    const bar = el('div', 'toolbar');
    bar.append(
      this.toolButton('pan', '✋', t('tool.pan')),
      this.toolButton('path', '🟫', t('tool.path'), this.price(PATH_COST)),
      this.toolButton('queue', '🚧', t('tool.queue'), this.price(QUEUE_COST)),
      el('div', 'bar-sep'),
    );
    for (const id of Object.keys(MENU) as MenuId[]) {
      const b = el('button', 'tool menu-btn');
      b.append(el('span', 'icon', MENU_ICONS[id]), el('span', 'name', t(`menu.${id}`)));
      b.addEventListener('click', () => this.toggleMenu(this.openMenu === id ? null : id));
      this.menuButtons.set(id, b);
      bar.append(b);
    }
    bar.append(el('div', 'bar-sep'), this.toolButton('bulldoze', '🧨', t('tool.bulldoze')));
    return bar;
  }

  private toolButton(id: Tool, icon: string, name: string, cost = ''): HTMLButtonElement {
    const b = el('button', 'tool');
    b.title = name;
    b.append(el('span', 'icon', icon), el('span', 'name', name));
    if (cost) b.append(el('span', 'cost', cost));
    b.addEventListener('click', () => {
      this.toggleMenu(null);
      this.setTool(this.tool === id && id !== 'pan' ? 'pan' : id);
    });
    this.toolButtons.set(id, b);
    return b;
  }

  private toggleMenu(id: MenuId | null): void {
    this.openMenu = id;
    this.menu.hidden = !id;
    if (id) {
      this.hidePanel();
      this.renderMenu(id);
    }
    this.syncMenuButtons();
  }

  private syncMenuButtons(): void {
    const toolMenu = BUILDING_BY_ID.get(this.tool)?.menu;
    for (const [id, b] of this.menuButtons) b.classList.toggle('active', id === this.openMenu || id === toolMenu);
  }

  private renderMenu(id: MenuId): void {
    this.menu.innerHTML = '';
    this.cards.clear();
    const head = el('div', 'menu-head', `${MENU_ICONS[id]} ${t(`menu.${id}`)}`);
    const close = el('button', 'menu-close', '✕');
    close.addEventListener('click', () => this.toggleMenu(null));
    head.append(close);
    this.menu.append(head);
    for (const sub of MENU[id]) {
      const defs = BUILDINGS.filter((d) => d.menu === id && d.sub === sub);
      if (!defs.length) continue;
      this.menu.append(el('div', 'menu-sub', t(`sub.${sub}`)));
      const grid = el('div', 'menu-grid');
      for (const d of defs) grid.append(this.card(d));
      // Path items (bins) are not buildings but live in the same menu.
      if (sub === 'facilities') grid.append(this.pathItemCard('bin', '🗑️', t('b.bin'), BIN_COST));
      this.menu.append(grid);
    }
    this.refreshAffordability();
  }

  private pathItemCard(id: Tool, icon: string, name: string, cost: number): HTMLButtonElement {
    const c = el('button', 'card');
    c.classList.toggle('active', this.tool === id);
    c.append(el('span', 'icon', icon), el('span', 'name', name));
    const meta = el('span', 'meta');
    meta.append(el('span', 'cost', this.price(cost)), el('span', 'size', t('onPath')));
    c.append(meta);
    c.addEventListener('click', () => {
      this.setTool(id);
      this.toggleMenu(null);
    });
    this.cards.set(id, c);
    return c;
  }

  private card(d: BuildingDef): HTMLButtonElement {
    const c = el('button', 'card');
    c.classList.toggle('active', this.tool === d.id);
    c.append(el('span', 'icon', d.icon), el('span', 'name', t(`b.${d.id}`)));
    const meta = el('span', 'meta');
    meta.append(el('span', 'cost', this.price(d.cost)), el('span', 'size', `${d.w}×${d.h}`));
    c.append(meta);
    c.addEventListener('click', () => {
      this.setTool(d.id);
      this.toggleMenu(null);
    });
    this.cards.set(d.id, c);
    return c;
  }

  /** Chip above the bar with the building being placed and a cancel button. */
  private renderSelected(): void {
    const d = BUILDING_BY_ID.get(this.tool);
    this.selected.hidden = !d;
    if (!d) return;
    this.selected.innerHTML = '';
    const info = el('div', 'selected-info');
    info.append(el('b', '', `${d.icon} ${t(`b.${d.id}`)}`), el('span', 'cost', ` ${this.price(d.cost)} · ${d.w}×${d.h}`));
    const hint = el('div', 'selected-hint', t('selected.hint'));
    const cancel = el('button', 'selected-cancel', `✕ ${t('cancel')}`);
    cancel.addEventListener('click', () => this.setTool('pan'));
    const text = el('div');
    text.append(info, hint);
    const turn = el('button', 'selected-turn', '⟳');
    turn.title = t('turn.building');
    turn.addEventListener('click', () => this.rotatePlacement());
    this.selected.append(text, turn, cancel);
  }

  private price(n: number): string {
    return `${this.fmt.format(n)} 💰`;
  }

  private refreshAffordability(): void {
    for (const [id, c] of this.cards) c.classList.toggle('expensive', (BUILDING_BY_ID.get(id)?.cost ?? 0) > this.world.money);
  }

  // ---------- periodic refresh ----------

  private refresh(): void {
    this.money.textContent = this.fmt.format(this.world.money);
    this.money.parentElement!.classList.toggle('negative', this.world.money < 0);
    const m = this.world.month + FIRST_MONTH;
    this.date.textContent = `${this.world.dayOfMonth} ${t(`month.${m % 12}`)} · ${t('year')} ${Math.floor(m / 12) + 1}`;
    if (!this.finance.hidden) this.refreshFinance();
    if (!this.staffPanel.hidden) this.refreshStaff();
    this.guests.textContent = this.fmt.format(this.sim.guests.length);
    this.mood.textContent = this.sim.guests.length ? `${Math.round(this.sim.averageHappiness())}%` : '—';
    this.refreshAffordability();

    const hasRide = [...this.world.buildings.values()].some((b) => b.def.category === 'ride');
    // Notifications: a list at the bottom right, one card per problem, shown while it keeps happening.
    const recent = (at: number, s = 8) => this.sim.time - at < s;
    const notes: [string, string][] = NEEDS.filter((n) => recent(this.sim.lastComplaint[n])).map((n) => [NEED_ICONS[n], t(`warn.${n}`)]);
    if (recent(this.sim.lastTooExpensive)) notes.push(['💸', t('warn.price')]);
    if (recent(this.sim.lastNoRideForMe)) notes.push(['🤷', t('warn.noRideForMe')]);
    if (recent(this.sim.lastSick, 6)) notes.push(['🤢', t('warn.sick')]);
    if (recent(this.sim.lastQueueFull)) notes.push(['🚧', t('warn.queueFull')]);
    if (recent(this.sim.lastDirty, 6)) notes.push(['🗑️', t('warn.dirty')]);
    if (recent(this.sim.lastFeeTooHigh)) notes.push(['🎟️', t('warn.fee')]);
    if (!hasRide) notes.unshift(['💡', t('hint.start')]);
    this.renderNotices(notes);

    if (this.shown) {
      if (!this.world.buildings.has(this.shown.id)) this.hidePanel();
      else this.renderPanel();
    }
  }

  private noticesKey = '';

  /** Rebuilds the list only when it changes, so cards don't flicker. */
  private renderNotices(notes: [string, string][]): void {
    const key = notes.map((n) => n[1]).join('|');
    if (key === this.noticesKey) return;
    this.noticesKey = key;
    this.hint.innerHTML = '';
    for (const [icon, text] of notes) {
      const n = el('div', 'notice');
      n.append(el('span', 'notice-icon', icon), el('span', '', text));
      this.hint.append(n);
    }
    this.hint.hidden = !notes.length;
  }

  private panelKey = '';

  private renderPanel(): void {
    const b = this.shown;
    if (!b) return;
    const d = b.def;
    // Rebuild only when something shown changed, so a click isn't lost on a replaced button.
    const r = rideRatings(this.world, b);
    const key = [
      b.id, b.phase, b.slots.filter(Boolean).length, b.visits, b.revenue, this.world.hasEntrance(b), b.price, b.refusals,
      b.tested, r?.excitement, fairPrice(this.world, b), Math.floor(ageMonths(this.world, b)), b.queue.length,
      this.world.hasExit(b), this.sim.queuePlaces(b),
    ].join('|');
    if (key === this.panelKey && this.panel.childElementCount) return;
    this.panelKey = key;
    this.panel.innerHTML = '';
    const head = el('div', 'panel-head', `${d.icon} ${t(`b.${d.id}`)}`);
    const close = el('button', 'panel-close', '✕');
    close.addEventListener('click', () => this.hidePanel());
    head.append(close);
    this.panel.append(head);
    const row = (label: string, value: string) => {
      const r = el('div', 'panel-row');
      r.append(el('span', '', label), el('b', '', value));
      this.panel.append(r);
    };
    if (d.category !== 'decor') {
      const occupied = b.slots.filter((id) => id).length;
      if (d.category === 'ride') row(t('panel.status'), t(`status.${b.phase}`));
      if (r) {
        if (!b.tested) this.panel.append(el('div', 'ctx-note', t('rating.untested')));
        else {
          const bar = (label: string, v: number) => {
            const line = el('div', 'panel-row rating');
            const meter = el('span', 'meter');
            const fill = el('i', `lvl-${ratingLevel(v)}`);
            fill.style.width = `${Math.min(100, v * 10)}%`;
            meter.append(fill);
            line.append(el('span', '', label), meter, el('b', '', `${v.toFixed(2)} · ${t(`rating.${ratingLevel(v)}`)}`));
            this.panel.append(line);
          };
          bar(t('rating.excitement'), r.excitement);
          bar(t('rating.intensity'), r.intensity);
          bar(t('rating.nausea'), r.nausea);
        }
      }
      row(t('panel.load'), `${occupied} / ${d.capacity}`);
      row(t('panel.queue'), `${b.queue.length} / ${this.sim.queuePlaces(b)}`);
      if (d.price || d.category !== 'facility') this.panel.append(this.priceRow(b));
      else row(t('panel.price'), t('free'));
      if (r && b.tested) row(t('panel.fair'), this.price(fairPrice(this.world, b)));
      if (r) row(t('panel.age'), `${Math.floor(ageMonths(this.world, b))} ${t('months')}`);
      const upkeep = d.upkeep + d.staff * STAFF_WAGE;
      row(t('panel.upkeep'), `${this.price(upkeep)}${t('perMonth')}`);
      if (b.refusals) row(t('panel.refusals'), this.fmt.format(b.refusals));
      row(t('panel.visits'), this.fmt.format(b.visits));
      row(t('panel.revenue'), this.price(b.revenue));
    }
    if (d.entrance && !this.world.hasEntrance(b)) this.panel.append(el('div', 'ctx-warn', `⚠️ ${t('warn.noEntrance')}`));
    if (d.exit && !this.world.hasExit(b)) this.panel.append(el('div', 'ctx-warn', `⚠️ ${t('warn.noExit')}`));
    const actions = el('div', 'ctx-actions');
    const action = (icon: string, label: string, cls: string, fn: () => void) => {
      const a = el('button', `ctx-btn ${cls}`);
      a.append(el('span', 'icon', icon), el('span', '', label));
      a.addEventListener('click', fn);
      actions.append(a);
    };
    action('✥', t('ctx.move'), 'move', () => this.emit('move', b));
    action('🧨', t('panel.demolish'), 'demolish', () => {
      this.world.bulldoze(b.x, b.y);
      this.hidePanel();
    });
    this.panel.append(actions);
  }
}

/** Puts a floating element above a screen point, kept inside the window. */
function place(e: HTMLElement, p: Point): void {
  const w = e.offsetWidth;
  const h = e.offsetHeight;
  const x = Math.min(Math.max(p.x - w / 2, 8), window.innerWidth - w - 8);
  const y = Math.min(Math.max(p.y - h - 12, 52), window.innerHeight - h - 90);
  e.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

/** HUD button: icon + label; the label hides on narrow screens (title keeps it as a tooltip). */
function hudButton(icon: string, label: string, cls = ''): HTMLButtonElement {
  const b = el('button', `hud-btn ${cls}`);
  b.title = label;
  b.append(el('span', '', icon), el('span', 'label', label));
  return b;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
