import './style.css';
import { loadFonts } from './ui/fonts';
import { Simulation } from './game/Simulation';
import { World, type SaveData } from './game/World';
import { setLanguage } from './i18n';
import { InputController } from './input/InputController';
import { LocalPlatform } from './platform/LocalPlatform';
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

loadFonts();
const platform = new LocalPlatform();
setLanguage(platform.getLanguage());

const world = new World();
const raw = await platform.loadSave();
if (raw) {
  try {
    world.load(JSON.parse(raw) as SaveData);
  } catch {
    // A broken save starts a fresh park.
  }
}

const sim = new Simulation(world);
const view = new ParkView(document.getElementById('game')!, world, sim);
// After "Reset all" nothing may save again, or the reload would bring the old park back.
let resetting = false;
const save = () => (resetting ? Promise.resolve() : platform.save(JSON.stringify(world.serialize())));
const ui = new Ui(document.getElementById('ui')!, world, sim, view.rig, (b) => view.buildingAnchor(b), async () => {
  resetting = true;
  await platform.save('');
  location.reload();
});
const input = new InputController(view, world, ui);
ui.onGuestSelection((id, follow, firstPerson) => {
  view.selectedGuest = id;
  view.followGuest = follow;
  view.setFirstPerson(firstPerson ? id : null);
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
