import type { GameState } from '../game/state/layout';
import type { ClientOutput, NetClient } from '../netcode/interfaces/types';

export interface OverlayFlags {
  labels: boolean;
  ghosts: boolean;
  confirmed: boolean;
  reference: boolean;
  hitboxes: boolean;
  smoothing: boolean;
}

export const DEFAULT_OVERLAY: OverlayFlags = {
  labels: true,
  ghosts: true,
  confirmed: true,
  reference: false,
  hitboxes: false,
  smoothing: true,
};

export interface VisualSettings {
  glow: number;
  shake: number;
  flash: number;
}

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface FrameView {
  client: NetClient;
  /** 完全入力での現在tickの状態。実オンラインでは null */
  reference: GameState | null;
  output: ClientOutput;
  /** 実験時計 (小数部 = 次のtickまでの進み) */
  clock: number;
  alpha: number;
  camera: Camera;
  overlay: OverlayFlags;
  visual: VisualSettings;
  /** 選択中のロールバックイベント番号 */
  selectedRollback: number | null;
  reducedMotion: boolean;
}
