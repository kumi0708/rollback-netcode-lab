import type { SoundCue } from '../rendering/Effects';

/** すべて Web Audio で合成する。音源ファイルは使わない。ユーザー操作まで AudioContext を作らない。 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private music!: GainNode;
  private noise!: AudioBuffer;
  private timer = 0;
  private nextNote = 0;
  private stepIndex = 0;
  private readonly lastPlayed = new Map<SoundCue, number>();
  private volume = 0.7;
  private musicVolume = 0.35;
  private muted = false;
  /** 盛り上がり 0..1。戦闘中だけ打楽器を重ねる */
  intensity = 0;

  get started(): boolean {
    return this.ctx !== null;
  }

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.ratio.value = 8;
    limiter.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.connect(limiter);
    this.sfx = ctx.createGain();
    this.sfx.connect(this.master);
    this.music = ctx.createGain();
    this.music.connect(this.master);
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.applyVolume();
    this.nextNote = ctx.currentTime + 0.1;
    this.timer = window.setInterval(() => this.schedule(), 60);
  }

  configure(volume: number, musicVolume: number, muted: boolean): void {
    this.volume = volume;
    this.musicVolume = musicVolume;
    this.muted = muted;
    this.applyVolume();
  }

  private applyVolume(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted ? 0 : 1, t, 0.02);
    this.sfx.gain.setTargetAtTime(this.volume, t, 0.02);
    this.music.gain.setTargetAtTime(this.musicVolume * 0.5, t, 0.05);
  }

  private voice(x: number): AudioNode {
    const pan = this.ctx!.createStereoPanner();
    pan.pan.value = Math.max(-0.7, Math.min(0.7, (x - 480) / 560));
    pan.connect(this.sfx);
    return pan;
  }

  private tone(out: AudioNode, type: OscillatorType, from: number, to: number, duration: number, gain: number, delay = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + duration);
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(gain, t + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(env).connect(out);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  private burst(out: AudioNode, type: BiquadFilterType, from: number, to: number, duration: number, gain: number, delay = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = 1.1;
    filter.frequency.setValueAtTime(from, t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(30, to), t + duration);
    const env = ctx.createGain();
    env.gain.setValueAtTime(gain, t);
    env.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    source.connect(filter).connect(env).connect(out);
    source.start(t, Math.random() * 0.5, duration + 0.02);
  }

  play(cue: SoundCue, x: number): void {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    // 同じ音が同時刻に重なって割れるのを防ぐ
    const last = this.lastPlayed.get(cue) ?? -1;
    if (ctx.currentTime - last < 0.035) return;
    this.lastPlayed.set(cue, ctx.currentTime);
    const out = this.voice(x);
    const v = 1 + (Math.random() - 0.5) * 0.08;
    switch (cue) {
      case 'fire':
        this.tone(out, 'square', 1250 * v, 190, 0.09, 0.15);
        this.tone(out, 'sine', 240, 70, 0.08, 0.28);
        this.burst(out, 'highpass', 5200, 2400, 0.045, 0.14);
        break;
      case 'hit':
        this.tone(out, 'sawtooth', 320 * v, 52, 0.2, 0.32);
        this.tone(out, 'sine', 130, 42, 0.24, 0.55);
        this.burst(out, 'bandpass', 2600, 500, 0.16, 0.42);
        break;
      case 'wall':
        this.burst(out, 'bandpass', 3400 * v, 1300, 0.05, 0.12);
        break;
      case 'block':
        this.tone(out, 'triangle', 1760 * v, 1170, 0.28, 0.24);
        this.tone(out, 'sine', 2640, 2200, 0.2, 0.12);
        this.burst(out, 'highpass', 4200, 6500, 0.08, 0.12);
        break;
      case 'dash':
        this.burst(out, 'bandpass', 420, 3600, 0.17, 0.4);
        this.tone(out, 'sine', 150, 420, 0.14, 0.16);
        break;
      case 'shield':
        this.tone(out, 'triangle', 330, 990, 0.16, 0.2);
        this.tone(out, 'sine', 495, 1485, 0.2, 0.12, 0.02);
        break;
      case 'ko':
        this.burst(out, 'lowpass', 5200, 70, 0.95, 0.85);
        this.tone(out, 'sine', 170, 27, 0.85, 0.9);
        this.tone(out, 'sawtooth', 620, 40, 0.5, 0.26);
        break;
      case 'respawn':
        this.tone(out, 'triangle', 220, 880, 0.3, 0.16);
        this.tone(out, 'triangle', 330, 1320, 0.3, 0.1, 0.08);
        break;
      case 'round':
        this.tone(out, 'square', 440, 440, 0.14, 0.11);
        this.tone(out, 'square', 660, 660, 0.3, 0.11, 0.14);
        break;
      case 'match':
        [392, 523, 659, 784].forEach((n, i) => this.tone(out, 'square', n, n, 0.26, 0.11, i * 0.12));
        break;
      case 'rollback':
        // 巻き戻し: 短い逆回転風の2音
        this.tone(out, 'triangle', 880, 440, 0.05, 0.1);
        this.tone(out, 'triangle', 440, 1175, 0.07, 0.1, 0.05);
        break;
    }
  }

  /** 16ステップの低音リフ + パッド。戦闘中は打楽器が加わる */
  private schedule(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.currentTime - this.nextNote > 0.5) this.nextNote = ctx.currentTime + 0.05;
    const sixteenth = 60 / 112 / 4;
    const roots = [45, 45, 41, 43];
    const riff = [0, 12, 0, 7, 12, 0, 10, 12, 0, 12, 3, 7, 12, 0, 10, 7];
    const hz = (n: number): number => 440 * 2 ** ((n - 69) / 12);
    while (this.nextNote < ctx.currentTime + 0.18) {
      if (!this.muted && this.musicVolume > 0) {
        const t = this.nextNote;
        const i = this.stepIndex % 16;
        const root = roots[Math.floor(this.stepIndex / 32) % 4]!;
        this.note(t, 'sawtooth', hz(root + riff[i]! - 12), sixteenth * 0.85, i % 4 === 0 ? 0.2 : 0.12, 260 + this.intensity * 620 + (i % 8) * 40);
        if (this.stepIndex % 32 === 0) {
          for (const n of [0, 7, 15, 19]) this.note(t, 'triangle', hz(root + 12 + n), sixteenth * 30, 0.045, 1400);
        }
        if (this.intensity > 0.3) {
          if (i % 4 === 0) this.note(t, 'sine', 62, 0.16, 0.5, 4000, 32);
          if (i % 4 === 2) this.hat(t, 0.05);
          if (i === 4 || i === 12) this.hat(t, 0.14, 1800);
        }
      }
      this.nextNote += sixteenth;
      this.stepIndex++;
    }
  }

  private note(t: number, type: OscillatorType, frequency: number, duration: number, gain: number, cutoff: number, slide = frequency): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, t);
    osc.frequency.exponentialRampToValueAtTime(slide, t + duration);
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    filter.Q.value = 3;
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + Math.min(0.01, duration / 4));
    env.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(filter).connect(env).connect(this.music);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  private hat(t: number, gain: number, frequency = 7200): void {
    const ctx = this.ctx!;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = frequency;
    const env = ctx.createGain();
    env.gain.setValueAtTime(gain, t);
    env.gain.exponentialRampToValueAtTime(0.0001, t + (frequency < 4000 ? 0.12 : 0.04));
    source.connect(filter).connect(env).connect(this.music);
    source.start(t, Math.random() * 0.5, 0.15);
  }

  dispose(): void {
    clearInterval(this.timer);
    void this.ctx?.close();
    this.ctx = null;
  }
}
