import { BUILD_ID, PROTOCOL_VERSION } from '../../app/build';
import { RULES_VERSION, TICK_RATE } from '../../game/simulation/constants';
import { MAX_DATAGRAM } from '../../netcode/interfaces/datagram';
import type { EngineKind } from '../../netcode/interfaces/types';

export type LinkPhase = 'idle' | 'gathering' | 'offer-ready' | 'answer-ready' | 'connecting' | 'handshake' | 'connected' | 'closed';
export type LinkError = 'timeout' | 'failed' | 'bad-code' | 'version' | 'engine';

export interface IceConfig {
  stun: string;
  turn: string;
  turnUser: string;
  turnPass: string;
}

/** Host が決め、Guest が同意する対戦条件 */
export interface MatchTerms {
  seed: number;
  inputDelay: number;
  predictionWindow: number;
}

interface Hello {
  type: 'hello';
  protocol: number;
  rules: number;
  tickRate: number;
  build: string;
  engine: EngineKind;
  player: 0 | 1;
  terms: MatchTerms | null;
}
type Control = Hello | { type: 'ready' } | { type: 'bye' } | { type: 'rematch' } | { type: 'ping'; t: number } | { type: 'pong'; t: number };

const CODE_PREFIX = 'RA1';
const GATHER_TIMEOUT = 6000;
const CONNECT_TIMEOUT = 30000;

const encodeCode = (d: RTCSessionDescription): string =>
  `${CODE_PREFIX}.${d.type === 'offer' ? 'O' : 'A'}.${btoa(d.sdp).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')}`;

/** 貼り付けられたコードを検証する。改行や前後の空白は許容する。 */
export function decodeCode(text: string, expected: 'offer' | 'answer'): RTCSessionDescriptionInit | null {
  const clean = text.replace(/\s+/g, '');
  if (clean.length > 60000) return null;
  const [prefix, kind, body, extra] = clean.split('.');
  if (prefix !== CODE_PREFIX || kind !== (expected === 'offer' ? 'O' : 'A') || !body || extra !== undefined) return null;
  try {
    const sdp = atob(body.replaceAll('-', '+').replaceAll('_', '/'));
    return sdp.startsWith('v=0') && sdp.includes('m=application') ? { type: expected, sdp } : null;
  } catch {
    return null;
  }
}

export interface LinkEvents {
  onPhase: (phase: LinkPhase) => void;
  onError: (error: LinkError, detail?: string) => void;
  /** 双方の合意後に1回だけ呼ばれる */
  onReady: (terms: MatchTerms, localPlayer: 0 | 1) => void;
  onDatagram: (data: Uint8Array) => void;
}

/**
 * 手動SDP交換による WebRTC 接続。
 *  - input  : unordered / maxRetransmits 0。落ちた入力はエンジンの冗長送信が回復する
 *  - control: ordered / reliable。バージョン確認・開始合意・RTT計測・終了通知
 */
export class PeerLink {
  phase: LinkPhase = 'idle';
  code = '';
  rttMs: number | null = null;
  private readonly pc: RTCPeerConnection;
  private input: RTCDataChannel | null = null;
  private control: RTCDataChannel | null = null;
  private timer = 0;
  private pinger = 0;
  private disposed = false;
  private remoteReady = false;
  private agreed: MatchTerms | null = null;
  private wantRematch = [false, false];

  constructor(
    private readonly role: 'host' | 'guest',
    ice: IceConfig,
    private readonly engine: EngineKind,
    private readonly terms: MatchTerms,
    private readonly events: LinkEvents,
  ) {
    const servers: RTCIceServer[] = [];
    if (ice.stun.trim()) servers.push({ urls: ice.stun.trim() });
    if (ice.turn.trim()) servers.push({ urls: ice.turn.trim(), username: ice.turnUser, credential: ice.turnPass });
    this.pc = new RTCPeerConnection({ iceServers: servers });
    this.pc.addEventListener('connectionstatechange', () => {
      const s = this.pc.connectionState;
      if (s === 'failed') this.fail('failed');
      else if (s === 'closed' || (s === 'disconnected' && this.phase === 'connected')) {
        // disconnected は一時的なこともあるため、少し待ってから切断とみなす
        window.setTimeout(() => {
          if (this.pc.connectionState !== 'connected') this.close(false);
        }, 4000);
      }
    });
    this.pc.addEventListener('datachannel', (e) => this.attach(e.channel));
  }

  private setPhase(phase: LinkPhase): void {
    if (this.disposed || this.phase === phase) return;
    this.phase = phase;
    this.events.onPhase(phase);
  }

  private fail(error: LinkError, detail?: string): void {
    if (this.disposed || this.phase === 'closed') return;
    this.events.onError(error, detail);
    this.close(false);
  }

  async createOffer(): Promise<void> {
    this.attach(this.pc.createDataChannel('input', { ordered: false, maxRetransmits: 0 }));
    this.attach(this.pc.createDataChannel('control', { ordered: true }));
    await this.describe(() => this.pc.createOffer(), 'offer-ready');
  }

  async acceptOffer(text: string): Promise<void> {
    const description = decodeCode(text, 'offer');
    if (!description) return this.events.onError('bad-code');
    try {
      await this.pc.setRemoteDescription(description);
    } catch {
      return this.events.onError('bad-code');
    }
    await this.describe(() => this.pc.createAnswer(), 'answer-ready');
  }

  async acceptAnswer(text: string): Promise<void> {
    const description = decodeCode(text, 'answer');
    if (!description) return this.events.onError('bad-code');
    try {
      await this.pc.setRemoteDescription(description);
    } catch {
      return this.events.onError('bad-code');
    }
    this.setPhase('connecting');
    this.arm(CONNECT_TIMEOUT);
  }

  private async describe(create: () => Promise<RTCSessionDescriptionInit>, ready: LinkPhase): Promise<void> {
    this.setPhase('gathering');
    try {
      await this.pc.setLocalDescription(await create());
      // ICE候補をすべて含めた1つのコードにするため、収集完了(または時間切れ)を待つ
      await new Promise<void>((resolve) => {
        if (this.pc.iceGatheringState === 'complete') return resolve();
        const timer = window.setTimeout(resolve, GATHER_TIMEOUT);
        this.pc.addEventListener('icegatheringstatechange', () => {
          if (this.pc.iceGatheringState === 'complete') {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      if (this.disposed) return;
      this.code = encodeCode(this.pc.localDescription!);
      // 相手の作業待ちなので、ここではまだタイムアウトを設けない
      if (this.phase === 'gathering') this.setPhase(ready);
    } catch {
      this.fail('failed');
    }
  }

  private arm(ms: number): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      if (this.phase !== 'connected') this.fail('timeout');
    }, ms);
  }

  private attach(channel: RTCDataChannel): void {
    channel.binaryType = 'arraybuffer';
    if (channel.label === 'input') {
      this.input = channel;
      channel.addEventListener('message', (e: MessageEvent<unknown>) => {
        if (e.data instanceof ArrayBuffer && e.data.byteLength <= MAX_DATAGRAM) this.events.onDatagram(new Uint8Array(e.data));
      });
    } else if (channel.label === 'control') {
      this.control = channel;
      channel.addEventListener('message', (e: MessageEvent<unknown>) => {
        if (typeof e.data === 'string' && e.data.length < 4096) this.onControl(e.data);
      });
      channel.addEventListener('close', () => this.close(false));
    } else {
      channel.close();
      return;
    }
    channel.addEventListener('open', () => this.maybeHello());
    if (channel.readyState === 'open') this.maybeHello();
  }

  private maybeHello(): void {
    if (this.input?.readyState !== 'open' || this.control?.readyState !== 'open' || this.phase === 'handshake') return;
    this.setPhase('handshake');
    this.arm(CONNECT_TIMEOUT / 2);
    this.sendControl({
      type: 'hello',
      protocol: PROTOCOL_VERSION,
      rules: RULES_VERSION,
      tickRate: TICK_RATE,
      build: BUILD_ID,
      engine: this.engine,
      player: this.role === 'host' ? 0 : 1,
      terms: this.role === 'host' ? this.terms : null,
    });
  }

  private sendControl(message: Control): void {
    if (this.control?.readyState === 'open') this.control.send(JSON.stringify(message));
  }

  private onControl(text: string): void {
    let m: Control;
    try {
      m = JSON.parse(text) as Control;
    } catch {
      return;
    }
    if (typeof m !== 'object' || m === null) return;
    switch (m.type) {
      case 'hello': {
        const mine = `p${PROTOCOL_VERSION}/r${RULES_VERSION}/${TICK_RATE}Hz/${BUILD_ID}`;
        const theirs = `p${m.protocol}/r${m.rules}/${m.tickRate}Hz/${String(m.build).slice(0, 16)}`;
        if (mine !== theirs || m.player !== (this.role === 'host' ? 1 : 0)) return this.fail('version', theirs);
        if (m.engine !== this.engine) return this.fail('engine', String(m.engine).slice(0, 24));
        const terms = this.role === 'host' ? this.terms : m.terms;
        if (
          !terms ||
          !Number.isInteger(terms.seed) ||
          !Number.isInteger(terms.inputDelay) ||
          terms.inputDelay < 0 ||
          terms.inputDelay > 12 ||
          !Number.isInteger(terms.predictionWindow) ||
          terms.predictionWindow < 2 ||
          terms.predictionWindow > 30
        ) {
          return this.fail('version', theirs);
        }
        this.agreed = terms;
        this.sendControl({ type: 'ready' });
        this.maybeStart();
        break;
      }
      case 'ready':
        this.remoteReady = true;
        this.maybeStart();
        break;
      case 'ping':
        if (typeof m.t === 'number') this.sendControl({ type: 'pong', t: m.t });
        break;
      case 'pong':
        if (typeof m.t === 'number') {
          const rtt = performance.now() - m.t;
          if (rtt >= 0 && rtt < 60000) this.rttMs = this.rttMs === null ? rtt : this.rttMs * 0.8 + rtt * 0.2;
        }
        break;
      case 'rematch':
        this.wantRematch[1] = true;
        this.maybeRematch();
        break;
      case 'bye':
        this.close(false);
        break;
    }
  }

  private maybeStart(): void {
    if (!this.agreed || !this.remoteReady || this.phase !== 'handshake') return;
    clearTimeout(this.timer);
    this.setPhase('connected');
    const ping = (): void => this.sendControl({ type: 'ping', t: performance.now() });
    ping();
    this.pinger = window.setInterval(ping, 500);
    this.events.onReady(this.agreed, this.role === 'host' ? 0 : 1);
  }

  /** 双方が希望したら、同じ接続のまま次のseedで再戦する */
  requestRematch(): void {
    if (this.wantRematch[0]) return;
    this.wantRematch[0] = true;
    this.sendControl({ type: 'rematch' });
    this.maybeRematch();
  }

  private maybeRematch(): void {
    if (!this.agreed || !this.wantRematch[0] || !this.wantRematch[1] || this.phase !== 'connected') return;
    this.wantRematch = [false, false];
    this.agreed = { ...this.agreed, seed: (this.agreed.seed + 1) | 0 };
    this.events.onReady(this.agreed, this.role === 'host' ? 0 : 1);
  }

  send(data: Uint8Array): void {
    // 送信が詰まっているなら捨てる。次のパケットが同じ入力を含む。
    if (this.input?.readyState === 'open' && this.input.bufferedAmount < 64 * 1024) this.input.send(data as Uint8Array<ArrayBuffer>);
  }

  close(notify = true): void {
    if (this.disposed) return;
    if (notify) this.sendControl({ type: 'bye' });
    this.setPhase('closed');
    this.disposed = true;
    clearTimeout(this.timer);
    clearInterval(this.pinger);
    // bye が送出される猶予を置いてから閉じる
    window.setTimeout(() => this.pc.close(), notify ? 150 : 0);
  }
}
