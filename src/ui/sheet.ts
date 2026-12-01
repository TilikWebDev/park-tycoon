/**
 * Bottom sheets on a phone (Apple / Google Maps style): a window comes up from the bottom of the screen at one of a
 * few heights ("detents") and is dragged by its header between them; dragged below the lowest one, it closes.
 *
 * - `peek`: just the top of the window — down to the element marked `.peek-end` (a building's name, state and price;
 *   a guest's state and buttons);
 * - `half`: half the screen;
 * - `full`: the whole screen under the top bar;
 * - `mini`: a slim plaque at the top of the screen (watching a guest: the view stays free).
 *
 * On a wider screen windows are panels on the left and none of this applies (CSS keys on `data-detent` only on a
 * phone). The header is the handle: drag it, or tap it to go one step up (and from the top back to half); a tap on
 * the `mini` plaque's title opens the window again.
 */

export type Detent = 'peek' | 'half' | 'full' | 'mini';

/** Phone layout: the same breakpoint the CSS uses for sheets. */
export const PHONE = '(max-width: 560px)';

export function isPhone(): boolean {
  return matchMedia(PHONE).matches;
}

/** Pixels a press may move and still count as a tap on the header. */
const TAP_SLOP = 6;

export class Sheet {
  detent: Detent;
  private drag: { y: number; h: number; moved: boolean; id: number } | null = null;

  constructor(
    readonly win: HTMLElement,
    /** Detents it may take, lowest first (without `mini`, which the game sets itself). */
    private readonly detents: Detent[],
    private readonly initial: Detent,
    private readonly onClose: () => void,
  ) {
    this.detent = initial;
    win.classList.add('sheet');
    win.dataset.detent = initial;
    win.addEventListener('pointerdown', (e) => this.down(e));
    win.addEventListener('pointermove', (e) => this.move(e));
    win.addEventListener('pointerup', (e) => this.up(e));
    win.addEventListener('pointercancel', () => this.cancel());
  }

  /** Opens (or re-opens) at its starting height. */
  open(detent: Detent = this.initial): void {
    this.set(detent);
  }

  set(detent: Detent): void {
    this.detent = detent;
    this.win.dataset.detent = detent;
    this.win.style.removeProperty('height');
    if (detent === 'peek') this.measurePeek();
  }

  /** The peek height follows the content (call after the window was rebuilt). */
  measurePeek(): void {
    const end = this.win.querySelector<HTMLElement>('.peek-end');
    if (!end) return;
    const top = this.win.getBoundingClientRect().top;
    const body = this.win.querySelector<HTMLElement>('.win-body');
    const bottom = end.getBoundingClientRect().bottom + (body?.scrollTop ?? 0);
    // Room under it: the window's padding and the iPhone home bar.
    const h = Math.ceil(bottom - top + 14);
    if (h > 40) this.win.style.setProperty('--peek-h', `${h}px`);
  }

  private heights(): Map<Detent, number> {
    const vh = window.innerHeight;
    const out = new Map<Detent, number>();
    for (const d of this.detents) {
      if (d === 'peek') out.set(d, parseFloat(getComputedStyle(this.win).getPropertyValue('--peek-h')) || vh * 0.3);
      else if (d === 'half') out.set(d, vh * 0.52);
      else if (d === 'full') out.set(d, vh - 64);
    }
    return out;
  }

  private down(e: PointerEvent): void {
    if (!isPhone()) return;
    const t = e.target as HTMLElement;
    // Only the header (or the grab bar) is the handle; its buttons stay buttons.
    if (!t.closest('.panel-head, .sheet-grab') || t.closest('button, select, input')) return;
    this.drag = { y: e.clientY, h: this.win.getBoundingClientRect().height, moved: false, id: e.pointerId };
    this.win.setPointerCapture?.(e.pointerId);
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const dy = e.clientY - d.y;
    if (this.detent === 'mini' || (!d.moved && Math.abs(dy) < TAP_SLOP)) {
      if (Math.abs(dy) >= TAP_SLOP) d.moved = true;
      return;
    }
    d.moved = true;
    this.win.classList.add('dragging');
    this.win.style.height = `${Math.max(60, Math.min(window.innerHeight - 40, d.h - dy))}px`;
  }

  private up(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    this.win.classList.remove('dragging');
    if (this.detent === 'mini') {
      // The slim plaque while watching someone: a tap on its title brings the window back.
      if (!d.moved) this.set(this.initial);
      return;
    }
    const hs = this.heights();
    const order = this.detents.filter((x) => hs.has(x));
    if (!d.moved) {
      // A tap on the header: one step up; from the top, back down to half (or the lowest).
      const i = order.indexOf(this.detent);
      this.set(order[i + 1] ?? (order.includes('half') && this.detent !== 'half' ? 'half' : order[0]));
      return;
    }
    const h = this.win.getBoundingClientRect().height;
    const lowest = hs.get(order[0])!;
    if (h < lowest * 0.6) {
      this.win.style.removeProperty('height');
      this.onClose();
      return;
    }
    let best = order[0];
    for (const x of order) if (Math.abs(hs.get(x)! - h) < Math.abs(hs.get(best)! - h)) best = x;
    this.set(best);
  }

  private cancel(): void {
    this.drag = null;
    this.win.classList.remove('dragging');
    this.win.style.removeProperty('height');
  }
}
