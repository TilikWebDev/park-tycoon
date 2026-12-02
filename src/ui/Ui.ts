import { SEASON_ICON } from '../game/seasons';
import { Sheet } from './sheet';
import {
  categoryOf as researchCategoryOf,
  RESEARCH,
  current as currentResearch,
  FUNDING_COST,
  hasLeft as hasResearchLeft,
  isUnlocked,
  RESEARCH_CATEGORIES,
  setCategory as setResearchCategory,
  monthsLeft,
  progress as researchProgress,
  revealed as researchRevealed,
  stage as researchStage,
  type Funding,
} from '../game/research';
import { BUILDING_BY_ID, BUILDINGS, footprint, MENU, NEEDS, type BuildingDef, type MenuId, type Rotation } from '../game/buildings';
import { BENCH_COST, BIN_COST, LAMP_COST, PATH_COSTS, QUEUE_COST } from '../game/config';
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
import { LEVEL_XP, mechanicSpeed, staffLevel, type Emote, type Guest, type Simulation, type Worker } from '../game/Simulation';
import type { Fullscreen } from '../platform/Platform';
import { BUBBLE_MODES, needsQueue, STAFF_KINDS, ZONE_COLORS, type Building, type PathSurface, type StaffKind, type World } from '../game/World';
import { language, t } from '../i18n';
import { PIECES, type TrackBuilder } from '../input/TrackBuilder';
import type { PieceKind } from '../game/track';
import { INSPECT_INTERVALS, needsInspection } from '../game/maintenance';
import { AWARD_GOOD, AWARD_ICON, AWARD_MONTHS } from '../game/awards';
import { CAMPAIGN_KINDS, CAMPAIGN_WEEK_COST, campaignAllowed, campaignTarget, DAYS_PER_WEEK, MAX_WEEKS, type CampaignKind } from '../game/marketing';
import { RATING_MAX, RATING_PART_MIN, RATING_PARTS } from '../game/parkRating';
import { VALUE_PARTS } from '../game/parkValue';
import { ageMonths, fairPrice, ratingLevel, rideRatings } from '../game/ratings';
import type { CameraRig } from '../render/CameraRig';


/**
 * 'pan', 'path' / 'asphalt' / 'bricks' (paths with that surface), 'queue', 'bin', 'seat' (bench on a path), 'light'
 * (lamp on a path), 'bulldoze' or a building id.
 */
export type Tool = string;

/** The coaster builder's tool (not a building id: the base "track" definition is one, and that would place it). */
export const COASTER_TOOL = 'coasterBuild';
/** Icons of the track pieces on the builder's panel. */
const PIECE_ICON: Record<PieceKind, string> = { station: '🚉', straight: '⬆️', left: '↰', right: '↱', up: '⤴️', down: '⤵️', lift: '⛓️' };

/** Path tools and the surface each lays (World `PathSurface`). */
export const PATH_TOOLS: Record<string, PathSurface> = { path: 0, asphalt: 1, bricks: 2 };

/** Actions the UI asks the input controller to do. */
export type Command = 'rotateMove' | 'finishMove' | 'deleteMove' | 'rotatePlacement' | 'placeHere';

/** White line icons for the round buttons over a lifted building (24×24, stroke = currentColor). */
const ICON_TURN =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.8 3.8v4.4h-4.4"/></svg>';
/** Full screen: four corners pointing out; and back: pointing in. */
const ICON_FULL =
  '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>';
const ICON_FULL_EXIT =
  '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>';
const ICON_TRASH =
  '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M4 7h16"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l1 12.5h9l1-12.5"/><path d="M10.2 11v5.5M13.8 11v5.5"/></svg>';

type Point = { x: number; y: number };

const NEED_ICONS: Record<string, string> = { fun: '🎢', hunger: '🍔', thirst: '🥤', bladder: '🚻', rest: '🪑' };

/** Notice kinds; each has help texts `help.<id>.why` / `help.<id>.do` (steps separated by \n). */
type NoticeId =
  | 'start' | 'fun' | 'hunger' | 'thirst' | 'bladder' | 'rest' | 'price' | 'noRideForMe' | 'sick' | 'queueFull' | 'dirty' | 'fee'
  | 'broken' | 'brokenQueue' | 'needQueue' | 'lowRating' | 'dark' | 'lost' | 'noCash' | 'cutOff' | 'wet' | 'vandalism';
type Notice = [NoticeId, string, string];

/** Paths menu icon, drawn: a winding cobbled path with grass tufts (the emoji ones read as rails or roads). */
/** Paths: a paving tile like the ones laid in the park (same stones and colors), with tufts of grass. */
const ICON_PATHS =
  '<svg class="draw-icon" viewBox="0 0 32 32" width="1em" height="1em">' +
  '<path d="M-3.2 14.5L16.0 24.1L16.0 28.6L-3.2 19.0z" fill="#c2a272"/><path d="M16.0 24.1L35.2 14.5L35.2 19.0L16.0 28.6z" fill="#9c7f55"/><path d="M16.0 4.9L35.2 14.5L16.0 24.1L-3.2 14.5z" fill="#a98a5e"/><ellipse cx="15.5" cy="8.2" rx="4.3" ry="2.25" fill="#efdcb2"/><ellipse cx="10.9" cy="12.0" rx="4.3" ry="2.25" fill="#e0c592"/><ellipse cx="3.4" cy="14.3" rx="4.3" ry="2.25" fill="#efdcb2"/><ellipse cx="21.6" cy="11.2" rx="4.3" ry="2.25" fill="#e0c592"/><ellipse cx="17.0" cy="15.0" rx="4.3" ry="2.25" fill="#efdcb2"/><ellipse cx="9.5" cy="17.3" rx="4.3" ry="2.25" fill="#e0c592"/><ellipse cx="27.6" cy="14.3" rx="4.3" ry="2.25" fill="#efdcb2"/><ellipse cx="23.0" cy="18.0" rx="4.3" ry="2.25" fill="#e0c592"/><ellipse cx="15.5" cy="20.3" rx="4.3" ry="2.25" fill="#efdcb2"/><g fill="#5fae4e"><path d="M1.6 20l1-4.2 1.2 4.2z"/><path d="M3.8 20.6l.8-3.2 .9 3.2z"/><path d="M27.6 9.6l.9-3.8 1.1 3.8z"/></g>' +
  '</svg>';
/** Asphalt: a smooth grey tile with fine grit and a painted dashed line. */
const ICON_ASPHALT =
  '<svg class="draw-icon" viewBox="0 0 32 32" width="1em" height="1em">' +
  '<path d="M-3.2 14.5L16.0 24.1L16.0 28.6L-3.2 19.0z" fill="#6e7176"/><path d="M16.0 24.1L35.2 14.5L35.2 19.0L16.0 28.6z" fill="#5c5f64"/><path d="M16.0 4.9L35.2 14.5L16.0 24.1L-3.2 14.5z" fill="#8c8f94"/><circle cx="14.1" cy="17.5" r=".7" fill="#a3a6aa"/><circle cx="19.3" cy="20.1" r=".7" fill="#a3a6aa"/><circle cx="8.9" cy="10.4" r=".7" fill="#9a9da2"/><circle cx="11.9" cy="19.0" r=".7" fill="#9a9da2"/><circle cx="7.9" cy="16.5" r=".7" fill="#7f8287"/><circle cx="15.5" cy="15.5" r=".7" fill="#9a9da2"/><circle cx="21.3" cy="15.6" r=".7" fill="#9a9da2"/><circle cx="18.5" cy="20.1" r=".7" fill="#9a9da2"/><circle cx="27.3" cy="13.1" r=".7" fill="#a3a6aa"/><circle cx="24.0" cy="12.4" r=".7" fill="#9a9da2"/><circle cx="31.8" cy="14.3" r=".7" fill="#9a9da2"/><circle cx="29.0" cy="15.5" r=".7" fill="#9a9da2"/><circle cx="5.0" cy="16.5" r=".7" fill="#a3a6aa"/><circle cx="20.1" cy="18.6" r=".7" fill="#9a9da2"/><path d="M8.8 10.9L12.2 12.6" stroke="#f1e2b0" stroke-width="1.3" stroke-linecap="round"/><path d="M14.6 13.8L17.9 15.5" stroke="#f1e2b0" stroke-width="1.3" stroke-linecap="round"/><path d="M20.3 16.7L23.7 18.3" stroke="#f1e2b0" stroke-width="1.3" stroke-linecap="round"/><g fill="#5fae4e"><path d="M1.6 20l1-4.2 1.2 4.2z"/><path d="M3.8 20.6l.8-3.2 .9 3.2z"/><path d="M27.6 9.6l.9-3.8 1.1 3.8z"/></g>' +
  '</svg>';
/** Brick path: a tile of terracotta bricks in running bond. */
const ICON_BRICKS =
  '<svg class="draw-icon" viewBox="0 0 32 32" width="1em" height="1em">' +
  '<path d="M-3.2 14.5L16.0 24.1L16.0 28.6L-3.2 19.0z" fill="#b5806a"/><path d="M16.0 24.1L35.2 14.5L35.2 19.0L16.0 28.6z" fill="#956454"/><path d="M16.0 4.9L35.2 14.5L16.0 24.1L-3.2 14.5z" fill="#9c6f5f"/><path d="M15.9 5.3L24.7 9.7L20.9 11.7L12.1 7.3z" fill="#cf947a"/><path d="M25.5 10.1L34.3 14.5L30.5 16.5L21.7 12.1z" fill="#c4876b"/><path d="M11.1 7.7L15.1 9.7L11.3 11.7L7.3 9.7z" fill="#d79e84"/><path d="M15.9 10.1L24.7 14.5L20.9 16.5L12.1 12.1z" fill="#bf8268"/><path d="M25.5 14.9L29.5 16.9L25.7 18.9L21.7 16.9z" fill="#cf947a"/><path d="M6.3 10.1L15.1 14.5L11.3 16.5L2.5 12.1z" fill="#c4876b"/><path d="M15.9 14.9L24.7 19.3L20.9 21.3L12.1 16.9z" fill="#d79e84"/><path d="M1.5 12.5L5.5 14.5L1.7 16.5L-2.3 14.5z" fill="#bf8268"/><path d="M6.3 14.9L15.1 19.3L11.3 21.3L2.5 16.9z" fill="#cf947a"/><path d="M15.9 19.7L19.9 21.7L16.1 23.7L12.1 21.7z" fill="#c4876b"/><g fill="#5fae4e"><path d="M27.6 9.6l.9-3.8 1.1 3.8z"/><path d="M1.6 20l1-4.2 1.2 4.2z"/></g>' +
  '</svg>';
/** Queue: a tile of the cool queue paving with two gold posts and a red rope, as queue lines look in the park. */
const ICON_QUEUE =
  '<svg class="draw-icon" viewBox="0 0 32 32" width="1em" height="1em">' +
  '<path d="M-3.2 14.5L16.0 24.1L16.0 28.6L-3.2 19.0z" fill="#aab5bf"/><path d="M16.0 24.1L35.2 14.5L35.2 19.0L16.0 28.6z" fill="#87929d"/><path d="M16.0 4.9L35.2 14.5L16.0 24.1L-3.2 14.5z" fill="#8b97a3"/><ellipse cx="15.5" cy="8.2" rx="4.3" ry="2.25" fill="#eef2f5"/><ellipse cx="10.9" cy="12.0" rx="4.3" ry="2.25" fill="#d5dde4"/><ellipse cx="3.4" cy="14.3" rx="4.3" ry="2.25" fill="#eef2f5"/><ellipse cx="21.6" cy="11.2" rx="4.3" ry="2.25" fill="#d5dde4"/><ellipse cx="17.0" cy="15.0" rx="4.3" ry="2.25" fill="#eef2f5"/><ellipse cx="9.5" cy="17.3" rx="4.3" ry="2.25" fill="#d5dde4"/><ellipse cx="27.6" cy="14.3" rx="4.3" ry="2.25" fill="#eef2f5"/><ellipse cx="23.0" cy="18.0" rx="4.3" ry="2.25" fill="#d5dde4"/><ellipse cx="15.5" cy="20.3" rx="4.3" ry="2.25" fill="#eef2f5"/><path d="M7.6 13.2Q16 19.8 24.4 13.2" fill="none" stroke="#d2453f" stroke-width="1.9" stroke-linecap="round"/><g fill="#e2b04a" stroke="#a87726" stroke-width=".7"><rect x="6.2" y="7.6" width="2.8" height="10.6" rx="1.3"/><rect x="23" y="7.6" width="2.8" height="10.6" rx="1.3"/></g><g fill="#f6cf6a" stroke="#a87726" stroke-width=".6"><circle cx="7.6" cy="7.8" r="1.9"/><circle cx="24.4" cy="7.8" r="1.9"/></g>' +
  '</svg>';

const MENU_ICONS: Record<MenuId, string> = { paths: ICON_PATHS, rides: '🎠', food: '🍔', facilities: '🚻', decor: '🌳' };

/** An icon span: emoji as text, a drawn icon (SVG markup) as markup. */
function iconSpan(cls: string, icon: string): HTMLSpanElement {
  const s = el('span', cls);
  if (icon.startsWith('<svg')) s.innerHTML = icon;
  else s.textContent = icon;
  return s;
}

/** Things built on path cells (not buildings): the "Paths" menu. */
/** Groups of the "Paths" menu, as in tycoon games: path surfaces, queue lines, things put on a path. */
const PATH_GROUPS = ['surfaces', 'queues', 'pathItems'] as const;
const PATH_ITEMS: { id: Tool; icon: string; cost: number; hint: 'drag' | 'onPath'; group: (typeof PATH_GROUPS)[number] }[] = [
  { id: 'path', icon: ICON_PATHS, cost: PATH_COSTS[0], hint: 'drag', group: 'surfaces' },
  { id: 'asphalt', icon: ICON_ASPHALT, cost: PATH_COSTS[1], hint: 'drag', group: 'surfaces' },
  { id: 'bricks', icon: ICON_BRICKS, cost: PATH_COSTS[2], hint: 'drag', group: 'surfaces' },
  { id: 'queue', icon: ICON_QUEUE, cost: QUEUE_COST, hint: 'drag', group: 'queues' },
  { id: 'bin', icon: '🗑️', cost: BIN_COST, hint: 'onPath', group: 'pathItems' },
  { id: 'seat', icon: '🪑', cost: BENCH_COST, hint: 'onPath', group: 'pathItems' },
  { id: 'light', icon: '💡', cost: LAMP_COST, hint: 'onPath', group: 'pathItems' },
];
const PATH_ITEM_NAME: Record<string, 'tool.path' | 'tool.asphalt' | 'tool.bricks' | 'tool.queue' | 'b.bin' | 'b.bench' | 'b.lamp'> = {
  path: 'tool.path', asphalt: 'tool.asphalt', bricks: 'tool.bricks', queue: 'tool.queue', bin: 'b.bin', seat: 'b.bench', light: 'b.lamp',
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
  private readonly moveDel: HTMLButtonElement;
  private readonly moveTurn: HTMLButtonElement;
  private moveRefund = 0;
  private disarmTimer = 0;
  private readonly holdRing: HTMLElement;

  private readonly listeners = new Set<(tool: Tool) => void>();
  /** Work zone being painted (tool `zone`), and whether this stroke paints or erases. */
  zoneEditing: number | null = null;
  /** The zone brush: paints or erases (chosen on the panel, not guessed from where a stroke starts). */
  private zoneErase = false;
  /** The zone's cells before each stroke or building tap, newest last: "undo" steps back through them. */
  private zoneUndo: number[][] = [];
  private zonesListener: (zones: ZoneView[] | null) => void = () => {};
  private zonesViewKey = '';
  /** Work zones window: a card per zone with its staff; rebuilt when zones or their staff change. */
  private readonly zonesPanel: HTMLElement;
  private readonly zonesList = el('div', 'zones-list');
  private zonesKey = '-';
  /** In the worker window: which zone the worker works in (tap — the next one). */
  private readonly workerZoneBtn = el('button', 'help-btn purple');
  private readonly toolButtons = new Map<Tool, HTMLButtonElement>();
  private readonly menuButtons = new Map<MenuId, HTMLButtonElement>();
  private readonly cards = new Map<string, HTMLButtonElement>();
  private readonly fmt = new Intl.NumberFormat(language);
  private readonly money: HTMLElement;
  private readonly date: HTMLElement;
  private readonly finance: HTMLElement;
  private readonly finCells = new Map<string, HTMLElement>();
  /** Marketing block in the finance window: rebuilt only when what it shows changes (see renderMarketing). */
  private mkBox!: HTMLElement;
  private mkKey = '';
  private mkWeeks = 4;
  /** The ride / stall kind picked for each campaign that needs one (kept across rebuilds). */
  private readonly mkTarget = new Map<CampaignKind, string>();
  private readonly staffPanel: HTMLElement;
  private readonly researchPanel: HTMLElement;
  private readonly resCells = new Map<string, HTMLElement>();
  private readonly helpPanel: HTMLElement;
  private readonly parkPanel: HTMLElement;
  private readonly settings: HTMLElement;
  private readonly guestPanel: HTMLElement;
  /** Worker window (RCT staff window): opened by tapping a worker or their row in the staff list. */
  private readonly workerPanel: HTMLElement;
  private readonly workerTitle = el('span');
  private readonly workerBody = el('div', 'person-body');
  private readonly workerFollowBtn = el('button', 'help-btn');
  private readonly workerFireBtn = el('button', 'help-btn danger');
  private workerId: number | null = null;
  private workerFollow = false;
  private workerListener: (id: number | null, follow: boolean) => void = () => {};
  private readonly guestBody: HTMLElement;
  private readonly guestTitle: HTMLElement;
  private readonly followBtn: HTMLButtonElement;
  /** Guest shown in the guest window, and whether the camera follows them. */
  private guestId: number | null = null;
  private following = false;
  /** The view is from the selected guest's eyes. */
  private firstPerson = false;
  private readonly eyesBtn = el('button', 'help-btn purple');
  private guestListener: (id: number | null, follow: boolean, firstPerson: boolean) => void = () => {};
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
  /**
   * Management hub (one window with tabs instead of finance / staff / research / park windows): the tab shown and
   * the parts of the old windows moved into its tabs.
   */
  private readonly hub: HTMLElement;
  private hubTab: HubTab = 'money';
  private readonly hubTabs = new Map<HubTab, HTMLButtonElement>();
  private readonly hubPanes = new Map<HubTab, HTMLElement>();
  /** Every window's sheet behaviour on a phone (sheet.ts). */
  private readonly sheets = new Map<HTMLElement, Sheet>();
  /** Notices on a phone: a badge over the bottom bar and a sheet with the list. */
  private readonly noticeBadge: HTMLButtonElement;
  private readonly noticesPanel: HTMLElement;
  private readonly noticeList = el('div', 'notice-list');
  /** The guest window's follow / eyes buttons (they sit right under the guest's state, in the peek). */
  private readonly guestActions = el('div', 'help-actions mini-keep peek-end');
  /** Building window tab (rides): overview or how it runs. */
  private panelTab: 'info' | 'mode' = 'info';
  private toastTimer = 0;
  private shown: Building | null = null;

  constructor(
    root: HTMLElement,
    private readonly world: World,
    private readonly sim: Simulation,
    private readonly rig: CameraRig,
    onReset: () => void,
    fullscreen: Fullscreen | null = null,
    /** Admin tools (development, or `?admin` on the site): is this the admin map, and the switch to the other park. */
    dev: { adminMap: boolean; switchMap: () => void } | null = null,
  ) {
    root.innerHTML = '';
    // Top bar: one compact pill with the park's numbers, then square icon buttons (finance, staff, settings).
    const hud = el('div', 'hud');
    const stats = el('div', 'hud-stats');
    hud.append(stats);
    this.money = this.hudItem(stats, '$', t('money'));
    this.money.parentElement!.classList.add('hud-money');
    this.money.parentElement!.classList.add('clickable');
    this.money.parentElement!.addEventListener('click', () => this.toggleFinance());
    this.guests = this.hudItem(stats, '👥', t('guests'));
    this.mood = this.hudItem(stats, '😊', t('mood'));
    this.rating = this.hudItem(stats, '⭐', t('rating'));
    this.rating.parentElement!.classList.add('clickable');
    this.rating.parentElement!.addEventListener('click', () => this.toggleParkWindow());
    // The date (with the weather and the season) in a chip of its own under the numbers: the pill stays short.
    const dateBox = el('div', 'hud-date-box');
    this.date = this.hudItem(dateBox, '📅', '');
    this.date.parentElement!.classList.add('hud-date');
    // Finance opens from the money in the pill (like the park window from the rating); everything else to manage
    // the park is in the hub (one button).
    const hubBtn = hudButton('📊', t('hub.title'), 'hub-btn');
    hubBtn.addEventListener('click', () => this.toggleHub(this.hubTab));
    const settingsBtn = hudButton('⚙️', t('settings'));
    hud.append(el('div', 'hud-spacer'), hubBtn, settingsBtn);

    // Settings popover under the gear: picture quality and (TEMP) reset.
    const settings = el('div', 'settings');
    settings.hidden = true;
    this.settings = settings;
    settingsBtn.addEventListener('click', () => {
      const open = settings.hidden;
      this.closeWindows();
      settings.hidden = !open;
    });
    // TEMP: development reset; remove before release (see PROGRESS.md).
    const reset = el('button', 'help-btn danger');
    reset.append(el('span', 'icon', '🗑️'), el('span', '', t('reset')));
    reset.addEventListener('click', () => confirm(t('reset.confirm')) && onReset());
    // TEMP: development cheats; remove before release (see PROGRESS.md).
    const researchAll = el('button', 'help-btn purple');
    researchAll.append(el('span', 'icon', '🔬'), el('span', '', t('cheat.researchAll')));
    researchAll.addEventListener('click', () => {
      const r = this.world.research;
      const left = RESEARCH.filter((x) => !r.done.has(x.id)).map((x) => x.id);
      for (const id of left) r.done.add(id);
      r.current = null;
      r.points = 0;
      this.world.researched.push(...left);
      settings.hidden = true;
    });
    const addMoney = el('button', 'help-btn green');
    addMoney.append(el('span', 'icon', '💵'), el('span', '', t('cheat.money')));
    addMoney.addEventListener('click', () => {
      this.world.money += 50_000;
      settings.hidden = true;
      this.refresh();
    });
    // Thought bubbles over heads: important only / all / none (tap to switch).
    const bubbles = el('button', 'help-btn');
    const bubblesText = el('span', '');
    bubbles.append(el('span', 'icon', '💭'), bubblesText);
    const showBubbles = () => (bubblesText.textContent = `${t('opt.bubbles')}: ${t(`opt.bubbles.${this.world.bubbles}`)}`);
    showBubbles();
    bubbles.addEventListener('click', () => {
      this.world.bubbles = BUBBLE_MODES[(BUBBLE_MODES.indexOf(this.world.bubbles) + 1) % BUBBLE_MODES.length];
      showBubbles();
    });
    settings.append(bubbles);
    // The published site (production build) has no cheats and no reset: those are for local development only.
    // Cheats and reset: admin tools only (development, or `?admin` on the site) — players never see them.
    if (dev) settings.append(researchAll, addMoney, reset);
    if (dev) {
      // Between the player's own park and the admin map with every building (development only).
      const map = el('button', 'help-btn');
      map.append(el('span', 'icon', dev.adminMap ? '🎮' : '🛠️'), el('span', '', t(dev.adminMap ? 'admin.toGame' : 'admin.toAdmin')));
      map.addEventListener('click', () => dev.switchMap());
      settings.prepend(map);
      if (dev.adminMap) hud.append(el('div', 'admin-badge', `🛠️ ${t('admin.badge')}`));
    }
    hud.append(settings);

    // Map control: turn the view by 45°.
    const rotate = el('button', 'map-btn', '🔄');
    rotate.title = t('rotate');
    rotate.addEventListener('click', () => rig.rotateStep(1));
    // Full screen, under "rotate" (only where the browser allows it: not on iPhone).
    const full = el('button', 'map-btn map-btn-2');
    full.hidden = !fullscreen;
    const syncFull = () => {
      const on = !!fullscreen?.isOn();
      full.innerHTML = on ? ICON_FULL_EXIT : ICON_FULL;
      full.title = t(on ? 'fullscreen.exit' : 'fullscreen');
    };
    syncFull();
    fullscreen?.onChange(syncFull);
    full.addEventListener('click', () => void fullscreen?.toggle());

    this.hint = el('div', 'notices');
    this.panel = el('div', 'ctx');
    this.panel.hidden = true;
    this.menu = el('div', 'menu');
    this.menu.hidden = true;
    this.selected = el('div', 'selected');
    this.selected.hidden = true;
    this.toastEl = el('div', 'toast');
    this.toastEl.style.opacity = '0';

    // Over a lifted building: turn and demolish, drawn icons (emoji sit off-center in a round button).
    this.moveCtrl = el('div', 'move-ctrl');
    this.moveCtrl.hidden = true;
    const turn = el('button', 'round turn');
    turn.innerHTML = ICON_TURN;
    turn.title = t('turn.building');
    turn.addEventListener('click', () => this.emit('rotateMove'));
    this.moveTurn = turn;
    // Demolish asks for a second tap: it sits right next to "turn", a slip would cost a building.
    const del = el('button', 'round del');
    del.innerHTML = ICON_TRASH;
    del.title = t('panel.demolish');
    this.moveDel = del;
    del.addEventListener('click', () => {
      if (!del.classList.contains('armed')) {
        del.classList.add('armed');
        this.toast(`🧨 ${t('move.deleteConfirm').replace('{c}', this.price(this.moveRefund))}`);
        clearTimeout(this.disarmTimer);
        this.disarmTimer = window.setTimeout(() => del.classList.remove('armed'), 3000);
        return;
      }
      del.classList.remove('armed');
      this.emit('deleteMove');
    });
    const buttons = el('div', 'move-buttons');
    buttons.append(turn, del);
    this.moveCtrl.append(buttons);

    // Ring that fills while a building is held, like the arrow meter in farm games.
    this.holdRing = el('div', 'hold-ring');
    this.holdRing.innerHTML = '<svg viewBox="0 0 48 48"><circle class="bg" cx="24" cy="24" r="19"/><circle class="fg" cx="24" cy="24" r="19"/></svg><span>✥</span>';
    this.holdRing.hidden = true;

    this.finance = this.buildFinance();
    this.staffPanel = this.buildStaff();
    this.staffPanel.hidden = true;
    this.finance.hidden = true;
    this.researchPanel = this.buildResearch();
    this.researchPanel.hidden = true;
    this.helpPanel = el('div', 'finance help');
    this.helpPanel.hidden = true;
    this.parkPanel = this.buildParkWindow();
    this.parkPanel.hidden = true;
    this.guestPanel = el('div', 'finance guest-win');
    this.guestPanel.hidden = true;
    this.guestTitle = el('span');
    this.guestBody = el('div', 'person-body');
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
      // First person: the view from the guest's eyes, wherever they walk or ride.
      this.eyesBtn.addEventListener('click', () => {
        this.firstPerson = !this.firstPerson;
        this.syncGuestView();
      });
      this.guestActions.append(this.followBtn, this.eyesBtn);
      this.guestPanel.append(head, this.guestBody);
      wrapBody(this.guestPanel);
    }

    this.workerPanel = el('div', 'finance guest-win');
    this.workerPanel.hidden = true;
    {
      const head = el('div', 'panel-head');
      const close = el('button', 'panel-close', '✕');
      close.addEventListener('click', () => this.hideWorker());
      head.append(this.workerTitle, close);
      // Tap: to the next zone (the whole park → zone 1 → zone 2 → … → the whole park).
      this.workerZoneBtn.addEventListener('click', () => {
        const w = this.workerId !== null ? this.sim.workers.find((o) => o.id === this.workerId) : undefined;
        if (!w) return;
        const ids = [0, ...this.world.zones.map((z) => z.id)];
        this.sim.moveWorker(w.id, ids[(ids.indexOf(w.zoneId) + 1) % ids.length]);
        this.refreshWorker();
        this.updateZonesView();
      });
      this.workerFollowBtn.addEventListener('click', () => {
        this.workerFollow = !this.workerFollow;
        this.syncWorkerView();
      });
      // Firing asks for a second tap.
      this.workerFireBtn.addEventListener('click', () => {
        const b = this.workerFireBtn;
        if (!b.classList.contains('armed')) {
          b.classList.add('armed');
          b.lastElementChild!.textContent = t('staff.fireConfirm');
          return;
        }
        if (this.workerId !== null) this.sim.fireWorker(this.workerId);
        this.hideWorker();
      });
      const actions = el('div', 'help-actions mini-keep');
      actions.append(this.workerZoneBtn, this.workerFollowBtn, this.workerFireBtn);
      this.workerPanel.append(head, this.workerBody, actions);
      wrapBody(this.workerPanel);
    }

    this.zonesPanel = this.buildZones();
    this.zonesPanel.hidden = true;
    this.hub = this.buildHub();
    this.hub.hidden = true;

    // Notices on a phone: a badge (how many) over the bottom bar; tap — the list in a sheet.
    this.noticeBadge = el('button', 'notice-badge');
    this.noticeBadge.hidden = true;
    this.noticeBadge.addEventListener('click', () => {
      const open = this.noticesPanel.hidden;
      this.closeWindows();
      if (open) this.openSheet(this.noticesPanel);
    });
    this.noticesPanel = el('div', 'finance notices-win');
    this.noticesPanel.hidden = true;
    {
      const head = el('div', 'panel-head', `🔔 ${t('notices.title')}`);
      const close = el('button', 'panel-close', '✕');
      close.addEventListener('click', () => (this.noticesPanel.hidden = true));
      head.append(close);
      this.noticesPanel.append(head, this.noticeList);
      wrapBody(this.noticesPanel);
    }

    root.append(hud, dateBox, rotate, full, this.hint, this.noticeBadge, this.panel, this.hub, this.zonesPanel, this.helpPanel, this.noticesPanel, this.guestPanel, this.workerPanel, this.moveCtrl, this.holdRing, this.menu, this.selected, this.toastEl, this.buildBar());
    // Windows are sheets on a phone: the hub and lists at half the screen; a building, a guest or a worker peek up
    // from the bottom with the essentials (drag up for the rest).
    const sheet = (win: HTMLElement, detents: ('peek' | 'half' | 'full')[], close: () => void) => this.sheets.set(win, new Sheet(win, detents, detents[0], close));
    sheet(this.hub, ['half', 'full'], () => (this.hub.hidden = true));
    sheet(this.panel, ['peek', 'half', 'full'], () => this.hidePanel());
    sheet(this.guestPanel, ['peek', 'half', 'full'], () => this.hideGuest());
    sheet(this.workerPanel, ['half', 'full'], () => this.hideWorker());
    sheet(this.zonesPanel, ['half', 'full'], () => (this.zonesPanel.hidden = true));
    sheet(this.helpPanel, ['half', 'full'], () => (this.helpPanel.hidden = true));
    sheet(this.noticesPanel, ['half', 'full'], () => (this.noticesPanel.hidden = true));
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

  /** Right click / two-finger tap on the map: back to "View", the build menu closes. */
  cancelBuild(): void {
    if (this.openMenu) this.toggleMenu(null);
    if (this.tool !== 'pan') this.setTool('pan');
  }

  /** Turns the building about to be placed by 90°. */
  rotatePlacement(): void {
    this.manualRot = true;
    this.placeRot = ((this.placeRot + 1) % 4) as Rotation;
    this.emit('rotatePlacement');
  }

  /**
   * Shows/hides the turn and demolish buttons over the selected building; `ok` = it fits where it is drawn now,
   * `refund` = what demolishing it gives back (shown when asking to confirm).
   */
  setMoveState(active: boolean, ok: boolean, refund = 0, canTurn = true): void {
    if (this.moveCtrl.hidden === active) this.moveDel.classList.remove('armed');
    this.moveCtrl.hidden = !active;
    // Path tiles, bins, lamps and benches have no turning: only the trash button.
    this.moveTurn.hidden = !canTurn;
    this.moveRefund = refund;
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

  /** Per frame: keeps the move controls next to the lifted building as the camera moves. */
  frame(moveAnchor: Point | null): void {
    if (moveAnchor) place(this.moveCtrl, moveAnchor);
  }

  /** The coaster builder (InputController makes it); its panel shows while the tool is COASTER_TOOL. */
  private builder: TrackBuilder | null = null;
  set trackBuilder(b: TrackBuilder) {
    this.builder = b;
    b.onChange(() => this.tool === COASTER_TOOL && this.renderSelected());
  }

  setTool(tool: Tool): void {
    if (tool !== this.tool) this.manualRot = false;
    // Leaving the builder drops the track being built (nothing was paid for yet).
    if (tool !== COASTER_TOOL) this.builder?.cancel();
    if (tool !== 'zone') this.zoneEditing = null;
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

  /** Opens the building window (in the middle, like every window; only one window is open at a time). */
  showBuilding(b: Building): void {
    this.closeWindows();
    this.shown = b;
    this.panelTab = 'info';
    this.panel.hidden = false;
    this.renderPanel();
    this.sheets.get(this.panel)?.open();
  }

  hidePanel(): void {
    this.shown = null;
    this.panelKey = '';
    this.panel.hidden = true;
  }

  /** The building's numbers as tiles in two columns: a small label over a big value. */
  private facts(pairs: [string, string, HTMLElement?][]): HTMLElement {
    const grid = el('div', 'ctx-facts');
    for (const [label, value, extra] of pairs) {
      const c = el('div', 'ctx-tile');
      // A button that goes with the value takes the right side of the tile, full height.
      if (extra) {
        c.classList.add('with-btn');
        const text = el('div', 'ctx-tile-text');
        text.append(el('span', 'ctx-tile-label', label), el('b', 'ctx-tile-value', value));
        c.append(text, extra);
      } else c.append(el('span', 'ctx-tile-label', label), el('b', 'ctx-tile-value', value));
      grid.append(c);
    }
    return grid;
  }

  /**
   * In the ride's reliability tile: refurbish it (like new — full reliability, no age) for what demolishing and
   * building it again would cost. Waits for the riders to get off; not offered for a ride that is still like new.
   */
  private refurbishButton(b: Building): HTMLElement | undefined {
    if (b.refurbish) return el('span', 'refurbish-wait', `⏳ ${t('panel.refurbishWait')}`);
    const worn = b.reliability < 95 || ageMonths(this.world, b) >= 1;
    if (!b.tested || !worn) return undefined;
    const cost = this.world.refurbishCost(b);
    const btn = el('button', 'chip-btn act orange refurbish-btn');
    btn.append(el('span', '', t('panel.refurbish')), el('b', '', this.price(cost)));
    btn.title = t('panel.refurbishHint');
    btn.addEventListener('click', () => {
      if (this.world.orderRefurbish(b) === 'noMoney') return this.toast(t('err.noMoney'));
      this.toast(`🔄 ${t('toast.refurbish').replace('{b}', t(`b.${b.def.id}`))}`);
      this.renderPanel();
    });
    return btn;
  }

  /** Price with − / + buttons; guests compare it with the fair price (shown next to it for rides). */
  /** Rides: how often mechanics inspect it (RCT's inspection interval), four buttons in a row. */
  /** Rides: when a loaded ride departs (RCT "wait for … load"): at once / half full / full; three buttons in a row. */
  private loadRow(b: Building): HTMLElement {
    const row = el('div', 'panel-row inspect-row');
    row.append(el('span', '', t('panel.depart')));
    const btns = el('span', 'inspect-btns load-btns');
    for (let k = 0; k < 3; k++) {
      const btn = el('button', `chip-btn inspect-btn${b.loadMode === k ? ' on' : ''}`, t(`depart.${k}` as 'depart.0'));
      btn.addEventListener('click', () => {
        b.loadMode = k;
        this.renderPanel();
      });
      btns.append(btn);
    }
    row.append(btns);
    return row;
  }

  private inspectRow(b: Building): HTMLElement {
    const row = el('div', 'panel-row inspect-row');
    row.append(el('span', '', t('panel.inspectEvery')));
    const btns = el('span', 'inspect-btns');
    INSPECT_INTERVALS.forEach((_, k) => {
      const btn = el('button', `chip-btn inspect-btn${b.inspectEvery === k ? ' on' : ''}`, t(`inspect.${k}` as 'inspect.0'));
      btn.addEventListener('click', () => {
        b.inspectEvery = k;
        this.renderPanel();
      });
      btns.append(btn);
    });
    row.append(btns);
    return row;
  }

  /** Price stepper of a building; `second` — the price of its second item (a kiosk's umbrellas). */
  private priceRow(b: Building, fair: number | null = null, second = false): HTMLElement {
    const r = el('div', 'panel-row price-row');
    const minus = el('button', 'step minus', '−');
    const plus = el('button', 'step plus', '+');
    const now = second ? b.price2 : b.price;
    const value = el('b', '', this.price(now));
    const set = (p: number) => {
      const v = Math.max(0, Math.min(MAX_PRICE, p));
      if (second) b.price2 = v;
      else b.price = v;
      // "Turned away" counts refusals at the current price.
      b.refusals = 0;
      this.renderPanel();
    };
    minus.addEventListener('click', () => set(now - 1));
    plus.addEventListener('click', () => set(now + 1));
    const ctrl = el('span', 'stepper');
    ctrl.append(minus, value, plus);
    const label = el('span', 'price-label', second ? t('panel.price.umbrella') : b.def.item2 && b.def.item === 'map' ? t('panel.price.map') : t('panel.price'));
    if (fair !== null) label.append(el('small', 'price-fair', `${t('panel.fair')}: ${this.price(fair)}`));
    r.append(label, ctrl);
    return r;
  }

  // ---------- finance ----------

  /** Opens the finance window (does nothing if it is already open). */
  openFinance(): void {
    if (this.hub.hidden || this.hubTab !== 'money') this.toggleHub('money');
  }

  private toggleFinance(): void {
    this.toggleHub('money');
  }

  // ---------- guest window: what a guest is doing, needs, thoughts, visits ----------

  // ---------- work zones (Planet Coaster style): painted areas with staff hired into them ----------

  /** The view draws work zones (null — none). */
  onZonesView(fn: (zones: ZoneView[] | null) => void): void {
    this.zonesListener = fn;
  }

  /** "Zone 2": by its place in the list. */
  zoneName(id: number): string {
    return t('zones.name').replace('{n}', String(this.world.zones.findIndex((z) => z.id === id) + 1));
  }

  /** "Janitor 2": the kind and the number among workers of that kind. */
  workerName(w: Worker): string {
    const n = this.sim.workers.filter((o) => o.kind === w.kind).indexOf(w) + 1;
    return `${t(`staff.one.${w.kind}`)} ${n}`;
  }

  /**
   * Which zones the map shows: all of them while the zones window is open or one is being painted (that one bright),
   * the worker's own zone while their window is open, none otherwise. Called often; the view is told only on change.
   */
  private updateZonesView(): void {
    const zones = this.world.zones;
    const worker = this.workerId !== null ? this.sim.workers.find((o) => o.id === this.workerId) : undefined;
    let shown: ZoneView[] | null = null;
    if (this.tool === 'zone' || !this.zonesPanel.hidden) {
      shown = zones.map((z) => ({ cells: z.cells, color: ZONE_COLORS[z.color], strong: this.zoneEditing === null || z.id === this.zoneEditing }));
    } else if (worker?.zoneId) {
      const z = zones.find((o) => o.id === worker.zoneId);
      if (z) shown = [{ cells: z.cells, color: ZONE_COLORS[z.color], strong: true }];
    }
    const key = shown ? shown.map((v) => `${v.color}:${v.cells.length}:${v.strong}`).join(',') + zones.map((z) => z.cells.length).join(',') : '';
    if (key === this.zonesViewKey) return;
    this.zonesViewKey = key;
    this.zonesListener(shown);
  }

  private editingZone() {
    return this.zoneEditing === null ? undefined : this.world.zones.find((z) => z.id === this.zoneEditing);
  }

  /** Paints an existing zone on the map (the brush tool). */
  /** Whether the work zones window is open (a tap on a zone then opens it for painting). */
  get zonesOpen(): boolean {
    return !this.zonesPanel.hidden;
  }

  /** The zone that has this cell (the newest one if they overlap), or null. */
  zoneAt(cell: number): number | null {
    for (let i = this.world.zones.length - 1; i >= 0; i--) if (this.world.zones[i].cells.includes(cell)) return this.world.zones[i].id;
    return null;
  }

  editZone(id: number): void {
    this.closeWindows();
    this.setTool('zone');
    this.zoneEditing = id;
    // A new (empty) zone is painted; an existing one opens painting too — the erase button is next to it.
    this.zoneErase = false;
    this.zoneUndo = [];
    this.renderSelected();
    this.updateZonesView();
  }

  /** Whether the zone brush paints (true) or erases. */
  get zonePainting(): boolean {
    return !this.zoneErase;
  }

  /** Remembers the zone as it is before a stroke (or a building tap), for "undo". */
  startZoneStroke(): void {
    const z = this.editingZone();
    if (!z) return;
    this.zoneUndo.push(z.cells);
    if (this.zoneUndo.length > ZONE_UNDO_STEPS) this.zoneUndo.shift();
    this.renderSelected();
  }

  /** Takes back the last stroke or building tap. */
  private undoZone(): void {
    const z = this.editingZone();
    const prev = this.zoneUndo.pop();
    if (!z || !prev) return;
    z.cells = prev;
    this.renderSelected();
    this.updateZonesView();
  }

  /**
   * A tap on a building while painting a zone: the building, its queue and its entrance / exit go into the zone (or
   * out of it when erasing) — with the paths around them (World `zoneArea`). Easier with a finger than painting.
   */
  zoneBuilding(b: Building): void {
    const z = this.editingZone();
    if (!z) return;
    this.startZoneStroke();
    const cells = new Set<number>();
    const f = footprint(b.def, b.rot);
    for (let y = b.y; y < b.y + f.h; y++) for (let x = b.x; x < b.x + f.w; x++) cells.add(this.world.idx(x, y));
    for (const c of this.world.queueChain(b)) cells.add(c);
    const ex = this.world.exitAt(b.def, b.x, b.y, b.rot);
    if (ex && this.world.inBounds(ex.x, ex.y)) cells.add(this.world.idx(ex.x, ex.y));
    const set = new Set(z.cells);
    for (const c of cells) {
      if (this.zoneErase) set.delete(c);
      else set.add(c);
    }
    z.cells = [...set];
    this.toast(`${this.zoneErase ? '🧽' : '🖌️'} ${t(`b.${b.def.id}`)}`);
    this.renderSelected();
    this.updateZonesView();
  }

  /** Paints the brush (3 × 3 cells) around a cell into the zone, or erases it, as chosen on the panel. */
  paintZone(cell: number): void {
    const z = this.editingZone();
    if (!z) return;
    const add = !this.zoneErase;
    const size = this.world.size;
    const x = cell % size;
    const y = Math.floor(cell / size);
    const set = new Set(z.cells);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!this.world.inBounds(x + dx, y + dy)) continue;
        const c = (y + dy) * size + x + dx;
        if (add) set.add(c);
        else set.delete(c);
      }
    }
    if (set.size === z.cells.length && add) return;
    z.cells = [...set];
    this.renderSelected();
    this.updateZonesView();
  }

  /** Done painting: an empty zone is dropped; back to the zones window. */
  private finishZone(): void {
    const z = this.editingZone();
    if (z && !z.cells.length) this.world.removeZone(z.id);
    this.setTool('pan');
    this.openZones();
  }

  private openZones(): void {
    this.closeWindows();
    this.zonesPanel.hidden = false;
    this.renderZones();
    this.updateZonesView();
  }

  /** Zones window: what zones are for, a card per zone (area, staff steppers, edit, delete), "new zone". */
  private buildZones(): HTMLElement {
    const f = el('div', 'finance zones-win');
    const head = el('div', 'panel-head', `🗺️ ${t('zones')}`);
    const close = el('button', 'panel-close', '✕');
    close.addEventListener('click', () => {
      f.hidden = true;
      this.updateZonesView();
    });
    head.append(close);
    const add = el('button', 'help-btn green zones-add');
    // A plain white "+" (the ➕ emoji is a purple square on Windows, odd on a green button).
    add.append(el('span', 'icon plus-sign', '+'), el('span', '', t('zones.new')));
    add.addEventListener('click', () => this.editZone(this.world.addZone().id));
    f.append(head, el('div', 'fin-hint', t('zones.hint')), this.zonesList, add);
    wrapBody(f);
    return f;
  }

  private renderZones(): void {
    const zones = this.world.zones;
    const key = zones.map((z) => `${z.id}:${z.cells.length}:${this.world.zonePaths(z)}:${STAFF_KINDS.map((k) => z.staff[k]).join('.')}`).join(',');
    if (key === this.zonesKey) return;
    this.zonesKey = key;
    const list = this.zonesList;
    list.innerHTML = '';
    if (!zones.length) list.append(el('div', 'zones-empty', t('zones.empty')));
    for (const z of zones) {
      const card = el('div', 'zone-card');
      const top = el('div', 'zone-top');
      const dot = el('span', 'zone-dot');
      dot.style.background = `#${ZONE_COLORS[z.color].toString(16).padStart(6, '0')}`;
      const name = el('b', 'zone-name', this.zoneName(z.id));
      const size = el('span', 'zone-size', t('zones.cells').replace('{n}', String(z.cells.length)));
      const edit = el('button', 'help-btn small', `🖌️ ${t('zones.edit')}`);
      edit.addEventListener('click', () => this.editZone(z.id));
      // Deleting asks for a second tap; the zone's staff go on working the whole park.
      const del = el('button', 'help-btn small danger', '🗑️');
      del.title = t('zones.delete');
      del.addEventListener('click', () => {
        if (!del.classList.contains('armed')) {
          del.classList.add('armed');
          del.textContent = t('zones.deleteConfirm');
          return;
        }
        this.world.removeZone(z.id);
        this.renderZones();
        this.updateZonesView();
      });
      top.append(dot, name, size, edit, del);
      const staff = el('div', 'zone-staff');
      for (const kind of STAFF_KINDS) {
        const minus = el('button', 'step minus', '−');
        const plus = el('button', 'step plus', '+');
        const set = (n: number) => {
          z.staff[kind] = Math.max(0, Math.min(50, n));
          this.renderZones();
        };
        minus.addEventListener('click', () => set(z.staff[kind] - 1));
        plus.addEventListener('click', () => set(z.staff[kind] + 1));
        const stepper = el('span', 'stepper');
        stepper.append(minus, el('b', '', String(z.staff[kind])), plus);
        const row = el('div', 'zone-kind');
        const icon = el('span', 'zone-kind-icon', STAFF_ICON[kind]);
        icon.title = t(`staff.${kind}`);
        row.append(icon, stepper);
        staff.append(row);
      }
      // Painted around a ride but not over any path: its staff would have nowhere to work.
      if (z.cells.length && !this.world.zonePaths(z)) card.append(el('div', 'zone-warn', `⚠️ ${t('zones.noPath')}`));
      card.append(top, staff);
      list.append(card);
    }
  }

  /** What zone a worker works in, in a few words. */
  private zoneText(w: Worker): string {
    return w.zoneId ? this.zoneName(w.zoneId) : t('zones.all');
  }

  // ---------- worker window (RCT staff window): status, work done, patrol zone, follow, fire ----------

  onWorkerSelection(fn: (id: number | null, follow: boolean) => void): void {
    this.workerListener = fn;
  }

  showWorker(id: number): void {
    this.closeWindows();
    this.workerId = id;
    this.workerFollow = false;
    this.workerFireBtn.classList.remove('armed');
    this.openSheet(this.workerPanel);
    this.syncWorkerView();
    this.refreshWorker();
  }

  hideWorker(): void {
    if (this.workerId === null) return;
    this.workerId = null;
    this.workerFollow = false;
    this.workerPanel.hidden = true;
    this.syncWorkerView();
  }

  /** Marker and camera on the worker; their zone is shown on the map while the window is open (RCT). */
  private syncWorkerView(): void {
    this.workerFollowBtn.innerHTML = '';
    this.workerFollowBtn.append(el('span', 'icon', this.workerFollow ? '⏹' : '🎥'), el('span', '', t(this.workerFollow ? 'guest.unfollow' : 'guest.follow')));
    this.workerFollowBtn.classList.toggle('active', this.workerFollow);
    queueMicrotask(() => this.syncViewing());
    this.workerFireBtn.innerHTML = '';
    this.workerFireBtn.append(el('span', 'icon', '👋'), el('span', '', t('staff.fire')));
    this.workerFireBtn.classList.remove('armed');
    this.workerListener(this.workerId, this.workerFollow);
    this.updateZonesView();
  }

  /** What the worker is doing now, in a few words. */
  private workerStatus(w: Worker): string {
    const b = w.job >= 0 ? this.world.buildings.get(w.job) : undefined;
    const name = b ? t(`b.${b.def.id}`) : '';
    if (w.kind === 'janitor' && w.work > 0 && this.world.hasBroken(w.task)) return t('worker.fixing');
    if (w.kind === 'guard') {
      const g = w.job >= 0 ? this.sim.guest(w.job) : undefined;
      if (g) return t(w.work > 0 ? 'worker.calming' : 'worker.toCalm');
    }
    if (w.kind === 'janitor') return t(w.work > 0 ? 'worker.sweeping' : w.task >= 0 ? 'worker.toClean' : this.sim.inPatrol(w, w.cell) ? 'worker.walking' : 'worker.toZone');
    if (w.kind === 'mechanic' && b) {
      const fixing = b.phase === 'broken';
      return t(w.work > 0 ? (fixing ? 'worker.repairing' : 'worker.inspecting') : fixing ? 'worker.toRepair' : 'worker.toInspect').replace('{b}', name);
    }
    if (w.kind === 'entertainer' && w.work > 0) return t('worker.performing');
    return t(this.sim.inPatrol(w, w.cell) ? 'worker.walking' : 'worker.toZone');
  }

  private refreshWorker(): void {
    const w = this.workerId !== null ? this.sim.workers.find((o) => o.id === this.workerId) : undefined;
    if (!w) return this.hideWorker();
    this.workerTitle.textContent = `${STAFF_ICON[w.kind]} ${this.workerName(w)}`;
    const body = this.workerBody;
    body.innerHTML = '';
    const line = el('div', 'guest-status');
    line.append(el('span', 'guest-status-icon', w.work > 0 ? '🛠️' : '🚶'), el('span', '', this.workerStatus(w)));
    line.classList.add('mini-keep');
    body.append(line);
    const facts = el('div', 'guest-facts');
    const fact = (label: string, value: string) => {
      const f = el('span');
      f.append(`${label} `, el('b', '', value));
      facts.append(f);
    };
    if (w.kind === 'mechanic') {
      // Experience: stars for the level, how much faster than a newcomer, how far to the next level.
      const level = staffLevel(w.xp);
      const next = LEVEL_XP[level];
      const stars = el('span');
      stars.append(`${t('worker.level')} `, el('b', 'stars-on', '★'.repeat(level)), el('b', 'stars-off', '★'.repeat(LEVEL_XP.length - level)));
      facts.append(stars);
      fact(t('worker.speed'), `×${mechanicSpeed(w.xp).toFixed(2).replace(/\.?0+$/, '')}`);
      if (next !== undefined) fact(t('worker.toNext'), `${w.xp} / ${next}`);
      fact(t('worker.repairs'), String(w.repairs));
      fact(t('worker.inspections'), String(w.jobs));
    } else fact(t(`worker.jobs.${w.kind}`), String(w.jobs));
    // Janitors also fix what vandals smash.
    if (w.kind === 'janitor' && w.repairs) fact(t('worker.fixed'), String(w.repairs));
    fact(t('worker.wage'), `${this.price(STAFF_WAGE)}${t('perMonth')}`);
    body.append(facts);
    // The zone button: where they work; a tap moves them to the next zone.
    const label = `${t('zones.zone')}: ${this.zoneText(w)}`;
    if (this.workerZoneBtn.textContent !== `📍${label}`) {
      this.workerZoneBtn.innerHTML = '';
      this.workerZoneBtn.append(el('span', 'icon', '📍'), el('span', '', label));
    }
  }

  /** The view marks the selected guest and can follow them with the camera. */
  onGuestSelection(fn: (id: number | null, follow: boolean, firstPerson: boolean) => void): void {
    this.guestListener = fn;
  }

  showGuest(g: Guest): void {
    this.closeWindows();
    this.guestId = g.id;
    this.following = false;
    this.firstPerson = false;
    this.guestPanel.hidden = false;
    this.syncGuestView();
    this.refreshGuest();
    this.sheets.get(this.guestPanel)?.open();
  }

  hideGuest(): void {
    if (this.guestId === null) return;
    this.guestId = null;
    this.following = false;
    this.firstPerson = false;
    this.guestPanel.hidden = true;
    this.syncGuestView();
  }

  /**
   * The player moved the camera by hand: the camera stops following the guest and leaves the first-person view
   * (the guest window stays open).
   */
  stopFollowing(): void {
    if (this.workerFollow) {
      this.workerFollow = false;
      this.syncWorkerView();
    }
    if (!this.following && !this.firstPerson) return;
    this.following = false;
    this.firstPerson = false;
    this.syncGuestView();
  }

  /** The view left first person on its own (the guest left the park). */
  endFirstPerson(): void {
    if (!this.firstPerson) return;
    this.firstPerson = false;
    this.syncGuestView();
  }

  private syncGuestView(): void {
    this.followBtn.innerHTML = '';
    this.followBtn.append(el('span', 'icon', this.following ? '⏹' : '🎥'), el('span', '', t(this.following ? 'guest.unfollow' : 'guest.follow')));
    this.followBtn.classList.toggle('active', this.following);
    this.eyesBtn.innerHTML = '';
    this.eyesBtn.append(el('span', 'icon', this.firstPerson ? '⏹' : '👁️'), el('span', '', t(this.firstPerson ? 'guest.eyesOff' : 'guest.eyes')));
    this.eyesBtn.classList.toggle('active', this.firstPerson);
    this.guestListener(this.guestId, this.following, this.firstPerson);
    this.syncViewing();
  }

  /**
   * Watching a guest (following or from their eyes) or following a worker: the screen is for the view — the bottom
   * bar, the notices and the map buttons go away, and on a phone the window shrinks to a slim plaque at the top
   * (name, what they're doing, the buttons). Tapping the plaque's title brings the full window back.
   */
  private syncViewing(): void {
    const guest = this.guestId !== null && (this.following || this.firstPerson);
    const worker = this.workerId !== null && this.workerFollow;
    document.body.classList.toggle('viewing', guest || worker);
    for (const [win, on] of [[this.guestPanel, guest], [this.workerPanel, worker]] as const) {
      const sh = this.sheets.get(win);
      if (!sh || win.hidden) continue;
      if (on && sh.detent !== 'mini') sh.set('mini');
      else if (!on && sh.detent === 'mini') sh.open();
    }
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
      case 'unqueuing':
        return ['↩️', t('guest.status.unqueuing').replace('{b}', at)];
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
      case 'vandalizing':
        return ['😠', t('guest.status.vandalizing')];
      case 'listening':
        return ['👮', t('guest.status.listening')];
      default:
        if (g.lost > 0) return ['😵‍💫', t('guest.status.lost')];
        if (g.bench >= 0) return ['🚶', t('guest.status.toBench')];
        return ['🚶', at ? t('guest.status.walkingTo').replace('{b}', at) : t('guest.status.walking')];
    }
  }

  private refreshGuest(): void {
    const g = this.guestId !== null ? this.sim.guest(this.guestId) : undefined;
    if (!g || g.state === 'gone') return this.hideGuest();
    this.guestTitle.textContent = `${g.kid ? '🧒' : g.teen ? '🧑‍🎤' : g.elder ? '🧓' : '🧑'} ${t('guest.name').replace('{n}', String(g.id))}`;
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
    bar(t('guest.happiness'), g.happiness, true);
    line.classList.add('mini-keep');
    body.append(this.guestActions);
    // Needs and nausea: a two-column grid, each with its icon and name over a meter; a full meter is bad.
    const needs = el('div', 'guest-needs');
    const chip = (icon: string, title: string, v: number) => {
      const c = el('div', 'guest-need');
      const m = el('span', 'meter');
      const fill = el('i');
      const ok = 1 - v / 100;
      fill.style.width = `${Math.round(Math.max(0, Math.min(100, v)))}%`;
      fill.className = ok < 0.35 ? 'lvl-extreme' : ok < 0.6 ? 'lvl-high' : 'lvl-low';
      m.append(fill);
      c.append(el('span', 'guest-need-name', `${icon} ${title}`), m);
      needs.append(c);
    };
    for (const n of NEEDS) chip(NEED_ICONS[n], t(`guest.need.${n}`), g.needs[n]);
    chip('🤢', t('guest.need.nausea'), g.nausea);
    body.append(needs);
    // Money, what was spent and the items carried, on one line.
    const facts = el('div', 'guest-facts');
    const fact = (label: string, value: string) => {
      const f = el('span');
      f.append(`${label} `, el('b', '', value));
      facts.append(f);
    };
    fact(t('money'), this.price(Math.floor(g.money)));
    fact(t('guest.spent'), this.price(g.spent));
    const items = [g.balloon ? '🎈' : '', g.map ? '🗺️' : '', g.umbrella ? '☂️' : '', g.souvenir ? '🧢' : ''].join('');
    if (items) fact(t('guest.items'), items);
    // Who they came with: a family (kids in it) or friends.
    if (g.group) {
      const n = this.sim.guests.filter((o) => o.group === g.group).length;
      if (n > 1) {
        const members = this.sim.guests.filter((o) => o.group === g.group);
        fact(t(members.some((o) => o.kid) ? 'guest.family' : members.every((o) => o.elder) ? 'guest.couple' : 'guest.friends'), String(n));
      }
    }
    body.append(facts);
    // The last few thoughts, newest first.
    // One block, so the window's even gap between parts doesn't spread the lines apart.
    const thoughts = el('div', 'guest-thoughts');
    if (!g.thoughts.length) thoughts.append(el('div', 'fin-hint', t('guest.noThoughts')));
    for (const th of [...g.thoughts].reverse().slice(0, GUEST_THOUGHTS_SHOWN)) {
      const line = el('div', 'guest-thought');
      line.append(el('span', '', EMOTE_ICONS[th.e]), el('span', '', t(`thought.${th.e}`).replace('{b}', th.b >= 0 ? this.buildingName(th.b) : '')));
      thoughts.append(line);
    }
    body.append(thoughts);
    const sh = this.sheets.get(this.guestPanel);
    if (sh?.detent === 'peek') sh.measurePeek();
  }

  // ---------- park window: rating, its history and what lowers it ----------

  private toggleParkWindow(): void {
    this.toggleHub('park');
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
    // Park value: total, its history and what it is made of.
    const worth = el('div', 'park-rating park-value');
    const wv = el('b');
    this.parkCells.set('worth', wv);
    worth.append(el('span', '', t('value')), wv);
    const wgraph = el('div', 'park-graph');
    this.parkCells.set('worthGraph', wgraph);
    const wparts = el('div', 'fin-block');
    wparts.append(el('div', 'fin-hint', t('value.hint')));
    for (const k of VALUE_PARTS) {
      const row = el('div', 'fin-row');
      const v = el('b');
      this.parkCells.set(`worth.${k}`, v);
      row.append(el('span', '', t(`value.${k}`)), v);
      wparts.append(row);
    }
    // Awards held (RCT2): each good one draws a quarter more visitors, each bad one a quarter fewer.
    const awards = el('div', 'fin-block park-awards');
    this.parkCells.set('awards', awards);
    f.append(head, big, graph, parts, visit, awards, worth, wgraph, wparts);
    wrapBody(f);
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
    const aw = this.parkCells.get('awards')!;
    const key = JSON.stringify(this.world.awards);
    if (aw.dataset.key !== key) {
      aw.dataset.key = key;
      aw.innerHTML = '';
      aw.append(el('div', 'fin-sub', `🏆 ${t('awards.title')}`));
      if (!this.world.awards.length) aw.append(el('div', 'fin-hint', t('awards.none').replace('{n}', String(AWARD_MONTHS))));
      for (const a of this.world.awards) {
        const row = el('div', `fin-row award ${AWARD_GOOD[a.k] ? 'good' : 'bad'}`);
        const name = el('span', '');
        name.append(el('span', '', `${AWARD_ICON[a.k]} ${t(`award.${a.k}`)}`), el('small', '', t(AWARD_GOOD[a.k] ? 'awards.more' : 'awards.fewer')));
        row.append(name, el('b', '', t('awards.left').replace('{n}', String(a.months))));
        aw.append(row);
      }
    }
    const vp = this.sim.valueParts;
    this.parkCells.get('worth')!.textContent = vp ? this.price(vp.total) : '—';
    this.parkCells.get('worthGraph')!.innerHTML = valueGraph(this.world.valueHistory);
    for (const k of VALUE_PARTS) this.parkCells.get(`worth.${k}`)!.textContent = vp ? this.price(vp[k]) : '—';
  }

  // ---------- staff ----------

  private toggleStaff(): void {
    this.toggleHub('staff');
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
    hire.append(el('div', 'fin-hint', t('staff.wholePark').replace('{w}', `${this.price(STAFF_WAGE)}${t('perMonth')}`)));
    for (const kind of STAFF_KINDS) {
      const count = el('b');
      this.staffCells.set(kind, count);
      const minus = el('button', 'step minus', '−');
      const plus = el('button', 'step plus', '+');
      const set = (k: StaffKind, n: number) => {
        this.world.hired[k] = Math.max(0, Math.min(50, n));
        this.refreshStaff();
      };
      minus.addEventListener('click', () => set(kind, this.world.hired[kind] - 1));
      plus.addEventListener('click', () => set(kind, this.world.hired[kind] + 1));
      const stepper = el('span', 'stepper');
      stepper.append(minus, count, plus);
      hire.append(optRow(`${STAFF_ICON[kind]} ${t(`staff.${kind}`)}`, t(`staff.${kind}.hint`), stepper));
    }
    f.append(hire);
    // Work zones are in their own window (Planet Coaster style).
    const zones = el('button', 'help-btn purple zones-open');
    const zonesLabel = el('span', '');
    this.staffCells.set('zones', zonesLabel);
    zones.append(el('span', 'icon', '🗺️'), zonesLabel, el('span', 'row-open', '›'));
    zones.addEventListener('click', () => this.openZones());
    f.append(zones);
    // What there is for them to do: small tiles, two in a row (like the building window).
    const dirt = el('div', 'ctx-facts staff-facts');
    for (const key of ['litter', 'vomit', 'fullBins', 'smashed', 'broken', 'overdue']) {
      const tile = el('div', 'ctx-tile');
      const v = el('b', 'ctx-tile-value');
      this.staffCells.set(key, v);
      tile.append(el('span', 'ctx-tile-label', t(`dirt.${key}`)), v);
      dirt.append(tile);
    }
    f.append(dirt);
    wrapBody(f);
    return f;
  }

  private refreshStaff(): void {
    for (const kind of STAFF_KINDS) this.staffCells.get(kind)!.textContent = String(this.world.hired[kind]);
    const inZones = this.world.zones.reduce((n, z) => n + STAFF_KINDS.reduce((s, k) => s + z.staff[k], 0), 0);
    this.staffCells.get('zones')!.textContent = this.world.zones.length ? t('zones.summary').replace('{z}', String(this.world.zones.length)).replace('{n}', String(inZones)) : t('zones');
    const d = this.world.dirtStats();
    this.staffCells.get('litter')!.textContent = this.fmt.format(d.litter);
    this.staffCells.get('vomit')!.textContent = this.fmt.format(d.vomit);
    this.staffCells.get('fullBins')!.textContent = `${d.fullBins} / ${d.bins}`;
    const rides = [...this.world.buildings.values()].filter((b) => b.def.category === 'ride');
    this.staffCells.get('broken')!.textContent = `${rides.filter((b) => b.phase === 'broken').length} / ${rides.length}`;
    this.staffCells.get('smashed')!.textContent = String(this.world.brokenCount());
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
    const repay = el('button', 'chip-btn act green', `${t('fin.repay')} ${this.fmt.format(LOAN_STEP)}`);
    const borrow = el('button', 'chip-btn act orange', `${t('fin.borrow')} ${this.fmt.format(LOAN_STEP)}`);
    this.finCells.set('repay', repay);
    this.finCells.set('borrow', borrow);
    repay.addEventListener('click', () => this.world.repay() && this.refreshFinance());
    borrow.addEventListener('click', () => this.world.borrow() && this.refreshFinance());
    const loanBtns = el('span', 'opt-btns');
    loanBtns.append(repay, borrow);
    const loanCtrl = el('span', 'opt-stack');
    loanCtrl.append(loanValue, loanBtns);
    opts.append(optRow(t('fin.loan'), t('fin.loanHint'), loanCtrl));

    // What the park charges for — entry or rides, not both (RCT2).
    const pay = el('div', 'brush-mode');
    for (const entry of [false, true]) {
      const b = el('button', '', entry ? `🎟️ ${t('fin.payEntry')}` : `🎠 ${t('fin.payRides')}`);
      b.addEventListener('click', () => {
        this.world.setPayEntry(entry);
        // Switching to entry: start from what the rides are worth to visitors.
        if (entry && !this.world.entranceFee) this.world.entranceFee = Math.max(1, Math.min(MAX_ENTRANCE_FEE, this.sim.valueForMoney()));
        this.panelKey = '';
        this.refreshFinance();
      });
      this.finCells.set(`pay.${entry}`, b);
      pay.append(b);
    }
    opts.append(optRow(t('fin.payFor'), t('fin.payForHint'), pay));

    const feeValue = el('b');
    this.finCells.set('fee', feeValue);
    const minus = el('button', 'step minus', '−');
    const plus = el('button', 'step plus', '+');
    this.finCells.set('feeMinus', minus);
    this.finCells.set('feePlus', plus);
    const setFee = (v: number) => {
      this.world.entranceFee = Math.max(0, Math.min(MAX_ENTRANCE_FEE, v));
      this.refreshFinance();
    };
    minus.addEventListener('click', () => setFee(this.world.entranceFee - 1));
    plus.addEventListener('click', () => setFee(this.world.entranceFee + 1));
    const stepper = el('span', 'stepper');
    stepper.append(minus, feeValue, plus);
    const feeRow = optRow(t('fin.fee'), t('fin.feeHint'), stepper);
    // What visitors accept as an entrance fee for the rides the park has now (refreshFinance fills it in).
    this.finCells.set('feeHint', feeRow.querySelector('.opt-hint') as HTMLElement);
    opts.append(feeRow);

    f.append(opts);
    // Marketing (RCT2: a tab of the finance window).
    this.mkBox = el('div', 'opts marketing');
    f.append(this.mkBox);
    wrapBody(f);
    return f;
  }

  /**
   * Marketing block: weeks to run, one row per campaign kind the park can run now (with a ride / stall picker where
   * needed) and a start button with the total price; running campaigns show the weeks left instead.
   */
  private renderMarketing(): void {
    const w = this.world;
    const rides = [...w.buildings.values()].filter((b) => b.def.category === 'ride');
    const stalls = [...new Set([...w.buildings.values()].filter((b) => b.def.category === 'shop' && (b.def.satisfies.hunger || b.def.satisfies.thirst)).map((b) => b.def.id))];
    const key = JSON.stringify([w.payEntry, this.mkWeeks, w.campaigns.map((c) => [c.k, Math.ceil(c.days / DAYS_PER_WEEK)]), rides.map((b) => b.id), stalls, Math.floor(w.money / 50)]);
    if (key === this.mkKey) return;
    this.mkKey = key;
    const box = this.mkBox;
    box.innerHTML = '';
    box.append(el('div', 'fin-sub', `📣 ${t('mk.title')}`));
    const weeks = el('b', '', t('mk.weeks').replace('{n}', String(this.mkWeeks)));
    const minus = el('button', 'step minus', '−');
    const plus = el('button', 'step plus', '+');
    minus.disabled = this.mkWeeks <= 1;
    plus.disabled = this.mkWeeks >= MAX_WEEKS;
    const setWeeks = (n: number) => {
      this.mkWeeks = Math.max(1, Math.min(MAX_WEEKS, n));
      this.renderMarketing();
    };
    minus.addEventListener('click', () => setWeeks(this.mkWeeks - 1));
    plus.addEventListener('click', () => setWeeks(this.mkWeeks + 1));
    const stepper = el('span', 'stepper');
    stepper.append(minus, weeks, plus);
    box.append(optRow(t('mk.duration'), t('mk.durationHint'), stepper));
    for (const k of CAMPAIGN_KINDS) {
      if (!campaignAllowed(k, w.payEntry)) continue;
      const running = w.campaigns.find((c) => c.k === k);
      const ctrl = el('span', 'opt-stack');
      const target = campaignTarget(k);
      let pick: HTMLSelectElement | null = null;
      if (target && !running) {
        pick = el('select', 'mk-pick') as HTMLSelectElement;
        const options = target === 'ride'
          ? rides.map((b) => [String(b.id), `${b.def.icon} ${t(`b.${b.def.id}`)}`])
          : stalls.map((id) => [id, `${BUILDING_BY_ID.get(id)!.icon} ${t(`b.${id}`)}`]);
        for (const [v, label] of options) {
          const o = el('option', '', label) as HTMLOptionElement;
          o.value = v;
          pick.append(o);
        }
        const kept = this.mkTarget.get(k);
        if (kept && options.some(([v]) => v === kept)) pick.value = kept;
        const sel = pick;
        sel.addEventListener('change', () => this.mkTarget.set(k, sel.value));
        if (options.length) ctrl.append(sel);
      }
      const cost = CAMPAIGN_WEEK_COST[k] * this.mkWeeks;
      if (running) {
        const on = running.b !== undefined ? w.buildings.get(running.b) : undefined;
        const what = on ? `${on.def.icon} ${t(`b.${on.def.id}`)} · ` : running.d ? `${BUILDING_BY_ID.get(running.d)?.icon ?? ''} ${t(`b.${running.d}`)} · ` : '';
        ctrl.append(el('b', 'mk-on', `${what}${t('mk.left').replace('{n}', String(Math.ceil(running.days / DAYS_PER_WEEK)))}`));
      } else {
        const start = el('button', 'chip-btn act green', `▶ ${this.price(cost)}`) as HTMLButtonElement;
        start.disabled = w.money < cost || (!!target && !pick?.options.length);
        start.addEventListener('click', () => {
          const v = pick?.value;
          if (target && !v) return;
          const ok = w.startCampaign(k, this.mkWeeks, target === 'ride' ? { b: Number(v) } : target === 'stall' ? { d: v } : undefined);
          if (ok) this.toast(`📣 ${t(`mk.${k}`)}`);
          this.mkKey = '';
          this.refreshFinance();
        });
        ctrl.append(start);
      }
      box.append(optRow(t(`mk.${k}`), `${t(`mk.${k}.hint`)} · ${this.price(CAMPAIGN_WEEK_COST[k])}${t('perWeek')}`, ctrl));
    }
  }

  // ---------- research window ----------

  private toggleResearch(): void {
    this.toggleHub('research');
  }

  /**
   * Research window (🔬 in the top bar): a card with what is being researched (a mystery until stage 3), the stage,
   * a progress bar and when it opens; then the funding stepper and the category toggles. Built once, refreshed.
   */
  private buildResearch(): HTMLElement {
    const f = el('div', 'finance research-win');
    const head = el('div', 'panel-head', `🔬 ${t('fin.research')}`);
    const close = el('button', 'panel-close', '✕');
    close.addEventListener('click', () => (f.hidden = true));
    head.append(close);
    f.append(head);
    const res = el('div', 'opts first');
    const card = el('div', 'res-card');
    const cardIcon = el('div', 'res-card-icon');
    const cardBody = el('div', 'res-card-body');
    const cardTitle = el('div', 'res-card-title');
    const cardStage = el('div', 'res-card-stage');
    const bar = el('div', 'res-bar');
    const barFill = el('div', 'res-bar-fill');
    const barPct = el('span', 'res-bar-pct');
    bar.append(barFill, barPct);
    const cardEta = el('div', 'res-card-eta');
    cardBody.append(cardTitle, cardStage, bar, cardEta);
    card.append(cardIcon, cardBody);
    res.append(card);
    for (const [k, v] of Object.entries({ resCard: card, resIcon: cardIcon, resTitle: cardTitle, resStage: cardStage, resBar: bar, resFill: barFill, resPct: barPct, resEta: cardEta })) {
      this.resCells.set(k, v);
    }

    const resValue = el('b');
    this.resCells.set('research', resValue);
    const rMinus = el('button', 'step minus', '−');
    const rPlus = el('button', 'step plus', '+');
    const setFunding = (v: number) => {
      this.world.research.funding = Math.max(0, Math.min(3, v)) as Funding;
      this.refreshResearch();
    };
    rMinus.addEventListener('click', () => setFunding(this.world.research.funding - 1));
    rPlus.addEventListener('click', () => setFunding(this.world.research.funding + 1));
    this.resCells.set('resMinus', rMinus);
    this.resCells.set('resPlus', rPlus);
    const rStepper = el('span', 'stepper');
    rStepper.append(rMinus, resValue, rPlus);
    const fundRow = optRow(t('fin.research.funding'), '', rStepper);
    this.resCells.set('resCost', fundRow.querySelector('.opt-hint') as HTMLElement);
    res.append(fundRow);

    // Research priorities: one toggle per build-menu category; the next item comes from the checked ones.
    const cats = el('div', 'res-cats');
    for (const cat of RESEARCH_CATEGORIES) {
      // Icon over a short label: the four always fit in one row.
      const b = el('button', 'chip-btn res-cat');
      b.append(el('span', 'res-cat-icon', MENU_ICONS[cat]), el('span', 'res-cat-name', cat === 'food' ? t('menu.food.short') : t(`menu.${cat}`)));
      b.addEventListener('click', () => {
        // The last checked category can't be turned off (setCategory refuses): at least one stays on.
        setResearchCategory(this.world.research, cat, !this.world.research.categories.has(cat));
        this.refreshResearch();
      });
      this.resCells.set(`cat.${cat}`, b);
      cats.append(b);
    }
    const catRow = el('div', 'opt res-cats-row');
    const catText = el('div', 'opt-text');
    catText.append(el('span', 'opt-label', t('fin.research.priorities')), el('span', 'opt-hint', t('fin.research.prioritiesHint')));
    catRow.append(catText, cats);
    res.append(catRow);
    f.append(res);
    wrapBody(f);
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
    put('sum.in', totalIncome(now));
    put('sum.out', totalExpense(now), -1);
    put('sum.profit', totalIncome(now) - totalExpense(now));
    put('sum.prev', prev && totalIncome(prev) - totalExpense(prev));
    this.finCells.get('loan')!.textContent = `${this.fmt.format(this.world.loan)} / ${this.fmt.format(MAX_LOAN)}`;
    (this.finCells.get('repay') as HTMLButtonElement).disabled = this.world.loan < LOAN_STEP || this.world.money < LOAN_STEP;
    (this.finCells.get('borrow') as HTMLButtonElement).disabled = this.world.loan + LOAN_STEP > MAX_LOAN;
    const entry = this.world.payEntry;
    for (const v of [false, true]) this.finCells.get(`pay.${v}`)!.classList.toggle('on', v === entry);
    this.finCells.get('fee')!.textContent = entry && this.world.entranceFee ? this.price(this.world.entranceFee) : t('free');
    (this.finCells.get('feeMinus') as HTMLButtonElement).disabled = !entry || this.world.entranceFee <= 0;
    (this.finCells.get('feePlus') as HTMLButtonElement).disabled = !entry || this.world.entranceFee >= MAX_ENTRANCE_FEE;
    this.finCells.get('feeHint')!.textContent = entry
      ? t('fin.feeComfort').replace('{c}', this.price(this.sim.valueForMoney()))
      : t('fin.feeOff');
    this.renderMarketing();
  }

  private refreshResearch(): void {
    const r = this.world.research;
    const cur = currentResearch(r);
    const cell = (k: string) => this.resCells.get(k)!;
    cell('research').textContent = t(`fin.funding.${r.funding}`);
    (cell('resMinus') as HTMLButtonElement).disabled = r.funding <= 0;
    (cell('resPlus') as HTMLButtonElement).disabled = r.funding >= 3;
    cell('resCost').textContent = !cur
      ? t('fin.research.fundingDone')
      : r.funding
        ? t('fin.research.fundingHint').replace('{c}', this.price(FUNDING_COST[r.funding]))
        : t('fin.research.fundingOff');
    // Card: until stage 3 only the kind of building is known (a "?" icon, no date); then its icon, name and months.
    const card = cell('resCard');
    card.classList.toggle('done', !cur);
    card.classList.toggle('stopped', !!cur && !r.funding);
    cell('resBar').hidden = !cur;
    cell('resStage').hidden = !cur;
    if (!cur) {
      cell('resIcon').textContent = '✅';
      cell('resTitle').textContent = t('fin.researchDone');
      cell('resEta').textContent = t('fin.research.doneHint');
    } else {
      const known = researchRevealed(r);
      const st = researchStage(r);
      const pct = Math.floor(researchProgress(r) * 100);
      const left = monthsLeft(r);
      cell('resIcon').textContent = known ? BUILDING_BY_ID.get(cur.id)!.icon : '❓';
      cell('resTitle').textContent = known ? t(`b.${cur.id}`) : t(`fin.research.kind.${researchCategoryOf(cur.id)}`);
      cell('resStage').textContent = t('fin.research.stageOf').replace('{n}', String(st + 1)).replace('{s}', t(`fin.research.stage.${st}`));
      cell('resFill').style.width = `${pct}%`;
      cell('resPct').textContent = `${pct} %`;
      cell('resEta').textContent = !r.funding
        ? t('fin.research.stopped')
        : known
          ? t('fin.research.eta').replace('{m}', String(Math.max(1, Math.ceil(left))))
          : t('fin.research.etaSecret');
    }
    // Priority toggles: on/off; a category with nothing left to research is greyed out with a check mark.
    for (const cat of RESEARCH_CATEGORIES) {
      const b = cell(`cat.${cat}`) as HTMLButtonElement;
      const left = hasResearchLeft(r, cat);
      b.disabled = !left;
      b.classList.toggle('on', left && r.categories.has(cat));
      b.title = t(left ? 'fin.research.toggleHint' : 'fin.research.catDone');
    }
  }

  // ---------- management hub: money, loan, entry, ads, research, staff, park — one window, a tab each ----------

  /**
   * Built from the old windows: their parts move into the hub's tabs (the cells they fill stay the same, so their
   * refresh code still works). Money gets a short summary on top and the full table folded under it.
   */
  private buildHub(): HTMLElement {
    const f = el('div', 'finance hub');
    const head = el('div', 'panel-head', `📊 ${t('hub.title')}`);
    const close = el('button', 'panel-close', '✕');
    close.addEventListener('click', () => (f.hidden = true));
    head.append(close);
    const tabs = el('div', 'hub-tabs');
    dragScroll(tabs);
    for (const tab of HUB_TABS) {
      const b = el('button', 'hub-tab');
      b.append(el('span', 'hub-tab-icon', HUB_ICONS[tab]), el('span', '', t(`hub.${tab}`)));
      b.addEventListener('click', () => this.setHubTab(tab));
      this.hubTabs.set(tab, b);
      tabs.append(b);
    }
    const body = el('div', 'win-body');
    const pane = (tab: HubTab, ...nodes: Node[]) => {
      const p = el('div', 'hub-pane');
      p.append(...nodes);
      this.hubPanes.set(tab, p);
      body.append(p);
    };
    const finBody = this.finance.querySelector('.win-body')!;
    const table = finBody.querySelector('.fin-table')!;
    const rows = [...finBody.querySelectorAll(':scope > .opts > .opt')];
    // Money: this month's income, spending and profit, last month's profit; the table by item folded below.
    const sum = el('div', 'ctx-facts fin-sum');
    for (const k of ['in', 'out', 'profit', 'prev']) {
      const tile = el('div', 'ctx-tile');
      const v = el('b', 'ctx-tile-value');
      this.finCells.set(`sum.${k}`, v);
      tile.append(el('span', 'ctx-tile-label', t(`hub.sum.${k}`)), v);
      sum.append(tile);
    }
    const details = el('details', 'fin-details');
    details.append(el('summary', '', t('hub.byItem')), table);
    pane('money', sum, details);
    const box = (...nodes: Element[]) => {
      const o = el('div', 'opts first');
      o.append(...nodes);
      return o;
    };
    pane('loan', box(rows[0]));
    pane('entry', box(rows[1], rows[2]));
    pane('ads', this.mkBox);
    const take = (win: HTMLElement) => [...win.querySelector('.win-body')!.childNodes];
    pane('research', ...take(this.researchPanel));
    pane('staff', ...take(this.staffPanel));
    pane('park', ...take(this.parkPanel));
    f.append(head, tabs, body);
    return f;
  }

  /** Opens the hub at a tab; the same tab again closes it. */
  private toggleHub(tab: HubTab): void {
    const open = this.hub.hidden || this.hubTab !== tab;
    this.closeWindows();
    if (!open) return;
    this.openSheet(this.hub);
    this.setHubTab(tab);
  }

  private setHubTab(tab: HubTab): void {
    this.hubTab = tab;
    for (const [k, b] of this.hubTabs) b.classList.toggle('on', k === tab);
    for (const [k, p] of this.hubPanes) p.hidden = k !== tab;
    this.hubTabs.get(tab)!.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.hub.querySelector('.win-body')!.scrollTop = 0;
    this.refreshHub();
  }

  private refreshHub(): void {
    const tab = this.hubTab;
    if (tab === 'research') this.refreshResearch();
    else if (tab === 'staff') this.refreshStaff();
    else if (tab === 'park') this.refreshParkWindow();
    else this.refreshFinance();
  }

  /** Shows a window; on a phone as a sheet at its starting height. */
  private openSheet(win: HTMLElement): void {
    win.hidden = false;
    this.sheets.get(win)?.open();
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
    dragScroll(bar);
    bar.append(this.toolButton('pan', '✋', t('tool.pan')), el('div', 'bar-sep'));
    for (const id of Object.keys(MENU) as MenuId[]) {
      const b = el('button', 'tool menu-btn');
      b.title = t(`menu.${id}`);
      // The bar shows a short label (the menu title stays full).
      b.append(iconSpan('icon', MENU_ICONS[id]), el('span', 'name', id === 'food' ? t('menu.food.short') : t(`menu.${id}`)));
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
    // The build menu replaces any open window: only one is ever open.
    if (id) this.closeWindows();
    this.openMenu = id;
    this.menu.hidden = !id;
    if (id) this.renderMenu(id);
    this.syncMenuButtons();
  }

  private syncMenuButtons(): void {
    const toolMenu = PATH_ITEM_NAME[this.tool] ? 'paths' : BUILDING_BY_ID.get(this.tool)?.menu;
    for (const [id, b] of this.menuButtons) b.classList.toggle('active', id === this.openMenu || id === toolMenu);
  }

  private renderMenu(id: MenuId): void {
    this.menu.innerHTML = '';
    this.cards.clear();
    const head = el('div', 'menu-head');
    head.append(iconSpan('menu-head-icon', MENU_ICONS[id]), ` ${t(`menu.${id}`)}`);
    const close = el('button', 'menu-close', '✕');
    close.addEventListener('click', () => this.toggleMenu(null));
    head.append(close);
    this.menu.append(head);
    // Groups one under another (a title over each when there is more than one), each group a single row of cards
    // that scrolls sideways — finger, trackpad, the mouse wheel, or dragging with the mouse.
    const addRow = (cards: HTMLElement[]) => {
      const row = el('div', 'menu-grid');
      row.append(...cards);
      row.addEventListener(
        'wheel',
        (e) => {
          if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || row.scrollWidth <= row.clientWidth) return;
          row.scrollLeft += e.deltaY;
          e.preventDefault();
        },
        { passive: false },
      );
      dragScroll(row);
      this.menu.append(row);
    };
    if (id === 'paths') {
      for (const group of PATH_GROUPS) {
        this.menu.append(el('div', 'menu-sub', t(`sub.${group}`)));
        addRow(PATH_ITEMS.filter((p) => p.group === group).map((p) => this.pathItemCard(p.id, p.icon, t(PATH_ITEM_NAME[p.id]), p.cost, t(p.hint))));
      }
    }
    const groups = MENU[id].filter((sub) => BUILDINGS.some((d) => d.menu === id && d.sub === sub && this.listed(d)));
    for (const sub of groups) {
      if (groups.length > 1) this.menu.append(el('div', 'menu-sub', t(`sub.${sub}`)));
      const cards = BUILDINGS.filter((d) => d.menu === id && d.sub === sub && this.listed(d)).map((d) => this.card(d));
      // Coasters: the ready-made one and "build your own" (RCT: designs and the track builder side by side).
      if (id === 'rides' && sub === 'coaster') cards.push(this.builderCard());
      addRow(cards);
    }
    wrapBody(this.menu);
    this.refreshAffordability();
  }

  private pathItemCard(id: Tool, icon: string, name: string, cost: number, hint: string): HTMLButtonElement {
    const c = el('button', 'card');
    c.classList.toggle('active', this.tool === id);
    c.append(iconSpan('icon', icon), el('span', 'name', name));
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

  /** Whether the build menu lists a building: all of them (not yet researched ones greyed, see `card`). */
  /**
   * The coaster builder's panel (RCT style, piece by piece): before the station — a hint to tap a tile; then the
   * station's length and heading (while it is all there is), the pieces (greyed where they can't go), take the last
   * one back, the gates' side, the price so far and — once the track is back in the station — the test run's ratings
   * and "open".
   */
  private renderBuilder(): void {
    const b = this.builder;
    const st = b?.status() ?? null;
    this.selected.hidden = false;
    this.selected.innerHTML = '';
    this.selected.classList.add('builder');
    const text = el('div', 'builder-text');
    const info = el('div', 'selected-info');
    info.append(el('b', '', `🛠️ ${t('b.track')}`));
    if (st) info.append(el('span', 'cost', ` ${this.price(st.cost)}`));
    text.append(info);
    let hint = t('track.hint.station');
    if (st?.closed) {
      hint = st.ratings
        ? t('track.ratings').replace('{e}', st.ratings.excitement.toFixed(1)).replace('{i}', st.ratings.intensity.toFixed(1)).replace('{n}', st.ratings.nausea.toFixed(1))
        : t('track.stalls');
    } else if (st) hint = t(st.onlyStation ? 'track.hint.first' : 'track.hint.build');
    text.append(el('div', 'selected-hint', hint));
    const cancel = el('button', 'selected-cancel', '✕');
    cancel.title = t('cancel');
    cancel.addEventListener('click', () => this.setTool('pan'));
    if (!b || !st) {
      this.selected.append(text, cancel);
      return;
    }
    const pieces = el('div', 'track-pieces');
    // The station: shorter / longer (the train has one car fewer than the station has pieces), turned — only while it
    // is all there is; the buttons stay in place after that (greyed), so the pieces never move under the finger.
    const minus = el('button', 'track-btn', '−');
    minus.addEventListener('click', () => b.resizeStation(-1));
    const len = el('span', 'track-len', t('track.station').replace('{n}', String(st.stationLength)));
    const plus = el('button', 'track-btn', '+');
    plus.addEventListener('click', () => b.resizeStation(1));
    const turn = el('button', 'track-btn', '⟳');
    turn.title = t('turn.building');
    turn.addEventListener('click', () => b.rotate());
    for (const x of [minus, plus, turn]) x.disabled = !st.onlyStation;
    pieces.append(minus, len, plus, turn);
    for (const k of PIECES) {
      const btn = el('button', 'track-btn piece');
      btn.append(el('span', 'icon', PIECE_ICON[k]), el('span', 'label', t(`track.piece.${k}`)));
      btn.disabled = !!st.blocked[k];
      btn.title = st.blocked[k] ? t(`track.err.${st.blocked[k]}`) : t(`track.piece.${k}`);
      btn.addEventListener('click', () => {
        const err = b.add(k);
        if (err) this.toast(t(`track.err.${err}`));
      });
      pieces.append(btn);
    }
    const undo = el('button', 'track-btn', '⌫');
    undo.title = t('track.undo');
    undo.addEventListener('click', () => b.undo());
    const side = el('button', 'track-btn', '⇄');
    side.title = t('track.side');
    side.addEventListener('click', () => b.flipSide());
    pieces.append(undo, side);
    const open = el('button', 'selected-cancel selected-done', `✓ ${t('track.open')}`);
    open.disabled = !st.closed || !st.ratings;
    open.addEventListener('click', () => {
      const err = b.open();
      if (err) return this.toast(t(`err.${err}`));
      this.toast(`🎢 ${t('track.opened')}`);
      this.setTool('pan');
    });
    this.selected.append(text, pieces, open, cancel);
  }

  private listed(d: BuildingDef): boolean {
    return !d.hidden;
  }

  /** The "own coaster" card: opens the builder (once coasters are researched). */
  private builderCard(): HTMLButtonElement {
    const c = el('button', 'card');
    c.classList.toggle('active', this.tool === COASTER_TOOL);
    const locked = !isUnlocked(this.world.research, 'coaster');
    c.classList.toggle('locked', locked);
    c.append(el('span', 'icon', '🛠️'), el('span', 'name', t('b.track')));
    const meta = el('span', 'meta');
    meta.append(el('span', 'size', t(locked ? 'fin.research.locked' : 'track.card')));
    c.append(meta);
    c.addEventListener('click', () => {
      if (locked) return this.toggleResearch();
      this.setTool(COASTER_TOOL);
      this.toggleMenu(null);
    });
    this.cards.set(COASTER_TOOL, c);
    return c;
  }

  private card(d: BuildingDef): HTMLButtonElement {
    const c = el('button', 'card');
    c.classList.toggle('active', this.tool === d.id);
    const r = this.world.research;
    if (!isUnlocked(r, d.id)) {
      // Not researched yet: greyed, can't be built; a tap opens the research window. The one being researched says
      // "soon" only at the last stage (before that what is being researched stays a surprise there too).
      const soon = researchRevealed(r) && currentResearch(r)?.id === d.id;
      c.classList.add('locked');
      c.append(el('span', 'icon', d.icon), el('span', 'name', t(`b.${d.id}`)));
      const meta = el('span', 'meta');
      meta.append(el('span', 'cost', this.price(d.cost)), el('span', 'size', t(soon ? 'fin.research.next' : 'fin.research.locked')));
      c.append(meta);
      c.addEventListener('click', () => this.toggleResearch());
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

  /** Chip element with the price of the selected path item; shows the whole line's price while one is drawn. */
  private selectedCost: HTMLElement | null = null;

  /** While a path/queue line is drawn: its price in the chip (null — back to the price per tile). */
  showLineCost(cost: number | null): void {
    const c = this.selectedCost;
    const item = PATH_ITEMS.find((p) => p.id === this.tool);
    if (!c || !item) return;
    c.textContent = cost === null ? ` ${this.price(item.cost)}` : ` ${t('selected.lineCost').replace('{c}', this.price(cost))}`;
    c.classList.toggle('expensive', cost !== null && cost > this.world.money);
  }

  /** Chip above the bar with the building being placed and a cancel button. */
  private renderSelected(): void {
    this.selectedCost = null;
    if (this.tool === COASTER_TOOL) return this.renderBuilder();
    this.selected.classList.remove('builder');
    const d = BUILDING_BY_ID.get(this.tool);
    const item = PATH_ITEMS.find((p) => p.id === this.tool);
    const zone = this.tool === 'zone' ? this.editingZone() : undefined;
    this.selected.hidden = !d && !item && !zone;
    this.selected.innerHTML = '';
    if (zone) {
      // Painting a work zone: which, how big, how to paint; "done" goes back to the zones window.
      const text = el('div');
      const info = el('div', 'selected-info');
      info.append(el('b', '', `🖌️ ${this.zoneName(zone.id)}`), el('span', 'cost', ` · ${t('zones.cells').replace('{n}', String(zone.cells.length))}`));
      text.append(info, el('div', 'selected-hint', t('zones.brushHint')));
      // Paint / erase: two halves of one switch, the chosen one lit.
      const mode = el('div', 'brush-mode');
      for (const erase of [false, true]) {
        const b = el('button', erase === this.zoneErase ? 'on' : '', erase ? `🧽 ${t('zones.erase')}` : `🖌️ ${t('zones.paint')}`);
        b.addEventListener('click', () => {
          this.zoneErase = erase;
          this.renderSelected();
        });
        mode.append(b);
      }
      const undo = el('button', 'selected-turn', '↩');
      undo.title = t('zones.undo');
      undo.disabled = !this.zoneUndo.length;
      undo.addEventListener('click', () => this.undoZone());
      const done = el('button', 'selected-cancel selected-done', `✓ ${t('zones.done')}`);
      done.addEventListener('click', () => this.finishZone());
      this.selected.append(text, mode, undo, done);
      return;
    }
    if (item) {
      // Path tools: what is being laid, how, and a cancel button.
      const text = el('div');
      const info = el('div', 'selected-info');
      const cost = el('span', 'cost', ` ${this.price(item.cost)}`);
      this.selectedCost = cost;
      const title = el('b');
      title.append(iconSpan('', item.icon), ` ${t(PATH_ITEM_NAME[item.id])}`);
      info.append(title, cost);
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
    // Builds the building where it is drawn (a finger can also tap the building itself).
    const ok = el('button', 'selected-turn selected-ok', '✓');
    ok.title = t('place.here');
    ok.addEventListener('click', () => this.emit('placeHere'));
    this.selected.append(text, turn, ok, cancel);
  }

  price(n: number): string {
    return `${this.fmt.format(n)} $`;
  }

  private refreshAffordability(): void {
    for (const [id, c] of this.cards) c.classList.toggle('expensive', (BUILDING_BY_ID.get(id)?.cost ?? 0) > this.world.money);
  }

  // ---------- periodic refresh ----------

  /** Research item whose greyed card says "soon" (null — none), to redraw the menu when it changes. */
  private shownResearch: string | null = null;

  private refresh(): void {
    // A window or the build menu is open: on a phone the notices would lie over it (CSS hides them then).
    const open = [this.hub, this.zonesPanel, this.helpPanel, this.noticesPanel, this.guestPanel, this.workerPanel, this.panel, this.menu].some((p) => !p.hidden);
    this.hint.classList.toggle('under-window', open);
    this.noticeBadge.classList.toggle('under-window', open);
    // Newly researched buildings: a toast each, and the open build menu shows them unlocked.
    const done = this.world.researched.splice(0);
    for (const id of done) this.toast(`🔬 ${t('toast.researched').replace('{b}', t(`b.${id}`))}`);
    for (const e of this.sim.levelUpToasts.splice(0)) {
      const w = this.sim.workers.find((o) => o.id === e.worker);
      if (w) this.toast(`⭐ ${t('toast.levelUp').replace('{w}', this.workerName(w)).replace('{n}', String(e.level))}`);
    }
    // The open build menu also changes when the item being researched gets its name (its card says "soon").
    const shown = researchRevealed(this.world.research) ? currentResearch(this.world.research)!.id : null;
    if ((done.length || shown !== this.shownResearch) && this.openMenu) this.renderMenu(this.openMenu);
    this.shownResearch = shown;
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
    const season = el('span', 'hud-season', `${SEASON_ICON[this.world.season]} `);
    season.title = t(`fin.season.${this.world.season}`);
    this.date.append(season, `${this.world.dayOfMonth} ${t(`month.${m % 12}`)}`, el('span', 'hud-year', ` · ${t('year')} ${Math.floor(m / 12) + 1}`));
    if (!this.hub.hidden) this.refreshHub();
    if (this.tool === 'zone' && !this.editingZone()) this.setTool('pan');
    if (!this.zonesPanel.hidden) this.renderZones();
    this.updateZonesView();
    if (this.guestId !== null) this.refreshGuest();
    if (this.workerId !== null) this.refreshWorker();
    this.rating.textContent = this.sim.ratingParts ? String(this.world.parkRating) : '—';
    this.rating.parentElement!.classList.toggle('negative', !!this.sim.ratingParts && this.world.parkRating < LOW_RATING);
    this.guests.textContent = this.fmt.format(this.sim.guests.length);
    this.mood.textContent = this.sim.guests.length ? `${Math.round(this.sim.averageHappiness())}%` : '—';
    this.refreshAffordability();
    // A new award: announced (good ones with a trophy, bad ones as a warning).
    for (let k = this.sim.awardEvents.shift(); k; k = this.sim.awardEvents.shift()) {
      this.toast(`${AWARD_GOOD[k] ? '🏆' : '⚠️'} ${t(AWARD_GOOD[k] ? 'awards.got' : 'awards.gotBad').replace('{a}', t(`award.${k}`))}`);
    }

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
    // Full ride lines: counted by the guests they turned away (RCT: walking up to a full line is no thought).
    const away = this.sim.turnedAwayCount(COMPLAINT_WINDOW).count;
    if (away >= enough) complaints.push([away, ['queueFull', NOTICE_ICONS.queueFull!, `${t('warn.queueFull')} · 👥 ${away}`]]);
    complaints.sort((a, b) => b[0] - a[0]);
    const notes: Notice[] = complaints.map((c) => c[1]);
    if (recent(this.sim.lastFeeTooHigh)) notes.push(['fee', '🎟️', t('warn.fee')]);
    // Vandals smashed something lately, or smashed things still stand unrepaired.
    if (recent(this.sim.lastVandalism, 20) || recent(this.sim.lastVandalized)) notes.push(['vandalism', '🏚️', t(this.world.staffCount('guard') ? 'warn.vandalismMore' : 'warn.vandalism')]);
    if ([...this.world.buildings.values()].some((b) => b.phase === 'broken')) {
      notes.push(['broken', '🔧', t(this.world.staffCount('mechanic') ? 'warn.brokenWait' : 'warn.broken')]);
    }

    if (hasRide && this.sim.ratingParts && this.world.parkRating < LOW_RATING) notes.push(['lowRating', '⭐', t('warn.lowRating')]);
    if (this.sim.breakdownCount !== this.breakdownsSeen) {
      this.breakdownsSeen = this.sim.breakdownCount;
      const b = this.sim.lastBreakdown;
      if (b && this.world.buildings.has(b.id)) this.toast(`🔧 ${t(b.breakdown === 'stop' ? 'toast.stopped' : 'toast.broken')}: ${t(`b.${b.def.id}`)}`);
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
      for (const list of [this.hint, this.noticeList]) {
        notes.forEach(([, , text], i) => {
          const span = list.children[i]?.querySelector('.notice-text');
          if (span && span.textContent !== text) span.textContent = text;
        });
      }
      return;
    }
    this.noticesKey = key;
    this.hint.innerHTML = '';
    this.noticeList.innerHTML = '';
    for (const list of [this.hint, this.noticeList]) {
      for (const [id, icon, text] of notes) {
        const n = el('button', 'notice');
        n.append(el('span', 'notice-icon', icon), el('span', 'notice-text', text), el('span', 'notice-more', '›'));
        n.addEventListener('click', () => this.openHelp(id, icon, text.split(' · 👥')[0]));
        list.append(n);
      }
    }
    this.hint.hidden = !notes.length;
    // The badge: the first notice's icon and how many there are.
    this.noticeBadge.hidden = !notes.length;
    this.noticeBadge.textContent = notes.length ? `${notes[0][1]} ${notes.length}` : '';
    if (!notes.length) this.noticesPanel.hidden = true;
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
      b.append(iconSpan('icon', a.icon), el('span', '', a.label));
      b.addEventListener('click', () => {
        f.hidden = true;
        a.run();
      });
      actions.append(b);
    }
    if (actions.childElementCount) f.append(actions);
    wrapBody(f);
    this.openSheet(f);
  }

  private helpActions(id: NoticeId): { icon: string; label: string; run: () => void }[] {
    const all = [...this.world.buildings.values()];
    const rides = all.filter((b) => b.def.category === 'ride');
    const show = (b: Building | undefined) => (b ? [{ icon: '📍', label: t('help.show'), run: () => this.focus(b) }] : []);
    const menu = (m: MenuId) => ({ icon: MENU_ICONS[m], label: t(`menu.${m}`), run: () => this.toggleMenu(m) });
    const tool = (tool: Tool, icon: string, label: string) => ({ icon, label, run: () => this.setTool(tool) });
    const staff = { icon: '👷', label: t('staff'), run: () => this.toggleStaff() };
    const queue = { icon: ICON_QUEUE, label: t('tool.queue'), run: () => this.setTool('queue') };
    const bin = tool('bin', '🗑️', t('b.bin'));
    switch (id) {
      case 'start':
        return [tool('path', ICON_PATHS, t('tool.path')), menu('rides'), queue];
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
        return [menu('facilities'), staff, bin];
      case 'dirty':
        return [staff, bin];
      case 'queueFull':
        return [...show(this.sim.turnedAwayCount(COMPLAINT_WINDOW).ride ?? rides.find((b) => b.queue.length >= this.sim.queuePlaces(b))), queue];
      case 'fee':
        return [{ icon: '💼', label: t('finance'), run: () => this.toggleFinance() }];
      case 'broken':
      case 'brokenQueue':
        return [...show(rides.find((b) => b.phase === 'broken')), staff];
      case 'needQueue':
        return [...show(rides.find((b) => !this.world.hasEntrance(b))), queue];
      case 'cutOff':
        return [...show(all.find((b) => this.world.hasEntrance(b) && !this.world.connected(b))), tool('path', ICON_PATHS, t('tool.path'))];
      case 'dark':
        return [menu('paths'), { icon: '💡', label: t('b.lamp'), run: () => this.setTool('light') }];
      case 'vandalism':
        return [staff];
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
  /** Closes every window, the build menu and the settings (a tap on the map outside them does this too). */
  closeWindows(): void {
    this.settings.hidden = true;
    this.hideGuest();
    this.hideWorker();
    this.zonesPanel.hidden = true;
    this.hub.hidden = true;
    this.noticesPanel.hidden = true;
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
      Math.floor((this.world.time - b.inspected) / DAY_SECONDS), b.inspectEvery, b.breakdown, b.loadMode,
      Math.round((this.sim.waitTime(b) ?? 0) / 5), Math.round((this.sim.awareness(b) ?? 0) * 20),
      b.phase === 'broken' ? this.sim.repairStatus(b) : '', b.refurbish,
    ].join('|');
    if (key === this.panelKey && this.panel.childElementCount) return;
    this.panelKey = key;
    this.panel.innerHTML = '';
    const head = el('div', 'panel-head', `${d.icon} ${t(`b.${d.id}`)}`);
    const close = el('button', 'panel-close', '✕');
    close.addEventListener('click', () => this.hidePanel());
    head.append(close);
    this.panel.append(head);
    if (d.category !== 'decor') {
      const occupied = b.slots.filter((id) => id).length;
      // Status line: what it's doing, how many are inside and in line.
      // Status chips: what the ride is doing (coloured), how many are inside, how many in line.
      const status = el('div', 'ctx-chips');
      if (d.category === 'ride') status.append(el('span', `ctx-chip phase-${b.phase}`, t(`status.${b.phase}`)));
      const chip = (icon: string, title: string, value: string) => {
        const c = el('span', 'ctx-chip', `${icon} ${value}`);
        c.title = title;
        status.append(c);
      };
      chip('👥', t('panel.load'), `${occupied}/${d.capacity}`);
      chip('⏳', t('panel.queue'), `${b.queue.length}/${this.sim.queuePlaces(b)}`);
      // Rides: about how long the last one in line waits (RCT shows the queue time), rounded to 5 s.
      const wait = this.sim.waitTime(b);
      if (wait !== null) chip('⏱', t('panel.wait'), `~${Math.round(wait / 5) * 5} ${t('unit.sec')}`);
      // How many guests know of it (without a map, only what they have seen): explains an empty ride far off the way.
      const aware = d.category === 'ride' ? this.sim.awareness(b) : null;
      if (aware !== null) chip('👁', t('panel.aware'), `${Math.round(aware * 100)}%`);
      this.panel.append(status);
      this.panel.append(...this.panelWarnings(b));
      // Ride ratings: three small labeled meters side by side (on the overview tab).
      let ratingsEl: HTMLElement | null = null;
      if (r) {
        if (!b.tested) ratingsEl = el('div', 'ctx-note', t('rating.untested'));
        else {
          const ratings = el('div', 'ctx-ratings');
          for (const [key, v] of [['excitement', r.excitement], ['intensity', r.intensity], ['nausea', r.nausea]] as const) {
            // A tile: the name, the value big, a meter, and the level in words.
            const c = el('div', 'ctx-tile');
            c.title = `${t(`rating.${key}`)}: ${v.toFixed(2)}`;
            const meter = el('span', 'meter');
            const fill = el('i', `lvl-${ratingLevel(v)}`);
            fill.style.width = `${Math.min(100, v * 10)}%`;
            meter.append(fill);
            c.append(el('span', 'ctx-tile-label', t(`rating.${key}`)), el('b', 'ctx-tile-value', v.toFixed(1)), meter, el('span', 'ctx-tile-sub', t(`rating.${ratingLevel(v)}`)));
            ratings.append(c);
          }
          ratingsEl = ratings;
        }
      }
      // Price: the last line of the peek (a sheet on a phone shows down to here).
      if (r && this.world.payEntry) {
        // The park charges for entry: rides are free (RCT2), their price can't be set.
        const free = el('div', 'panel-row price-row');
        free.append(el('span', '', t('panel.price')), el('b', '', t('panel.freeRide')));
        this.panel.append(free);
      } else if (d.price || d.category !== 'facility') {
        this.panel.append(this.priceRow(b, r && b.tested ? fairPrice(this.world, b) : null));
        // A second item (a kiosk's umbrellas) has its own price.
        if (d.item2) this.panel.append(this.priceRow(b, null, true));
      }
      else {
        // Free (toilets, ATM): the price line in the same place as on paid buildings, outside the table.
        const free = el('div', 'panel-row price-row');
        free.append(el('span', '', t('panel.price')), el('b', '', t('free')));
        this.panel.append(free);
      }
      // The rest as a small two-column table — the same rows for every building of a kind (zeros included), so the
      // table never shifts: rides 8 rows ('—' until the test run), paid shops 4, free facilities 2.
      const facts: [string, string, HTMLElement?][] = [];
      const known = !!r && b.tested;
      if (r) {
        facts.push([t('panel.reliability'), known ? `${Math.round(b.reliability)}%` : '—', this.refurbishButton(b)]);
        facts.push([t('panel.inspected'), known ? `${Math.floor((this.world.time - b.inspected) / DAY_SECONDS)} ${t('daysAgo')}` : '—']);
        facts.push([t('panel.age'), `${Math.floor(ageMonths(this.world, b))} ${t('months')}`]);
        facts.push([t('panel.breakdowns'), known ? this.fmt.format(b.breakdowns) : '—']);
      }
      facts.push([t('panel.upkeep'), `${this.price(d.upkeep)}${t('perMonth')}`]);
      facts.push([t('panel.visits'), this.fmt.format(b.visits)]);
      if (d.price || d.category !== 'facility') {
        facts.push([t('panel.revenue'), this.price(b.revenue)]);
        facts.push([t('panel.refusals'), this.fmt.format(b.refusals)]);
      }
      this.panel.lastElementChild?.classList.add('peek-end');
      if (r) {
        // Rides: two tabs — the overview (ratings, numbers) and how it runs (loading, inspections).
        const tabs = el('div', 'seg-tabs');
        for (const [id, label] of [['info', t('panel.tabInfo')], ['mode', t('panel.tabMode')]] as const) {
          const tb = el('button', `seg-tab${this.panelTab === id ? ' on' : ''}`, label);
          tb.addEventListener('click', () => {
            if (this.panelTab === id) return;
            this.panelTab = id;
            this.panelKey = '';
            this.renderPanel();
          });
          tabs.append(tb);
        }
        this.panel.append(tabs);
        if (this.panelTab === 'info') {
          if (ratingsEl) this.panel.append(ratingsEl);
          this.panel.append(this.facts(facts));
        } else this.panel.append(this.loadRow(b), this.inspectRow(b));
      } else this.panel.append(this.facts(facts));
    } else {
      this.panel.append(...this.panelWarnings(b));
      head.classList.add('peek-end');
    }
    // Moving and demolishing are done by holding the building (turn and trash buttons appear over it): a hint.
    this.panel.append(el('div', 'ctx-hint', `✋ ${t('ctx.holdHint')}`));
    wrapBody(this.panel);
    const sh = this.sheets.get(this.panel);
    if (sh?.detent === 'peek') sh.measurePeek();
  }

  /** What's wrong with a building (no entrance, cut off, broken, no exit): shown near the top, in the peek. */
  private panelWarnings(b: Building): HTMLElement[] {
    const d = b.def;
    const out: HTMLElement[] = [];
    if (d.entrance && !this.world.hasEntrance(b)) {
      out.push(el('div', 'ctx-warn', `⚠️ ${t(needsQueue(d) ? 'warn.needQueue' : 'warn.noEntrance')}`));
    } else if (!this.world.connected(b)) out.push(el('div', 'ctx-warn', `⚠️ ${t('warn.cutOffOne')}`));
    if (b.phase === 'broken') {
      // What broke, and who is dealing with it (RCT: "mechanic on the way", "fixing").
      const warn = el('div', 'ctx-warn', `🔧 ${t(b.breakdown === 'stop' ? 'warn.rideStopped' : 'warn.rideBroken')}`);
      warn.append(el('div', 'repair-status', t(`repair.${this.sim.repairStatus(b)}`)));
      out.push(warn);
    }
    if (d.exit && !this.world.hasExit(b)) out.push(el('div', 'ctx-warn', `⚠️ ${t('warn.noExit')}`));
    return out;
  }
}

type HubTab = 'money' | 'loan' | 'entry' | 'ads' | 'research' | 'staff' | 'park';
const HUB_TABS: HubTab[] = ['money', 'loan', 'entry', 'ads', 'research', 'staff', 'park'];
const HUB_ICONS: Record<HubTab, string> = { money: '💰', loan: '🏦', entry: '🎟️', ads: '📣', research: '🔬', staff: '👷', park: '⭐' };

const DAY_ICONS = { day: '☀️', dusk: '🌇', night: '🌙', dawn: '🌅' } as const;

/** How many strokes the zone brush can take back. */
const ZONE_UNDO_STEPS = 30;

const STAFF_ICON: Record<Worker['kind'], string> = { janitor: '🧹', mechanic: '🔧', entertainer: '🎭', guard: '👮' };

/** A work zone as the map shows it: its cells, color, and whether it is the bright one. */
export interface ZoneView {
  cells: number[];
  color: number;
  strong: boolean;
}

/** How many of a guest's thoughts the guest window lists (the newest). */
const GUEST_THOUGHTS_SHOWN = 3;

/** Thought icons in the guest window (same as the bubbles over heads). */
const EMOTE_ICONS: Record<Emote, string> = {
  angry: '😠', vandalism: '🏚️', calmed: '😌',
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
  ['price', 'expensive'], ['noRideForMe', 'picky'], ['sick', 'sick'], ['dirty', 'dirty'],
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

/** Park value per game day, scaled to its own highest value. */
function valueGraph(values: number[]): string {
  const W = 300;
  const H = 70;
  if (values.length < 2) return `<svg viewBox="0 0 ${W} ${H}"></svg>`;
  const max = Math.max(1, ...values) * 1.1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * W).toFixed(1)},${(H - (v / max) * H).toFixed(1)}`);
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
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

/** How far (px) the mouse must move with the button down before it scrolls instead of clicking. */
const DRAG_SCROLL_THRESHOLD = 6;

/**
 * A sideways-scrolling row can be dragged with the mouse (fingers already scroll it natively). A drag doesn't click
 * the card it started on.
 */
function dragScroll(row: HTMLElement): void {
  let start: { x: number; left: number; id: number } | null = null;
  let dragged = false;
  row.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || row.scrollWidth <= row.clientWidth) return;
    start = { x: e.clientX, left: row.scrollLeft, id: e.pointerId };
    dragged = false;
  });
  row.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x;
    if (!dragged && Math.abs(dx) < DRAG_SCROLL_THRESHOLD) return;
    if (!dragged) {
      dragged = true;
      row.classList.add('drag-scrolling');
      row.setPointerCapture(e.pointerId);
    }
    row.scrollLeft = start.left - dx;
  });
  const end = (e: PointerEvent) => {
    if (!start || e.pointerId !== start.id) return;
    start = null;
    row.classList.remove('drag-scrolling');
  };
  row.addEventListener('pointerup', end);
  row.addEventListener('pointercancel', end);
  // The click that ends a drag is swallowed before it reaches the card.
  row.addEventListener(
    'click',
    (e) => {
      if (!dragged) return;
      dragged = false;
      e.stopPropagation();
      e.preventDefault();
    },
    true,
  );
}

/**
 * Moves everything under a window's ribbon into one scrolling box: the ribbon stays outside the scroll, so it never
 * scrolls away with the content (on iPhone a sticky ribbon inside the scrolling window went along with it).
 */
function wrapBody(win: HTMLElement): void {
  const head = win.firstElementChild;
  const body = el('div', 'win-body');
  for (const c of [...win.children]) if (c !== head) body.append(c);
  win.append(body);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
