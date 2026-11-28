import type { Platform } from './Platform';

/**
 * `?save=name` in the address keeps a separate park under its own key (for testing without touching the main park).
 */
const SLOT = new URLSearchParams(location.search).get('save')?.replace(/[^\w-]/g, '');
export const SAVE_KEY = SLOT ? `park-tycoon-save-${SLOT}` : 'park-tycoon-save';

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
}
