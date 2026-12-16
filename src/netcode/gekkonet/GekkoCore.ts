import type { PackedInput } from '../../game/input/input';
import { STATE_BYTES, STATE_WORDS } from '../../game/state/layout';
import type { CoreHandler, CoreNotice, RollbackCore, RollbackCoreOptions } from '../interfaces/types';

interface GekkoExports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  glue_create(
    players: number,
    local: number,
    maxWindow: number,
    window: number,
    inputSize: number,
    stateSize: number,
    desync: number,
  ): number;
  glue_scratch(): number;
  glue_recv_alloc(length: number): number;
  glue_recv_commit(ptr: number, length: number): void;
  glue_add_local_input(player: number): void;
  glue_network_poll(): void;
  glue_events(): number;
  glue_update(): number;
  glue_session_events(): number;
  glue_set_prediction_window(window: number): void;
  glue_set_local_delay(player: number, delay: number): void;
  glue_set_disconnect_timeout(ms: number): void;
  glue_frames_ahead(): number;
  glue_stats(player: number): number;
  glue_current_frame(): number;
  glue_last_received(player: number): number;
  glue_read_input(player: number, frame: number): number;
  glue_disconnect(player: number): void;
  glue_destroy(): void;
}

const INPUT_SIZE = 4;
const EVENT_STRIDE = 7;
const EV_ADVANCE = 0;
const EV_SAVE = 1;
const EV_LOAD = 2;
const SESSION_DISCONNECTED = 2;
const SESSION_STARTED = 3;
const SESSION_DESYNC = 6;

/** GekkoNet C++ (WASM) への薄いアダプタ。1インスタンス = 1クライアント = 独立した線形メモリ。 */
export class GekkoCore implements RollbackCore {
  readonly kind = 'gekkonet-wasm' as const;
  private readonly ex: GekkoExports;
  private readonly scratch: number;
  private readonly eventsPtr: number;
  private outgoing: Uint8Array[] = [];
  private notices: CoreNotice[] = [];
  private i32: Int32Array;
  private u8: Uint8Array;
  private log = '';

  constructor(
    module: WebAssembly.Module,
    private readonly options: RollbackCoreOptions,
  ) {
    let entropy = options.entropy | 0 || 1;
    const instance = new WebAssembly.Instance(module, {
      env: {
        host_send: (ptr: number, length: number) => {
          this.outgoing.push(this.bytes().slice(ptr, ptr + length));
        },
        emscripten_notify_memory_growth: () => {},
      },
      wasi_snapshot_preview1: {
        // GekkoNet の steady_clock は必ずここを通る。実時間ではなく注入された時計を返す。
        clock_time_get: (_id: number, _precision: bigint, out: number) => {
          new DataView(this.ex.memory.buffer).setBigUint64(out, BigInt(Math.round(options.now() * 1e6)), true);
          return 0;
        },
        random_get: (ptr: number, length: number) => {
          const bytes = new Uint8Array(this.ex.memory.buffer, ptr, length);
          for (let i = 0; i < length; i++) {
            entropy = Math.imul(entropy ^ (entropy >>> 15), 0x2c1b3c6d) + 0x6d2b79f5;
            bytes[i] = (entropy >>> 11) & 0xff;
          }
          return 0;
        },
        fd_write: (_fd: number, iovs: number, count: number, written: number) => {
          const view = new DataView(this.ex.memory.buffer);
          let total = 0;
          for (let i = 0; i < count; i++) {
            const ptr = view.getUint32(iovs + i * 8, true);
            const length = view.getUint32(iovs + i * 8 + 4, true);
            this.log = (this.log + new TextDecoder().decode(new Uint8Array(this.ex.memory.buffer, ptr, length))).slice(-2000);
            total += length;
          }
          view.setUint32(written, total, true);
          return 0;
        },
        fd_close: () => 0,
        fd_seek: () => 0,
      },
    });
    this.ex = instance.exports as unknown as GekkoExports;
    this.ex._initialize();
    this.i32 = new Int32Array(this.ex.memory.buffer);
    this.u8 = new Uint8Array(this.ex.memory.buffer);
    const ok = this.ex.glue_create(
      2,
      options.localPlayer,
      options.maxPredictionWindow,
      options.predictionWindow,
      INPUT_SIZE,
      STATE_BYTES,
      options.desyncDetection ? 1 : 0,
    );
    if (!ok) throw new Error('GekkoNet session creation failed');
    if (options.inputDelay > 0) this.ex.glue_set_local_delay(options.localPlayer, options.inputDelay);
    // 切断判定は Transport 側の責務。実験中の長い停止で切断扱いにしない。
    this.ex.glue_set_disconnect_timeout(options.disconnectTimeoutMs ?? 0);
    this.scratch = this.ex.glue_scratch();
    this.eventsPtr = this.ex.glue_events();
  }

  /** メモリ成長で buffer が差し替わるため、使用のたびに確認する */
  private words(): Int32Array {
    if (this.i32.buffer !== this.ex.memory.buffer) this.refresh();
    return this.i32;
  }
  private bytes(): Uint8Array {
    if (this.u8.buffer !== this.ex.memory.buffer) this.refresh();
    return this.u8;
  }
  private refresh(): void {
    this.i32 = new Int32Array(this.ex.memory.buffer);
    this.u8 = new Uint8Array(this.ex.memory.buffer);
  }

  currentFrame(): number {
    return this.ex.glue_current_frame();
  }

  lastReceived(player: number): number {
    return this.ex.glue_last_received(player);
  }

  readInput(player: number, frame: number): PackedInput | null {
    if (frame < 0 || !this.ex.glue_read_input(player, frame)) return null;
    return this.words()[this.scratch >> 2]! >>> 0;
  }

  addLocalInput(input: PackedInput): void {
    this.words()[this.scratch >> 2] = input | 0;
    this.ex.glue_add_local_input(this.options.localPlayer);
  }

  poll(): void {
    this.ex.glue_network_poll();
  }

  update(handler: CoreHandler): void {
    const count = this.ex.glue_update();
    if (count < 0) throw new Error('GekkoNet event buffer overflow');
    // セッションイベントは同じ領域を使い回すので、先にゲームイベント表を写し取る
    const start = this.eventsPtr >> 2;
    this.gameEvents.set(this.words().subarray(start, start + count * EVENT_STRIDE));
    this.collectNotices();
    const table = this.gameEvents;
    for (let i = 0; i < count; i++) {
      const at = i * EVENT_STRIDE;
      const words = this.words();
      switch (table[at]) {
        case EV_ADVANCE: {
          const inputs = table[at + 3]! >> 2;
          handler.advance(table[at + 1]!, [words[inputs]! >>> 0, words[inputs + 1]! >>> 0], table[at + 2] === 1);
          break;
        }
        case EV_SAVE: {
          const ptr = table[at + 3]! >> 2;
          const checksum = handler.save(table[at + 1]!, words.subarray(ptr, ptr + STATE_WORDS));
          words[table[at + 5]! >> 2] = checksum | 0;
          words[table[at + 6]! >> 2] = STATE_BYTES;
          break;
        }
        case EV_LOAD: {
          const ptr = table[at + 3]! >> 2;
          handler.load(table[at + 1]!, words.subarray(ptr, ptr + STATE_WORDS));
          break;
        }
      }
    }
  }

  private readonly gameEvents = new Int32Array(512 * EVENT_STRIDE);

  private collectNotices(): void {
    const start = this.eventsPtr >> 2;
    const count = this.ex.glue_session_events();
    const words = this.words();
    for (let i = 0; i < count; i++) {
      const at = start + i * EVENT_STRIDE;
      const type = words[at];
      const notice: CoreNotice = {
        type: 'started',
        frame: words[at + 1]!,
        localHash: words[at + 2]! >>> 0,
        remoteHash: words[at + 3]! >>> 0,
      };
      if (type === SESSION_STARTED) this.notices.push(notice);
      else if (type === SESSION_DISCONNECTED) this.notices.push({ ...notice, type: 'disconnected' });
      else if (type === SESSION_DESYNC) this.notices.push({ ...notice, type: 'desync' });
    }
  }

  receive(message: Uint8Array): void {
    const ptr = this.ex.glue_recv_alloc(message.length);
    this.bytes().set(message, ptr);
    this.ex.glue_recv_commit(ptr, message.length);
  }

  takeOutgoing(): Uint8Array[] {
    const out = this.outgoing;
    this.outgoing = [];
    return out;
  }

  takeNotices(): CoreNotice[] {
    const out = this.notices;
    this.notices = [];
    return out;
  }

  setPredictionWindow(window: number): void {
    this.ex.glue_set_prediction_window(window);
  }

  framesAhead(): number {
    return this.ex.glue_frames_ahead();
  }

  disconnect(): void {
    this.ex.glue_disconnect(this.options.localPlayer);
  }

  memoryBytes(): number {
    return this.ex.memory.buffer.byteLength;
  }

  dispose(): void {
    this.ex.glue_destroy();
  }
}
