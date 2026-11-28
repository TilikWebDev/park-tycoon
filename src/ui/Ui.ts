import { current as currentResearch, FUNDING_COST, isUnlocked, monthsLeft, progress as researchProgress, type Funding } from '../game/research';
import { BUILDING_BY_ID, BUILDINGS, footprint, MENU, NEEDS, type BuildingDef, type MenuId, type Rotation } from '../game/buildings';
import { BENCH_COST, BIN_COST, LAMP_COST, PATH_COST, QUEUE_COST } from '../game/config';
import { DARK, darkness, dayPart } from '../game/daynight';
import {
  DAY_SECONDS,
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
import type { Emote, Guest, Simulation } from '../game/Simulation';
import { needsQueue, STAFF_KINDS, type Building, type StaffKind, type World } from '../game/World';
import { language, t } from '../i18n';
import { needsInspection } from '../game/maintenance';
import { RATING_MAX, RATING_PART_MIN, RATING_PARTS } from '../game/parkRating';
import { ageMonths, fairPrice, ratingLevel, rideRatings } from '../game/ratings';
import type { CameraRig } from '../render/CameraRig';


/** 'pan', 'path', 'queue', 'bin', 'seat' (bench on a path), 'light' (lamp on a path), 'bulldoze' or a building id. */
export type Tool = string;

/** Actions the UI asks the input controller to do. */
export type Command = 'move' | 'rotateMove' | 'finishMove' | 'rotatePlacement';

type Point = { x: number; y: number };

const NEED_ICONS: Record<string, string> = { fun: '🎢', hunger: '🍔', thirst: '🥤', bladder: '🚻', rest: '🪑' };

/** Notice kinds; each has help texts `help.<id>.why` / `help.<id>.do` (steps separated by \n). */
type NoticeId =
  | 'start' | 'fun' | 'hunger' | 'thirst' | 'bladder' | 'rest' | 'price' | 'noRideForMe' | 'sick' | 'queueFull' | 'dirty' | 'fee'
  | 'broken' | 'brokenQueue' | 'needQueue' | 'lowRating' | 'dark' | 'lost' | 'noCash' | 'cutOff' | 'wet';
type Notice = [NoticeId, string, string];

const MENU_ICONS: Record<MenuId, string> = { paths: '🛤️', rides: '🎠', food: '🍔', facilities: '🚻', decor: '🌳' };

/** Things built on path cells (not buildings): the "Paths" menu. */
const PATH_ITEMS: { id: Tool; icon: string; cost: number; hint: 'drag' | 'onPath' }[] = [
  { id: 'path', icon: '🟫', cost: PATH_COST, hint: 'drag' },
  { id: 'queue', icon: '🚧', cost: QUEUE_COST, hint: 'drag' },
  { id: 'bin', icon: '🗑️', cost: BIN_COST, hint: 'onPath' },
  { id: 'seat', icon: '🪑', cost: BENCH_COST, hint: 'onPath' },
  { id: 'light', icon: '💡', cost: LAMP_COST, hint: 'onPath' },
];
const PATH_ITEM_NAME: Record<string, 'tool.path' | 'tool.queue' | 'b.bin' | 'b.bench' | 'b.lamp'> = {
  path: 'tool.path', queue: 'tool.queue', bin: 'b.bin', seat: 'b.bench', light: 'b.lamp',
};

/**
 * DOM overlay: HUD (money, guests, mood, rotate), bottom bar with build categories, a menu next to the tapped
 * building (stats, move, demolish; turning is only offered while moving), move controls (⟳ ✓ ✕) next to a lifted building, toasts.
 */
export class Ui {
  tool: Tool = 'pan';
  /** Rotation for the next building placed with the build tool. */
  placeRot: Rotation = 0;
  /** The player turned the building being placed (⟳ / R): don't auto-turn it towards the paths any more. */
  manualRot = false;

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
  private readonly helpPanel: HTMLElement;
  private readonly parkPanel: HTMLElement;
  private readonly settings: HTMLElement;
  private readonly guestPanel: HTMLElement;
  private readonly guestBody: HTMLElement;
  private readonly guestTitle: HTMLElement;
  private readonly followBtn: HTMLButtonElement;
  /** Guest shown in the guest window, and whether the camera follows them. */
  private guestId: number | null = null;
  private following = false;
  private guestListener: (id: number | null, follow: boolean) => void = () => {};
  private readonly parkCells = new Map<string, HTMLElement>();
  private readonly rating: HTMLElement;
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
    private readonly rig: CameraRig,
    private readonly anchorOf: (b: Building) => Point,
    onReset: () => void,
  ) {
    root.innerHTML = '';
    // Top bar: one compact pill with the park's numbers, then square icon buttons (finance, staff, settings).
    const hud = el('div', 'hud');
    const stats = el('div', 'hud-stats');
    hud.append(stats);
    this.money = this.hudItem(stats, '💰', t('money'));
    this.money.parentElement!.classList.add('clickable');
    this.money.parentElement!.addEventListener('click', () => this.toggleFinance());
    this.guests = this.hudItem(stats, '👥', t('guests'));
    this.mood = this.hudItem(stats, '😊', t('mood'));
    this.rating = this.hudItem(stats, '⭐', t('rating'));
    this.rating.parentElement!.classList.add('clickable');
    this.rating.parentElement!.addEventListener('click', () => this.toggleParkWindow());
    this.date = this.hudItem(stats, '📅', '');
    this.date.parentElement!.classList.add('hud-date');
    // Finance opens from the money in the pill (like the park window from the rating) — no separate button.
    const staffBtn = hudButton('👷', t('staff'));
    staffBtn.addEventListener('click', () => this.toggleStaff());
    const settingsBtn = hudButton('⚙️', t('settings'));
    hud.append(el('div', 'hud-spacer'), staffBtn, settingsBtn);

    // Settings popover under the gear: picture quality and (TEMP) reset.
    const settings = el('div', 'settings');
    settings.hidden = true;
    this.settings = settings;
    settingsBtn.addEventListener('click', () => (settings.hidden = !settings.hidden));
    // TEMP: development reset; remove before release (see PROGRESS.md).
    const reset = el('button', 'help-btn danger');
    reset.append(el('span', 'icon', '🗑️'), el('span', '', t('reset')));
    reset.addEventListener('click', () => confirm(t('reset.confirm')) && onReset());
    settings.append(reset);
    hud.append(settings);

    // Map control: turn the view by 45°.
    const rotate = el('button', 'map-btn', '🔄');
    rotate.title = t('rotate');
    rotate.addEventListener('click', () => rig.rotateStep(1));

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
    const turn = el('button', 'round turn', '🔄');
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
    this.helpPanel = el('div', 'finance help');
    this.helpPanel.hidden = true;
    this.parkPanel = this.buildParkWindow();
    this.parkPanel.hidden = true;
    this.guestPanel = el('div', 'finance guest-win');
    this.guestPanel.hidden = true;
    this.guestTitle = el('span');
    this.guestBody = el('div');
    this.followBtn = el('button', 'help-btn');
    {
      const head = el('div', 'panel-head');
      const close = el('button', 'panel-close', '✕');
      close.addEventListener('click', () => this.hideGuest());
      head.append(this.guestTitle, close);
      this.followBtn.addEventListener('click', () => {
        this.following = !this.following;
        this.syncGuestView();
      });
      const actions = el('div', 'help-actions');
      actions.append(this.followBtn);
      this.guestPanel.append(head, this.guestBody, actions);
    }

    root.append(hud, rotate, this.hint, this.panel, this.finance, this.staffPanel, this.helpPanel, this.parkPanel, this.guestPanel, this.moveCtrl, this.holdRing, this.menu, this.selected, this.toastEl, this.buildBar());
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
    this.manualRot = true;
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
    if (tool !== this.tool) this.manualRot = false;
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
    this.hideGuest();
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
      // "Turned away" counts refusals at the current price.
      b.refusals = 0;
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
    this.settings.hidden = true;
    if (!this.finance.hidden) {
      this.staffPanel.hidden = true;
      this.helpPanel.hidden = true;
      this.hidePanel();
      this.toggleMenu(null);
      this.refreshFinance();
    }
  }

  // ---------- guest window: what a guest is doing, needs, thoughts, visits ----------

  /** The view marks the selected guest and can follow them with the camera. */
  onGuestSelection(fn: (id: number | null, follow: boolean) => void): void {
    this.guestListener = fn;
  }

  showGuest(g: Guest): void {
    this.closeWindows();
    this.guestId = g.id;
    this.following = false;
    this.guestPanel.hidden = false;
    this.syncGuestView();
    this.refreshGuest();
  }

  hideGuest(): void {
    if (this.guestId === null) return;
    this.guestId = null;
    this.following = false;
    this.guestPanel.hidden = true;
    this.syncGuestView();
  }

  private syncGuestView(): void {
    this.followBtn.innerHTML = '';
    this.followBtn.append(el('span', 'icon', this.following ? '⏹' : '🎥'), el('span', '', t(this.following ? 'guest.unfollow' : 'guest.follow')));
    this.followBtn.classList.toggle('active', this.following);
    this.guestListener(this.guestId, this.following);
  }

  private buildingName(id: number): string {
    const b = this.world.buildings.get(id);
    return b ? t(`b.${b.def.id}`) : t('guest.gone');
  }

  /** What the guest is doing now, in a few words. */
  /** What the guest is doing now: an icon and a few words. */
  private guestStatus(g: Guest): [string, string] {
    const b = g.target !== null ? this.world.buildings.get(g.target) : undefined;
    const at = g.target !== null ? this.buildingName(g.target) : '';
    switch (g.state) {
      case 'arriving':
        return ['🎟️', t('guest.status.arriving')];
      case 'leaving':
      case 'departing':
        return ['🚪', t('guest.status.leaving')];
      case 'queuing':
        return ['⏳', t('guest.status.queuing').replace('{b}', at)];
      case 'entering':
      case 'inside':
      case 'exiting':
        return b?.def.category === 'ride'
          ? ['🎢', t('guest.status.riding').replace('{b}', at)]
          : [b?.def.icon ?? '🏠', t('guest.status.inside').replace('{b}', at)];
      case 'sitting':
        return ['🪑', t('guest.status.sitting')];
      case 'dancing':
        return ['💃', t('guest.status.dancing')];
      default:
        if (g.lost > 0) return ['😵‍💫', t('guest.status.lost')];
        if (g.bench >= 0) return ['🚶', t('guest.status.toBench')];
        return ['🚶', at ? t('guest.status.walkingTo').replace('{b}', at) : t('guest.status.walking')];
    }
  }

  private refreshGuest(): void {
    const g = this.guestId !== null ? this.sim.guest(this.guestId) : undefined;
    if (!g || g.state === 'gone') return this.hideGuest();
    this.guestTitle.textContent = `${g.kid ? '🧒' : '🧑'} ${t('guest.name').replace('{n}', String(g.id))}`;
    const body = this.guestBody;
    body.innerHTML = '';
    const [icon, status] = this.guestStatus(g);
    const line = el('div', 'guest-status');
    line.append(el('span', 'guest-status-icon', icon), el('span', '', status));
    body.append(line);
    // A bar per value: `good` = a full bar is good (happiness), otherwise a full bar is bad (hunger…).
    const bar = (label: string, v: number, good: boolean) => {
      const row = el('div', 'fin-row park-part');
      const m = el('span', 'meter');
      const fill = el('i');
      const ok = good ? v / 100 : 1 - v / 100;
      fill.style.width = `${Math.round(Math.max(0, Math.min(100, v)))}%`;
      fill.className = ok < 0.35 ? 'lvl-extreme' : ok < 0.6 ? 'lvl-high' : 'lvl-low';
      m.append(fill);
      row.append(el('span', '', label), m, el('b', '', `${Math.round(v)}`));
      body.append(row);
    };
    const row = (label: string, value: string) => {
      const r = el('div', 'fin-row');
      r.append(el('span', '', label), el('b', '', value));
      body.append(r);
    };
    bar(t('guest.happiness'), g.happiness, true);
    for (const n of NEEDS) bar(`${NEED_ICONS[n]} ${t(`guest.need.${n}`)}`, g.needs[n], false);
    bar(`🤢 ${t('guest.need.nausea')}`, g.nausea, false);
    row(t('money'), this.price(Math.floor(g.money)));
    row(t('guest.spent'), this.price(g.spent));
    const items = [
      g.balloon ? `🎈 ${t('guest.item.balloon')}` : '',
      g.map ? `🗺️ ${t('guest.item.map')}` : '',
      g.umbrella ? `☂️ ${t('guest.item.umbrella')}` : '',
    ].filter(Boolean);
    row(t('guest.items'), items.length ? items.join(', ') : '—');
    row(t('guest.time'), `${Math.floor(g.age / DAY_SECONDS)} ${t('guest.days')}`);
    row(t('guest.likes'), t(g.thrill < 3 ? 'guest.likes.gentle' : g.thrill < 6 ? 'guest.likes.medium' : 'guest.likes.thrill'));
    if (g.visited.length) row(t('guest.visited'), [...new Set([...g.visited].reverse())].slice(0, 4).map((id) => this.buildingName(id)).join(', '));
    body.append(el('div', 'menu-sub', t('guest.thoughts')));
    if (!g.thoughts.length) body.append(el('div', 'fin-hint', t('guest.noThoughts')));
    for (const th of [...g.thoughts].reverse()) {
      const line = el('div', 'guest-thought');
      line.append(el('span', '', EMOTE_ICONS[th.e]), el('span', '', t(`thought.${th.e}`).replace('{b}', th.b >= 0 ? this.buildingName(th.b) : '')));
      body.append(line);
    }
  }

  // ---------- park window: rating, its history and what lowers it ----------

  private toggleParkWindow(): void {
    const open = this.parkPanel.hidden;
    this.closeWindows();
    this.parkPanel.hidden = !open;
    if (open) this.refreshParkWindow();
  }

  private buildParkWindow(): HTMLElement {
    const f = el('div', 'finance park');
    const head = el('div', 'panel-head', `⭐ ${t('park')}`);
    const close = el('button', 'panel-close', '✕');
    close.addEventListener('click', () => (f.hidden = true));
    head.append(close);
    const big = el('div', 'park-rating');
    const value = el('b');
    const meter = el('span', 'meter');
    meter.append(el('i'));
    big.append(el('span', '', t('rating')), value, meter);
    this.parkCells.set('value', value);
    this.parkCells.set('meter', meter.firstElementChild as HTMLElement);
    const graph = el('div', 'park-graph');
    this.parkCells.set('graph', graph);
    const parts = el('div', 'fin-block');
    parts.append(el('div', 'fin-hint', t('rating.partsHint')));
    for (const k of RATING_PARTS) {
      const row = el('div', 'fin-row park-part');
      const v = el('b');
      const bar = el('span', 'meter');
      bar.append(el('i'));
      this.parkCells.set(k, v);
      this.parkCells.set(`${k}.bar`, bar.firstElementChild as HTMLElement);
      const name = el('span', '');
      name.append(el('span', '', t(`rating.part.${k}`)), el('small', '', t(`rating.part.${k}.hint`)));
      row.append(name, bar, v);
      parts.append(row);
    }
    const visit = el('div', 'fin-row');
    const vv = el('b');
    this.parkCells.set('visit', vv);
    visit.append(el('span', '', t('rating.visitors')), vv);
    f.append(head, big, graph, parts, visit);
    return f;
  }

  private refreshParkWindow(): void {
    const r = this.world.parkRating;
    const parts = this.sim.ratingParts;
    this.parkCells.get('value')!.textContent = parts ? String(r) : '—';
    const m = this.parkCells.get('meter')!;
    m.style.width = `${(r / RATING_MAX) * 100}%`;
    m.className = r < LOW_RATING ? 'lvl-extreme' : r < 600 ? 'lvl-high' : 'lvl-low';
    this.parkCells.get('graph')!.innerHTML = ratingGraph(this.world.ratingHistory);
    for (const k of RATING_PARTS) {
      const v = parts?.[k] ?? 0;
      const min = RATING_PART_MIN[k];
      this.parkCells.get(k)!.textContent = parts ? `${v > 0 ? '+' : ''}${v}` : '—';
      // How much of the possible loss is avoided: full bar = nothing lost here.
      const ok = Math.max(0, Math.min(1, (v - min) / -min));
      const bar = this.parkCells.get(`${k}.bar`)!;
      bar.style.width = `${Math.round(ok * 100)}%`;
      bar.className = ok < 0.4 ? 'lvl-extreme' : ok < 0.75 ? 'lvl-high' : 'lvl-low';
    }
    this.parkCells.get('visit')!.textContent = `${Math.round(this.sim.visitChance() * 100)}%`;
  }

  // ---------- staff ----------

  private toggleStaff(): void {
    this.staffPanel.hidden = !this.staffPanel.hidden;
    this.settings.hidden = true;
    if (!this.staffPanel.hidden) {
      this.finance.hidden = true;
      this.helpPanel.hidden = true;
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
    const hire = el('div', 'opts first');
    for (const kind of STAFF_KINDS) {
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
      hire.append(optRow(t(`staff.${kind}`), `${t(`staff.${kind}.hint`)} · ${this.price(STAFF_WAGE)}${t('perMonth')}`, stepper));
    }
    f.append(hire);
    const dirt = el('div', 'fin-block');
    for (const key of ['litter', 'vomit', 'fullBins', 'broken', 'overdue']) {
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
    const rides = [...this.world.buildings.values()].filter((b) => b.def.category === 'ride');
    this.staffCells.get('broken')!.textContent = `${rides.filter((b) => b.phase === 'broken').length} / ${rides.length}`;
    this.staffCells.get('overdue')!.textContent = String(rides.filter((b) => b.phase !== 'broken' && needsInspection(this.world, b)).length);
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

    // Loan and entrance fee: a label with a small hint on the left, compact controls on the right.
    const opts = el('div', 'opts');
    const loanValue = el('b');
    this.finCells.set('loan', loanValue);
    const repay = el('button', 'chip-btn', `${t('fin.repay')} ${this.fmt.format(LOAN_STEP)}`);
    const borrow = el('button', 'chip-btn', `${t('fin.borrow')} ${this.fmt.format(LOAN_STEP)}`);
    this.finCells.set('repay', repay);
    this.finCells.set('borrow', borrow);
    repay.addEventListener('click', () => this.world.repay() && this.refreshFinance());
    borrow.addEventListener('click', () => this.world.borrow() && this.refreshFinance());
    const loanBtns = el('span', 'opt-btns');
    loanBtns.append(repay, borrow);
    const loanCtrl = el('span', 'opt-stack');
    loanCtrl.append(loanValue, loanBtns);
    opts.append(optRow(t('fin.loan'), t('fin.loanHint'), loanCtrl));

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
    opts.append(optRow(t('fin.fee'), t('fin.feeHint'), stepper));

    // Research: funding level stepper; the hint says what is being researched and how far along it is.
    const resValue = el('b');
    this.finCells.set('research', resValue);
    const resHint = el('span');
    this.finCells.set('researchHint', resHint);
    const rMinus = el('button', 'step', '−');
    const rPlus = el('button', 'step', '+');
    const setFunding = (v: number) => {
      this.world.research.funding = Math.max(0, Math.min(3, v)) as Funding;
      this.refreshFinance();
    };
    rMinus.addEventListener('click', () => setFunding(this.world.research.funding - 1));
    rPlus.addEventListener('click', () => setFunding(this.world.research.funding + 1));
    const rStepper = el('span', 'stepper');
    rStepper.append(rMinus, resValue, rPlus);
    const resRow = optRow(t('fin.research'), '', rStepper);
    resRow.querySelector('.opt-hint')!.append(resHint);
    opts.append(resRow);
    f.append(opts);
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
    (this.finCells.get('repay') as HTMLButtonElement).disabled = this.world.loan < LOAN_STEP || this.world.money < LOAN_STEP;
    (this.finCells.get('borrow') as HTMLButtonElement).disabled = this.world.loan + LOAN_STEP > MAX_LOAN;
    this.finCells.get('fee')!.textContent = this.world.entranceFee ? this.price(this.world.entranceFee) : t('free');
    const r = this.world.research;
    const cur = currentResearch(r);
    this.finCells.get('research')!.textContent = t(`fin.funding.${r.funding}`);
    const hint = this.finCells.get('researchHint')!;
    if (!cur) hint.textContent = t('fin.researchDone');
    else {
      const left = monthsLeft(r);
      hint.textContent = t('fin.researchNow')
        .replace('{b}', t(`b.${cur.id}`))
        .replace('{p}', String(Math.floor(researchProgress(r) * 100)))
        .replace('{c}', this.price(FUNDING_COST[r.funding]))
        .replace('{m}', Number.isFinite(left) ? String(Math.ceil(left)) : '∞');
    }
  }

  private hudItem(parent: HTMLElement, icon: string, title: string): HTMLElement {
    const item = el('div', 'hud-item');
    item.title = title;
    const value = el('span', 'hud-value');
    item.append(el('span', 'hud-icon', icon), value);
    parent.append(item);
    return value;
  }

  // ---------- bottom bar and build menu ----------

  private buildBar(): HTMLElement {
    // [View] | build categories (each opens its menu) | [Demolish] — all buttons the same size.
    const bar = el('div', 'toolbar');
    bar.append(this.toolButton('pan', '✋', t('tool.pan')), el('div', 'bar-sep'));
    for (const id of Object.keys(MENU) as MenuId[]) {
      const b = el('button', 'tool menu-btn');
      b.title = t(`menu.${id}`);
      // The bar shows a short label (the menu title stays full).
      b.append(el('span', 'icon', MENU_ICONS[id]), el('span', 'name', id === 'food' ? t('menu.food.short') : t(`menu.${id}`)));
      b.addEventListener('click', () => this.toggleMenu(this.openMenu === id ? null : id));
      this.menuButtons.set(id, b);
      bar.append(b);
    }
    bar.append(el('div', 'bar-sep'), this.toolButton('bulldoze', '🧨', t('tool.bulldoze')));
    return bar;
  }

  private toolButton(id: Tool, icon: string, name: string): HTMLButtonElement {
    const b = el('button', 'tool');
    b.title = name;
    b.append(el('span', 'icon', icon), el('span', 'name', name));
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
      this.helpPanel.hidden = true;
      this.renderMenu(id);
    }
    this.syncMenuButtons();
  }

  private syncMenuButtons(): void {
    const toolMenu = PATH_ITEM_NAME[this.tool] ? 'paths' : BUILDING_BY_ID.get(this.tool)?.menu;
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
    if (id === 'paths') {
      const grid = el('div', 'menu-grid');
      for (const p of PATH_ITEMS) grid.append(this.pathItemCard(p.id, p.icon, t(PATH_ITEM_NAME[p.id]), p.cost, t(p.hint)));
      this.menu.append(grid);
    }
    // Group titles only when the menu has more than one group (otherwise they repeat the menu title).
    const groups = MENU[id].filter((sub) => BUILDINGS.some((d) => d.menu === id && d.sub === sub && !d.hidden));
    for (const sub of groups) {
      const defs = BUILDINGS.filter((d) => d.menu === id && d.sub === sub && !d.hidden);
      if (groups.length > 1) this.menu.append(el('div', 'menu-sub', t(`sub.${sub}`)));
      const grid = el('div', 'menu-grid');
      for (const d of defs) grid.append(this.card(d));
      this.menu.append(grid);
    }
    this.refreshAffordability();
  }

  private pathItemCard(id: Tool, icon: string, name: string, cost: number, hint: string): HTMLButtonElement {
    const c = el('button', 'card');
    c.classList.toggle('active', this.tool === id);
    c.append(el('span', 'icon', icon), el('span', 'name', name));
    const meta = el('span', 'meta');
    meta.append(el('span', 'cost', this.price(cost)), el('span', 'size', hint));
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
    if (!isUnlocked(this.world.research, d.id)) {
      // Not researched yet: shown so the player knows what's coming, but can't be built.
      const next = currentResearch(this.world.research)?.id === d.id;
      c.classList.add('locked');
      c.append(el('span', 'icon', d.icon), el('span', 'name', t(`b.${d.id}`)));
      const meta = el('span', 'meta');
      meta.append(el('span', 'cost', this.price(d.cost)), el('span', 'size', next ? t('fin.research.next') : t('fin.research.locked')));
      c.append(meta);
      c.addEventListener('click', () => this.toast(`🔬 ${t(next ? 'fin.research.nextToast' : 'fin.research.lockedToast')}`));
      return c;
    }
    c.append(el('span', 'icon', d.icon), el('span', 'name', t(`b.${d.id}`)));
    const meta = el('span', 'meta');
    meta.append(el('span', 'cost', this.price(d.cost)), el('span', 'size', `${d.w}×${d.h}`));
    // Running cost a month: what the building takes from the budget even with no guests.
    if (d.upkeep) meta.append(el('span', 'upkeep', `−${this.price(d.upkeep)}${t('perMonth')}`));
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
    const item = PATH_ITEMS.find((p) => p.id === this.tool);
    this.selected.hidden = !d && !item;
    this.selected.innerHTML = '';
    if (item) {
      // Path tools: what is being laid, how, and a cancel button.
      const text = el('div');
      const info = el('div', 'selected-info');
      info.append(el('b', '', `${item.icon} ${t(PATH_ITEM_NAME[item.id])}`), el('span', 'cost', ` ${this.price(item.cost)}`));
      text.append(info, el('div', 'selected-hint', t(item.hint === 'drag' ? 'selected.dragHint' : 'selected.itemHint')));
      const cancel = el('button', 'selected-cancel', `✕ ${t('cancel')}`);
      cancel.addEventListener('click', () => this.setTool('pan'));
      this.selected.append(text, cancel);
      return;
    }
    if (!d) return;
    const info = el('div', 'selected-info');
    info.append(el('b', '', `${d.icon} ${t(`b.${d.id}`)}`), el('span', 'cost', ` ${this.price(d.cost)} · ${d.w}×${d.h}`));
    const hint = el('div', 'selected-hint', t('selected.hint'));
    const cancel = el('button', 'selected-cancel', `✕ ${t('cancel')}`);
    cancel.addEventListener('click', () => this.setTool('pan'));
    const text = el('div');
    text.append(info, hint);
    const turn = el('button', 'selected-turn', '🔄');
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
    // Newly researched buildings: a toast each, and the open build menu shows them unlocked.
    const done = this.world.researched.splice(0);
    for (const id of done) this.toast(`🔬 ${t(`b.${id}`)}: ${t('toast.researched')}`);
    if (done.length && this.openMenu) this.renderMenu(this.openMenu);
    this.money.textContent = this.fmt.format(this.world.money);
    this.money.parentElement!.classList.toggle('negative', this.world.money < 0);
    const m = this.world.month + FIRST_MONTH;
    // Time of day instead of a calendar icon; the year part hides on narrow screens.
    // Rain or clouds show instead of the time of day.
    const wx = this.world.weather.kind;
    const icon = this.date.parentElement!.querySelector<HTMLElement>('.hud-icon')!;
    icon.textContent = wx === 'rain' ? '🌧️' : wx === 'cloudy' ? '☁️' : DAY_ICONS[dayPart(this.world.time)];
    icon.title = t(`fin.weather.${wx}`);
    this.date.innerHTML = '';
    this.date.append(`${this.world.dayOfMonth} ${t(`month.${m % 12}`)}`, el('span', 'hud-year', ` · ${t('year')} ${Math.floor(m / 12) + 1}`));
    if (!this.finance.hidden) this.refreshFinance();
    if (!this.staffPanel.hidden) this.refreshStaff();
    if (!this.parkPanel.hidden) this.refreshParkWindow();
    if (this.guestId !== null) this.refreshGuest();
    this.rating.textContent = this.sim.ratingParts ? String(this.world.parkRating) : '—';
    this.rating.parentElement!.classList.toggle('negative', !!this.sim.ratingParts && this.world.parkRating < LOW_RATING);
    this.guests.textContent = this.fmt.format(this.sim.guests.length);
    this.mood.textContent = this.sim.guests.length ? `${Math.round(this.sim.averageHappiness())}%` : '—';
    this.refreshAffordability();

    const hasRide = [...this.world.buildings.values()].some((b) => b.def.category === 'ride');
    // Notifications: a list at the bottom right, one card per problem. Guest complaints are reported the tycoon way —
    // only when a noticeable share of guests had that thought lately — with how many guests think it, most first.
    const recent = (at: number, s = 8) => this.sim.time - at < s;
    const { counts, guests } = this.sim.thoughtCounts(COMPLAINT_WINDOW);
    const enough = Math.max(COMPLAINT_MIN_GUESTS, Math.ceil(guests * COMPLAINT_SHARE));
    const complaints: [number, Notice][] = [];
    for (const [id, emote] of COMPLAINTS) {
      const n = counts.get(emote) ?? 0;
      if (n < enough) continue;
      if (id === 'dark' && darkness(this.world.time) < DARK) continue;
      const icon = id in NEED_ICONS ? NEED_ICONS[id] : NOTICE_ICONS[id] ?? '❗';
      let text = id in NEED_ICONS ? t(`warn.${id}`) : t(`warn.${id}`);
      const pricey = this.sim.lastExpensive;
      if (id === 'price' && pricey && this.world.buildings.has(pricey.id)) text = `${t('warn.price')}: ${t(`b.${pricey.def.id}`)}`;
      complaints.push([n, [id, icon, `${text} · 👥 ${n}`]]);
    }
    complaints.sort((a, b) => b[0] - a[0]);
    const notes: Notice[] = complaints.map((c) => c[1]);
    if (recent(this.sim.lastFeeTooHigh)) notes.push(['fee', '🎟️', t('warn.fee')]);
    if ([...this.world.buildings.values()].some((b) => b.phase === 'broken')) {
      notes.push(['broken', '🔧', t(this.world.hired.mechanic ? 'warn.brokenWait' : 'warn.broken')]);
    }

    if (hasRide && this.sim.ratingParts && this.world.parkRating < LOW_RATING) notes.push(['lowRating', '⭐', t('warn.lowRating')]);
    if (this.sim.breakdownCount !== this.breakdownsSeen) {
      this.breakdownsSeen = this.sim.breakdownCount;
      const b = this.sim.lastBreakdown;
      if (b && this.world.buildings.has(b.id)) this.toast(`🔧 ${t('toast.broken')}: ${t(`b.${b.def.id}`)}`);
    }
    if (!hasRide) notes.unshift(['start', '💡', t('hint.start')]);
    else if ([...this.world.buildings.values()].some((b) => needsQueue(b.def) && !this.world.hasEntrance(b))) {
      notes.push(['needQueue', '🚧', t('warn.needQueue')]);
    }
    // Buildings guests can't reach from the gate still cost upkeep every month.
    const cut = [...this.world.buildings.values()].filter((b) => this.world.hasEntrance(b) && !this.world.connected(b)).length;
    if (cut) notes.push(['cutOff', '🛤️', t('warn.cutOff').replace('{n}', String(cut))]);
    this.renderNotices(notes);

    if (this.shown) {
      if (!this.world.buildings.has(this.shown.id)) this.hidePanel();
      else this.renderPanel();
    }
  }

  private noticesKey = '';
  private breakdownsSeen = 0;

  /**
   * Rebuilds the list only when the set of problems changes, so cards don't flicker; otherwise only their texts
   * (guest counts) are updated. A tap on a card opens its help window.
   */
  private renderNotices(notes: Notice[]): void {
    const key = notes.map((n) => n[0]).join('|');
    if (key === this.noticesKey) {
      notes.forEach(([, , text], i) => {
        const span = this.hint.children[i]?.querySelector('.notice-text');
        if (span && span.textContent !== text) span.textContent = text;
      });
      return;
    }
    this.noticesKey = key;
    this.hint.innerHTML = '';
    for (const [id, icon, text] of notes) {
      const n = el('button', 'notice');
      n.append(el('span', 'notice-icon', icon), el('span', 'notice-text', text), el('span', 'notice-more', '›'));
      n.addEventListener('click', () => this.openHelp(id, icon, text.split(' · 👥')[0]));
      this.hint.append(n);
    }
    this.hint.hidden = !notes.length;
  }

  // ---------- help for a notice ----------

  /** What the problem is, what to do step by step, and buttons that take the player there. */
  private openHelp(id: NoticeId, icon: string, title: string): void {
    this.closeWindows();
    const f = this.helpPanel;
    f.innerHTML = '';
    const head = el('div', 'panel-head', `${icon} ${title}`);
    const close = el('button', 'panel-close', '✕');
    close.addEventListener('click', () => (f.hidden = true));
    head.append(close);
    f.append(head, el('p', 'help-why', t(`help.${id}.why`)));
    const steps = el('ol', 'help-steps');
    for (const s of t(`help.${id}.do`).split('\n')) steps.append(el('li', '', s));
    f.append(steps);
    const actions = el('div', 'help-actions');
    for (const a of this.helpActions(id)) {
      const b = el('button', 'help-btn');
      b.append(el('span', 'icon', a.icon), el('span', '', a.label));
      b.addEventListener('click', () => {
        f.hidden = true;
        a.run();
      });
      actions.append(b);
    }
    if (actions.childElementCount) f.append(actions);
    f.hidden = false;
  }

  private helpActions(id: NoticeId): { icon: string; label: string; run: () => void }[] {
    const all = [...this.world.buildings.values()];
    const rides = all.filter((b) => b.def.category === 'ride');
    const show = (b: Building | undefined) => (b ? [{ icon: '📍', label: t('help.show'), run: () => this.focus(b) }] : []);
    const menu = (m: MenuId) => ({ icon: MENU_ICONS[m], label: t(`menu.${m}`), run: () => this.toggleMenu(m) });
    const tool = (tool: Tool, icon: string, label: string) => ({ icon, label, run: () => this.setTool(tool) });
    const staff = { icon: '👷', label: t('staff'), run: () => this.toggleStaff() };
    const queue = { icon: '🚧', label: t('tool.queue'), run: () => this.setTool('queue') };
    const bin = tool('bin', '🗑️', t('b.bin'));
    switch (id) {
      case 'start':
        return [tool('path', '🟫', t('tool.path')), menu('rides'), queue];
      case 'fun':
      case 'noRideForMe':
        return [menu('rides')];
      case 'hunger':
      case 'thirst':
        return [menu('food')];
      case 'bladder':
        return [menu('facilities')];
      case 'rest':
        return [menu('paths'), { icon: '🪑', label: t('b.bench'), run: () => this.setTool('seat') }];
      case 'price':
        // The building where a guest refused last (not the most refusals ever: that may be fixed already).
        return show(this.sim.lastExpensive && this.world.buildings.has(this.sim.lastExpensive.id) ? this.sim.lastExpensive : undefined);
      case 'sick':
      case 'dirty':
        return [staff, bin];
      case 'queueFull':
        return [...show(rides.find((b) => b.queue.length >= this.sim.queuePlaces(b))), queue];
      case 'fee':
        return [{ icon: '💼', label: t('finance'), run: () => this.toggleFinance() }];
      case 'broken':
      case 'brokenQueue':
        return [...show(rides.find((b) => b.phase === 'broken')), staff];
      case 'needQueue':
        return [...show(rides.find((b) => !this.world.hasEntrance(b))), queue];
      case 'cutOff':
        return [...show(all.find((b) => this.world.hasEntrance(b) && !this.world.connected(b))), tool('path', '🟫', t('tool.path'))];
      case 'dark':
        return [menu('paths'), { icon: '💡', label: t('b.lamp'), run: () => this.setTool('light') }];
      case 'lost':
        return [{ icon: 'ℹ️', label: t('b.info'), run: () => this.setTool('info') }];
      case 'wet':
        return [{ icon: '☂️', label: t('b.umbrellas'), run: () => this.setTool('umbrellas') }];
      case 'noCash':
        return [{ icon: '🏧', label: t('b.atm'), run: () => this.setTool('atm') }];
      case 'lowRating':
        return [{ icon: '⭐', label: t('park'), run: () => this.toggleParkWindow() }];
    }
  }

  /** Moves the camera to the building and opens its panel. */
  private focus(b: Building): void {
    const f = footprint(b.def, b.rot);
    this.rig.target.set(b.x + f.w / 2, 0, b.y + f.h / 2);
    // The panel opens above the building: put the building in the lower part of the screen.
    this.rig.panLocal(0, this.rig.viewSize * 0.6);
    this.setTool('pan');
    this.showBuilding(b);
  }

  /** Only one window at a time. */
  private closeWindows(): void {
    this.settings.hidden = true;
    this.hideGuest();
    this.finance.hidden = true;
    this.parkPanel.hidden = true;
    this.staffPanel.hidden = true;
    this.helpPanel.hidden = true;
    this.hidePanel();
    this.toggleMenu(null);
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
      this.world.hasExit(b), this.sim.queuePlaces(b), Math.round(b.reliability), b.breakdowns,
      Math.floor((this.world.time - b.inspected) / DAY_SECONDS),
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
      if (r && b.tested) {
        row(t('panel.reliability'), `${Math.round(b.reliability)}%`);
        row(t('panel.inspected'), `${Math.floor((this.world.time - b.inspected) / DAY_SECONDS)} ${t('daysAgo')}`);
        if (b.breakdowns) row(t('panel.breakdowns'), this.fmt.format(b.breakdowns));
      }
      row(t('panel.upkeep'), `${this.price(d.upkeep)}${t('perMonth')}`);
      if (b.refusals) row(t('panel.refusals'), this.fmt.format(b.refusals));
      row(t('panel.visits'), this.fmt.format(b.visits));
      row(t('panel.revenue'), this.price(b.revenue));
    }
    if (d.entrance && !this.world.hasEntrance(b)) {
      this.panel.append(el('div', 'ctx-warn', `⚠️ ${t(needsQueue(d) ? 'warn.needQueue' : 'warn.noEntrance')}`));
    } else if (!this.world.connected(b)) this.panel.append(el('div', 'ctx-warn', `⚠️ ${t('warn.cutOffOne')}`));
    if (b.phase === 'broken') this.panel.append(el('div', 'ctx-warn', `🔧 ${t('warn.rideBroken')}`));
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

const DAY_ICONS = { day: '☀️', dusk: '🌇', night: '🌙', dawn: '🌅' } as const;

/** Thought icons in the guest window (same as the bubbles over heads). */
const EMOTE_ICONS: Record<Emote, string> = {
  thrilled: '🤩', happy: '😊', bored: '🥱', scared: '😱', queasy: '🥴', sick: '🤮', yum: '😋', relief: '😌',
  expensive: '💸', waitTooLong: '⌛', lineFull: '😤', broken: '🔧', dirty: '🗑️', hungry: '🍔', thirsty: '🥤', toilet: '🚻',
  nothingToDo: '😐', leaving: '😞', scenery: '😍', tired: '😩', dark: '😨', picky: '🤷',
  lost: '😵‍💫', noCash: '💳', balloonGone: '🎈', wet: '🌧️',
};

/**
 * Guest complaints as notices: which thought each notice counts. A notice shows when at least COMPLAINT_SHARE of the
 * guests (and at least COMPLAINT_MIN_GUESTS) had the thought in the last COMPLAINT_WINDOW seconds.
 */
const COMPLAINTS: [NoticeId, Emote][] = [
  ['fun', 'nothingToDo'], ['hunger', 'hungry'], ['thirst', 'thirsty'], ['bladder', 'toilet'], ['rest', 'tired'],
  ['price', 'expensive'], ['noRideForMe', 'picky'], ['sick', 'sick'], ['queueFull', 'lineFull'], ['dirty', 'dirty'],
  ['brokenQueue', 'broken'], ['dark', 'dark'], ['lost', 'lost'], ['noCash', 'noCash'], ['wet', 'wet'],
];
const COMPLAINT_WINDOW = 30;
const COMPLAINT_SHARE = 0.06;
const COMPLAINT_MIN_GUESTS = 3;
const NOTICE_ICONS: Partial<Record<NoticeId, string>> = {
  price: '💸', noRideForMe: '🤷', sick: '🤢', queueFull: '🚧', dirty: '🗑️', brokenQueue: '😤', dark: '🌙', lost: '🗺️', noCash: '🏧', wet: '☂️',
};

/** Below this park rating the HUD shows it in red and a notice explains what to do. */
const LOW_RATING = 400;

/** Line graph of the park rating history (0..999), as inline SVG. */
function ratingGraph(values: number[]): string {
  const W = 300;
  const H = 70;
  if (values.length < 2) return `<svg viewBox="0 0 ${W} ${H}"></svg>`;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * W).toFixed(1)},${(H - (v / RATING_MAX) * H).toFixed(1)}`);
  const low = H - (LOW_RATING / RATING_MAX) * H;
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <line x1="0" y1="${low}" x2="${W}" y2="${low}" class="graph-low"/>
    <polyline points="0,${H} ${pts.join(' ')} ${W},${H}" class="graph-fill"/>
    <polyline points="${pts.join(' ')}" class="graph-line"/>
  </svg>`;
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
/** A setting in a window: label with a small hint under it on the left, its control on the right. */
function optRow(label: string, hint: string, control: HTMLElement): HTMLElement {
  const row = el('div', 'opt');
  const text = el('div', 'opt-text');
  text.append(el('span', 'opt-label', label), el('span', 'opt-hint', hint));
  row.append(text, control);
  return row;
}

/** Square icon button in the top bar; the label is a tooltip. */
function hudButton(icon: string, label: string, cls = ''): HTMLButtonElement {
  const b = el('button', `hud-btn ${cls}`, icon);
  b.title = label;
  return b;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
