/**
 * Everything the game needs from the host platform. The game talks only to this interface:
 * LocalPlatform for development and ordinary web portals, a YouTube Playables implementation later.
 */
export interface Platform {
  /** The saved game as a string, or null if there is none. */
  loadSave(): Promise<string | null>;
  save(data: string): Promise<void>;
  /** Shows a rewarded ad; resolves true if the player watched it and earned the reward. */
  showRewardedAd(): Promise<boolean>;
  showInterstitial(): Promise<void>;
  onPause(cb: () => void): void;
  onResume(cb: () => void): void;
  isAudioEnabled(): boolean;
  /** BCP 47 language of the player, e.g. "ru" or "en-US". */
  getLanguage(): string;
  /** Called once the first frame is shown and the game is playable. */
  gameReady(): void;
  /**
   * Full screen, if the game may switch it itself (a browser page; not on iPhone, where Safari doesn't allow it, and
   * not where the host platform owns the screen). Null — no full-screen button.
   */
  fullscreen: Fullscreen | null;
}

export interface Fullscreen {
  isOn(): boolean;
  toggle(): Promise<void>;
  /** Called when full screen turns on or off (also by the browser itself, e.g. with Esc). */
  onChange(cb: () => void): void;
}
