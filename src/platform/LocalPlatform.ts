import type { Fullscreen, Platform } from './Platform';

/**
 * `?save=name` in the address keeps a separate park under its own key (for testing without touching the main park).
 * `?admin` opens the admin map (slot "admin", one of every building), `?admin=game` the player's own park with the
 * admin tools — on the published site too (main.ts).
 */
const PARAMS = new URLSearchParams(location.search);
/** The address asks for the admin tools (`?admin…`). */
export const ADMIN_PARAM = PARAMS.has('admin');
const SLOT = (PARAMS.get('save') ?? (ADMIN_PARAM && PARAMS.get('admin') !== 'game' ? 'admin' : undefined))?.replace(/[^\w-]/g, '');
export const SAVE_KEY = SLOT ? `park-tycoon-save-${SLOT}` : 'park-tycoon-save';
/** The separate park in use (`?save=name`), or null for the player's own park. */
export const SAVE_SLOT: string | null = SLOT || null;

/** Development platform: localStorage saves, instant fake ads, page visibility as pause. */
export class LocalPlatform implements Platform {
  async loadSave(): Promise<string | null> {
    return localStorage.getItem(SAVE_KEY) || null;
  }

  async save(data: string): Promise<void> {
    if (data) localStorage.setItem(SAVE_KEY, data);
    else localStorage.removeItem(SAVE_KEY);
  }

  async showRewardedAd(): Promise<boolean> {
    return true;
  }

  async showInterstitial(): Promise<void> {}

  onPause(cb: () => void): void {
    document.addEventListener('visibilitychange', () => document.hidden && cb());
  }

  onResume(cb: () => void): void {
    document.addEventListener('visibilitychange', () => !document.hidden && cb());
  }

  isAudioEnabled(): boolean {
    return true;
  }

  getLanguage(): string {
    return new URLSearchParams(location.search).get('lang') ?? navigator.language;
  }

  gameReady(): void {}

  readonly fullscreen = browserFullscreen();
}

/** Older Safari (iPad) has only the webkit-prefixed full-screen API. */
type WebkitDocument = Document & { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> };
type WebkitElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };

/** The page's own full screen, where the browser allows it (not on iPhone). */
function browserFullscreen(): Fullscreen | null {
  const doc = document as WebkitDocument;
  const root = document.documentElement as WebkitElement;
  if (!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled)) return null;
  const isOn = () => !!(doc.fullscreenElement ?? doc.webkitFullscreenElement);
  return {
    isOn,
    async toggle() {
      try {
        if (isOn()) await (doc.exitFullscreen ?? doc.webkitExitFullscreen)?.call(doc);
        else await (root.requestFullscreen ?? root.webkitRequestFullscreen)?.call(root);
      } catch {
        // Refused (not from a tap, or the browser said no): the button just stays as it was.
      }
    },
    onChange(cb) {
      document.addEventListener('fullscreenchange', cb);
      document.addEventListener('webkitfullscreenchange', cb);
    },
  };
}
