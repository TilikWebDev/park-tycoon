import './style.css';
import { loadFonts } from './ui/fonts';
import { Simulation } from './game/Simulation';
import { World, type SaveData } from './game/World';
import { setLanguage } from './i18n';
import { InputController } from './input/InputController';
import { ADMIN_PARAM, LocalPlatform, SAVE_SLOT } from './platform/LocalPlatform';
import { ParkView } from './render/ParkView';
import { Ui } from './ui/Ui';

const AUTOSAVE_MS = 10_000;

// The page itself never zooms: the HUD stays put, pinch/wheel zoom only the game (handled by the canvas).
document.addEventListener('wheel', (e) => e.ctrlKey && e.preventDefault(), { passive: false });
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(type, (e) => e.preventDefault());
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && ['Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract', 'Digit0', 'Numpad0'].includes(e.code)) e.preventDefault();
});
document.addEventListener('touchmove', (e) => e.touches.length > 1 && e.preventDefault(), { passive: false });
// Double tap never zooms the page (iPhone); the CSS `touch-action` on the UI does the main job, this is a backup.
document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });

loadFonts();
const platform = new LocalPlatform();
setLanguage(platform.getLanguage());

let world = new World();
const raw = await platform.loadSave();
let saved: SaveData | null = null;
if (raw) {
  try {
    saved = JSON.parse(raw) as SaveData;
    if (!world.load(saved)) saved = null;
  } catch {
    // A broken save starts a fresh park.
    saved = null;
  }
}
// Admin tools — the admin map switch and the cheats in ⚙️: in development, and on the published site with `?admin`
// in the address (`?admin` — the admin map, `?admin=game` — the player's park); players never see them.
const adminTools = import.meta.env.DEV || ADMIN_PARAM;
// The admin map (one of every building) is built again when something is missing from it — a fresh one, or a
// building added to the game since.
const adminMap = adminTools && SAVE_SLOT === 'admin';
if (adminMap) {
  const showcase = await import('./dev/showcase');
  if (!showcase.showcaseComplete(world)) {
    world = new World();
    saved = null;
    const missing = showcase.buildShowcase(world);
    if (missing.length) console.warn('Admin map: no room for', missing.join(', '));
  }
}
/** Between the player's park and the admin map (the page reloads into the other save slot, admin tools stay on). */
const switchMap = () => {
  const url = new URL(location.href);
  url.searchParams.delete('save');
  url.searchParams.set('admin', adminMap ? 'game' : '');
  location.href = url.toString();
};

const sim = new Simulation(world);
// The guests and staff come back where they were (v6+); a save without them starts with an empty park as before.
if (saved?.sim) {
  try {
    sim.load(saved.sim);
  } catch {
    // People that can't be restored: the park itself is loaded, visitors simply arrive anew.
  }
}
const view = new ParkView(document.getElementById('game')!, world, sim);
// After "Reset all" nothing may save again, or the reload would bring the old park back.
let resetting = false;
const save = () => (resetting ? Promise.resolve() : platform.save(JSON.stringify({ ...world.serialize(), sim: sim.serialize() })));
const ui = new Ui(
  document.getElementById('ui')!,
  world,
  sim,
  view.rig,
  async () => {
    resetting = true;
    await platform.save('');
    location.reload();
  },
  platform.fullscreen,
  adminTools ? { adminMap, switchMap } : null,
);
const input = new InputController(view, world, ui);
ui.onGuestSelection((id, follow, firstPerson) => {
  view.selectedGuest = id;
  view.followGuest = follow;
  view.setFirstPerson(firstPerson ? id : null);
});
ui.onZonesView((zones) => view.setZones(zones));
ui.onWorkerSelection((id, follow) => {
  view.selectedWorker = id;
  if (id !== null) view.followGuest = follow;
});
// The guest whose eyes we look through left the park: back to the normal view.
view.onFirstPersonEnd = () => ui.endFirstPerson();

let paused = false;
let last = performance.now();
platform.onPause(() => {
  paused = true;
  void save();
});
platform.onResume(() => {
  paused = false;
  last = performance.now();
});
window.addEventListener('beforeunload', () => void save());
setInterval(() => !paused && void save(), AUTOSAVE_MS);

function frame(now: number) {
  const dt = (now - last) / 1000;
  last = now;
  if (!paused) {
    sim.update(dt);
    input.update(dt);
  }
  view.render(now / 1000);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
platform.gameReady();

// Debug handle for the browser console.
Object.assign(window, { park: { world, sim, view, ui } });
