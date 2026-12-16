import type { PackedInput } from '../game/input/input';
import type { GameState } from '../game/state/layout';

/** 入力の供給元。tick は捕捉番号、state は基準シミュレーションの処理前状態。 */
export interface InputSource {
  /** null を返すと入力終了 (実験はそこで止まる) */
  sample(tick: number, state: GameState): PackedInput | null;
}

export class ScriptSource implements InputSource {
  constructor(
    private readonly script: (tick: number, state: GameState) => PackedInput,
    private readonly length = Infinity,
  ) {}
  sample(tick: number, state: GameState): PackedInput | null {
    return tick < this.length ? this.script(tick, state) : null;
  }
}

/** 記録済み入力を再生し、尽きたら次の供給元へ渡す (なければ終了) */
export class RecordedSource implements InputSource {
  constructor(
    private readonly inputs: Uint32Array,
    private readonly next: InputSource | null = null,
  ) {}
  sample(tick: number, state: GameState): PackedInput | null {
    return tick < this.inputs.length ? this.inputs[tick]! : (this.next?.sample(tick, state) ?? null);
  }
}
