import { angleToDir, packInput, type PackedInput } from '../game/input/input';
import { BTN_DASH, BTN_FIRE, BTN_SHIELD } from '../game/simulation/constants';

const MOVE_KEYS: Record<string, readonly [number, number]> = {
  KeyW: [0, -1],
  ArrowUp: [0, -1],
  KeyS: [0, 1],
  ArrowDown: [0, 1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};
const BUTTON_KEYS: Record<string, number> = { Space: BTN_DASH, ShiftLeft: BTN_SHIELD, ShiftRight: BTN_SHIELD };

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || (target.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'file'].includes((target as HTMLInputElement).type)));

/** 画面座標から自機→カーソルの角度を返す。まだ描画していなければ null */
export type AimResolver = (clientX: number, clientY: number) => number | null;

/**
 * 人間の入力。捕捉の瞬間に sample() で読み取り、量子化した値だけをシミュレーションへ渡す。
 */
export class HumanInput {
  private readonly keys = new Set<string>();
  private mouseButtons = 0;
  private pointer: { x: number; y: number } | null = null;
  private aim = 0;
  private readonly touchMove = { x: 0, y: 0 };
  private touchAim: { x: number; y: number } | null = null;
  private touchButtons = 0;
  private device: 'mouse' | 'touch' | 'pad' = 'mouse';
  /** 短いタップがtickの間に収まっても取りこぼさないためのラッチ */
  private latched = 0;
  resolveAim: AimResolver = () => null;
  enabled = true;
  private readonly cleanup: (() => void)[] = [];

  constructor() {
    const on = <K extends keyof WindowEventMap>(type: K, handler: (e: WindowEventMap[K]) => void, options?: AddEventListenerOptions): void => {
      window.addEventListener(type, handler, options);
      this.cleanup.push(() => window.removeEventListener(type, handler, options));
    };
    on('keydown', (e) => this.onKey(e, true));
    on('keyup', (e) => this.onKey(e, false));
    on('blur', () => this.release());
    on('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      this.pointer = { x: e.clientX, y: e.clientY };
      this.device = 'mouse';
    });
    on('pointerup', (e) => {
      if (e.pointerType !== 'touch') this.mouseButtons &= ~(e.button === 2 ? BTN_SHIELD : e.button === 0 ? BTN_FIRE : 0);
    });
    const onVisibility = (): void => {
      if (document.hidden) this.release();
    };
    document.addEventListener('visibilitychange', onVisibility);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', onVisibility));
  }

  /** ゲーム画面上での押下だけを射撃・シールドとして扱う */
  attachSurface(element: HTMLElement): () => void {
    const down = (e: PointerEvent): void => {
      if (e.pointerType === 'touch') return;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      this.pointer = { x: e.clientX, y: e.clientY };
      const bit = e.button === 2 ? BTN_SHIELD : e.button === 0 ? BTN_FIRE : 0;
      this.mouseButtons |= bit;
      this.latched |= bit;
      this.device = 'mouse';
    };
    const menu = (e: Event): void => e.preventDefault();
    element.addEventListener('pointerdown', down);
    element.addEventListener('contextmenu', menu);
    return () => {
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('contextmenu', menu);
    };
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    if (!(e.code in MOVE_KEYS) && !(e.code in BUTTON_KEYS)) return;
    if (!down) {
      this.keys.delete(e.code);
      return;
    }
    if (!this.enabled || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    // ボタンやスライダーにフォーカスがある間は、そのUI本来の操作を優先する
    if (e.target instanceof HTMLElement) {
      const interactive = e.target.closest('button, a, summary, input, [role="slider"], [role="tab"]');
      if (interactive && (e.code === 'Space' || e.code.startsWith('Arrow'))) return;
    }
    e.preventDefault();
    if (!this.keys.has(e.code)) this.latched |= BUTTON_KEYS[e.code] ?? 0;
    this.keys.add(e.code);
  }

  setTouchMove(x: number, y: number): void {
    this.touchMove.x = x;
    this.touchMove.y = y;
    this.device = 'touch';
  }
  setTouchAim(aim: { x: number; y: number } | null): void {
    this.touchAim = aim;
    this.device = 'touch';
  }
  setTouchButton(bit: number, down: boolean): void {
    this.touchButtons = down ? this.touchButtons | bit : this.touchButtons & ~bit;
    if (down) this.latched |= bit;
    this.device = 'touch';
  }

  release(): void {
    this.keys.clear();
    this.mouseButtons = 0;
    this.touchButtons = 0;
    this.latched = 0;
    this.touchMove.x = this.touchMove.y = 0;
    this.touchAim = null;
  }

  /** 何らかの操作をしているか */
  get active(): boolean {
    return this.keys.size > 0 || this.mouseButtons !== 0 || this.touchButtons !== 0 || this.touchMove.x !== 0 || this.touchMove.y !== 0;
  }

  sample(): PackedInput {
    if (!this.enabled) return packInput(0, 0, this.aim, 0);
    let x = 0;
    let y = 0;
    let buttons = this.mouseButtons | this.touchButtons | this.latched;
    this.latched = 0;
    for (const k of this.keys) {
      const move = MOVE_KEYS[k];
      if (move) {
        x += move[0];
        y += move[1];
      }
      buttons |= BUTTON_KEYS[k] ?? 0;
    }
    x = Math.sign(x);
    y = Math.sign(y);
    if (x !== 0 && y !== 0) {
      x *= Math.SQRT1_2;
      y *= Math.SQRT1_2;
    }
    if (this.device === 'touch') {
      x += this.touchMove.x;
      y += this.touchMove.y;
      const a = this.touchAim;
      if (a && Math.hypot(a.x, a.y) > 0.25) {
        this.aim = angleToDir(Math.atan2(a.y, a.x));
        // 照準スティックを大きく倒すと射撃も兼ねる (親指2本で戦えるように)
        if (Math.hypot(a.x, a.y) > 0.72) buttons |= BTN_FIRE;
      } else if (Math.hypot(this.touchMove.x, this.touchMove.y) > 0.4 && !(buttons & BTN_FIRE)) {
        this.aim = angleToDir(Math.atan2(this.touchMove.y, this.touchMove.x));
      }
    }

    const pad = typeof navigator.getGamepads === 'function' ? navigator.getGamepads().find((p) => p?.connected && p.mapping === 'standard') : null;
    if (pad) {
      const dead = (v: number): number => (Math.abs(v) < 0.18 ? 0 : v);
      const lx = dead(pad.axes[0] ?? 0);
      const ly = dead(pad.axes[1] ?? 0);
      const rx = pad.axes[2] ?? 0;
      const ry = pad.axes[3] ?? 0;
      const pressed = (i: number): boolean => (pad.buttons[i]?.value ?? 0) > 0.4;
      x += lx;
      y += ly;
      if (Math.hypot(rx, ry) > 0.35) {
        this.aim = angleToDir(Math.atan2(ry, rx));
        this.device = 'pad';
      }
      if (pressed(7) || pressed(5)) buttons |= BTN_FIRE;
      if (pressed(0) || pressed(4)) buttons |= BTN_DASH;
      if (pressed(1) || pressed(6)) buttons |= BTN_SHIELD;
    }

    if (this.device === 'mouse' && this.pointer) {
      const angle = this.resolveAim(this.pointer.x, this.pointer.y);
      if (angle !== null) this.aim = angleToDir(angle);
    }
    return packInput(x, y, this.aim, buttons);
  }

  dispose(): void {
    for (const f of this.cleanup) f();
  }
}
