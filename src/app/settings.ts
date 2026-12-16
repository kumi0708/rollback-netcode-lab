import { DEFAULT_OVERLAY, type OverlayFlags, type VisualSettings } from '../rendering/types';
import type { Lang } from '../i18n';

export interface Preferences {
  lang: Lang;
  volume: number;
  music: number;
  muted: boolean;
  visual: VisualSettings;
  overlay: OverlayFlags;
  followCamera: boolean;
  forceFallback: boolean;
}

export const prefersReducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const defaultPreferences = (): Preferences => {
  const calm = prefersReducedMotion();
  return {
    lang: 'ja',
    volume: 0.7,
    music: 0.35,
    muted: false,
    visual: calm ? { glow: 0.6, shake: 0, flash: 0.35 } : { glow: 1, shake: 1, flash: 1 },
    overlay: DEFAULT_OVERLAY,
    followCamera: !calm,
    forceFallback: false,
  };
};

const KEY = 'rollback-arena.preferences.v1';

export function loadPreferences(): Preferences {
  const base = defaultPreferences();
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Preferences>;
    return {
      ...base,
      ...saved,
      visual: { ...base.visual, ...saved.visual },
      overlay: { ...base.overlay, ...saved.overlay },
      lang: saved.lang === 'en' ? 'en' : 'ja',
    };
  } catch {
    return base;
  }
}

export function savePreferences(p: Preferences): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // プライベートモード等で保存できなくても動作は続ける
  }
}
