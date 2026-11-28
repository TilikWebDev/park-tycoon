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
}
