export type SimEventType =
  | 'fire'
  | 'hit'
  | 'block'
  | 'wall'
  | 'expire'
  | 'dash'
  | 'shield'
  | 'ko'
  | 'respawn'
  | 'roundStart'
  | 'roundEnd'
  | 'matchEnd';

export interface SimEvent {
  /**
   * tick を含まない決定論キー。弾IDはプレイヤーごとの連番なので、
   * 相手の遅延入力で再計算されても自分の弾のIDは変わらない。
   * 同じ出来事が1tickずれただけの場合に演出を二重発火させないための同一性に使う。
   */
  id: string;
  tick: number;
  type: SimEventType;
  /** 主体プレイヤー (hit/block/ko では被弾側)。なければ -1 */
  player: number;
  /** 弾ID。なければ -1 */
  bullet: number;
  x: number;
  y: number;
  /** hit: 被弾後HP / roundEnd, matchEnd: 勝者 / fire: 照準 */
  value: number;
}
