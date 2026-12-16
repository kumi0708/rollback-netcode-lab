import { describe, expect, it } from 'vitest';
import { BotSource } from '../../src/experiment/bot';
import { OBSTACLES } from '../../src/game/collision/arena';
import { isqrt, NO_HIT, sweepCircle, sweepRect, T_ONE } from '../../src/game/collision/math';
import { AXIS_MAX, inputAim, inputButtons, inputMoveX, inputMoveY, isValidInput, packInput, packRaw } from '../../src/game/input/input';
import { BTN_DASH, BTN_FIRE, BTN_SHIELD, FP, Mode, Phase, TUNING } from '../../src/game/simulation/constants';
import type { SimEvent } from '../../src/game/simulation/events';
import { COS, DIR_SHIFT, SIN } from '../../src/game/simulation/lut';
import { step } from '../../src/game/simulation/step';
import { B, bulletAt, createState, H, hashState, MAX_BULLETS, P, playerAt } from '../../src/game/state/layout';
import { randomInput } from '../helpers';

const RIGHT = 0;
const LEFT = 128;

describe('決定論シミュレーション', () => {
  it('T01: 同一seed・入力列なら全tickのハッシュが一致する', () => {
    for (const mode of [Mode.Match, Mode.Practice]) {
      const runs = [0, 1].map(() => {
        const s = createState({ seed: 5, mode });
        const a = randomInput(1);
        const b = randomInput(2);
        return Array.from({ length: 5000 }, (_, t) => {
          step(s, a(t), b(t));
          return hashState(s);
        });
      });
      expect(runs[0]).toEqual(runs[1]);
    }
  });

  it('基準ハッシュ: ルールや数値が意図せず変わったら失敗する', () => {
    const s = createState({ seed: 99, mode: Mode.Practice });
    const a = randomInput(21);
    const b = randomInput(22);
    for (let t = 0; t < 3000; t++) step(s, a(t), b(t));
    expect(hashState(s).toString(16)).toMatchInlineSnapshot(`"6fc77bd0"`);
  });

  it('T02: 任意tickの保存・復元後も最終状態が一致する', () => {
    const a = randomInput(3);
    const b = randomInput(4);
    const s = createState({ seed: 1, mode: Mode.Practice });
    const saved = new Map<number, Int32Array>();
    for (let t = 0; t < 1200; t++) {
      if (t % 97 === 0) saved.set(t, s.slice());
      step(s, a(t), b(t));
    }
    for (const [from, snapshot] of saved) {
      for (let t = from; t < 1200; t++) step(snapshot, a(t), b(t));
      expect(hashState(snapshot)).toBe(hashState(s));
    }
  });

  it('イベント収集の有無は判定に影響しない', () => {
    const a = randomInput(8);
    const b = randomInput(9);
    const x = createState({ seed: 1, mode: Mode.Practice });
    const y = x.slice();
    for (let t = 0; t < 1000; t++) {
      step(x, a(t), b(t), []);
      step(y, a(t), b(t));
    }
    expect(x).toEqual(y);
  });

  it('プレイヤーは障害物・外壁にめり込まない', () => {
    const s = createState({ seed: 3, mode: Mode.Practice });
    const a = randomInput(31, 14);
    const b = randomInput(32, 5);
    const r = TUNING.playerRadius;
    for (let t = 0; t < 20000; t++) {
      step(s, a(t), b(t));
      for (const i of [0, 1]) {
        const x = s[playerAt(i) + P.x]! / FP;
        const y = s[playerAt(i) + P.y]! / FP;
        expect(x).toBeGreaterThanOrEqual(TUNING.wallThickness + r - 0.1);
        expect(x).toBeLessThanOrEqual(TUNING.arenaWidth - TUNING.wallThickness - r + 0.1);
        expect(y).toBeGreaterThanOrEqual(TUNING.wallThickness + r - 0.1);
        expect(y).toBeLessThanOrEqual(TUNING.arenaHeight - TUNING.wallThickness - r + 0.1);
        for (const o of OBSTACLES) {
          const dx = x - Math.max(o.x, Math.min(x, o.x + o.w));
          const dy = y - Math.max(o.y, Math.min(y, o.y + o.h));
          expect(Math.hypot(dx, dy)).toBeGreaterThan(r - 0.6);
        }
      }
    }
  });

  it('射撃: 20ダメージ・12tick間隔・弾IDはプレイヤーごとの連番', () => {
    const s = createState({ seed: 1, mode: Mode.Lab, positions: [[300, 250], [420, 250]] });
    const events: SimEvent[] = [];
    for (let t = 0; t < 30; t++) step(s, packRaw(0, 0, RIGHT, BTN_FIRE), packRaw(0, 0, LEFT, 0), events);
    expect(events.filter((e) => e.type === 'fire').map((e) => [e.tick, e.bullet])).toEqual([[0, 0], [12, 2], [24, 4]]);
    expect(s[playerAt(1) + P.hp]).toBe(60);
  });

  it('ダッシュ: 押しっぱなしでは繰り返さず、再使用まで60tick', () => {
    const s = createState({ seed: 1, mode: Mode.Lab, positions: [[300, 560], [800, 560]] });
    const events: SimEvent[] = [];
    for (let t = 0; t < 200; t++) step(s, packRaw(0, 0, RIGHT, BTN_DASH), 0, events);
    expect(events.filter((e) => e.type === 'dash')).toHaveLength(1);
    for (let t = 0; t < 130; t++) step(s, packRaw(0, 0, RIGHT, t % 2 ? BTN_DASH : 0), 0, events);
    const ticks = events.filter((e) => e.type === 'dash').map((e) => e.tick);
    expect(ticks[2]! - ticks[1]!).toBeGreaterThanOrEqual(60);
  });

  it('シールド: 展開中は弾を防ぎ、再使用まで120tick', () => {
    const s = createState({ seed: 1, mode: Mode.Lab, positions: [[300, 250], [400, 250]] });
    const events: SimEvent[] = [];
    for (let t = 0; t < 14; t++) step(s, packRaw(0, 0, RIGHT, t < 2 ? BTN_FIRE : 0), packRaw(0, 0, LEFT, BTN_SHIELD), events);
    expect(events.some((e) => e.type === 'block')).toBe(true);
    expect(s[playerAt(1) + P.hp]).toBe(100);
    expect(s[playerAt(1) + P.shieldCd]).toBe(TUNING.shieldCooldown - 13);
  });

  it('同tickの相打ちは引き分けになる', () => {
    const s = createState({ seed: 1, mode: Mode.Match, positions: [[300, 250], [420, 250]], hp: [20, 20] });
    s[H.phase] = Phase.Fight;
    const events: SimEvent[] = [];
    for (let t = 0; t < 20; t++) step(s, packRaw(0, 0, RIGHT, BTN_FIRE), packRaw(0, 0, LEFT, BTN_FIRE), events);
    const end = events.find((e) => e.type === 'roundEnd')!;
    expect(end.value).toBe(2);
    expect([s[H.score0], s[H.score1]]).toEqual([0, 0]);
  });

  it('試合: 時間切れは残HP、2勝で終了する', () => {
    const s = createState({ seed: 1, mode: Mode.Match });
    const events: SimEvent[] = [];
    for (let t = 0; t < 20000 && s[H.phase] !== Phase.MatchEnd; t++) {
      if (s[H.phase] === Phase.Fight) s[playerAt(1) + P.hp] = 60;
      step(s, 0, 0, events);
    }
    expect(events.filter((e) => e.type === 'roundEnd').map((e) => e.value)).toEqual([0, 0]);
    expect(s[H.matchWinner]).toBe(0);
  });

  it('CPU同士の試合が成立し、同じseedなら同じ展開になる', () => {
    const play = () => {
      const s = createState({ seed: 4, mode: Mode.Practice });
      const a = new BotSource(0, 'hard', 10);
      const b = new BotSource(1, 'normal', 20);
      const events: SimEvent[] = [];
      for (let t = 0; t < 60 * 120; t++) {
        const ia = a.sample(t, s);
        const ib = b.sample(t, s);
        expect(isValidInput(ia) && isValidInput(ib)).toBe(true);
        step(s, ia, ib, events);
      }
      return { hash: hashState(s), events, score: [s[H.score0]!, s[H.score1]!] };
    };
    const x = play();
    expect(play().hash).toBe(x.hash);
    const count = (type: string) => x.events.filter((e) => e.type === type).length;
    if (process.env.DUMP) console.log(x.score, Object.fromEntries(['fire', 'hit', 'wall', 'block', 'dash', 'shield', 'ko'].map((k) => [k, count(k)])));
    expect(count('ko')).toBeGreaterThan(6);
    expect(count('dash')).toBeGreaterThan(5);
    expect(count('block')).toBeGreaterThan(0);
  });
});

describe('整数演算', () => {
  it('isqrt は安全整数の範囲で正確', () => {
    for (const n of [0, 1, 2, 3, 4, 15, 16, 17, 1e6, 2 ** 31 - 1, 2 ** 40 + 12345, 2 ** 52]) {
      const r = isqrt(n);
      expect(r * r).toBeLessThanOrEqual(n);
      expect((r + 1) * (r + 1)).toBeGreaterThan(n);
    }
  });

  it('衝突計算の中間値は 2^53 を超えない', () => {
    const speed = TUNING.bulletSpeed;
    const reach = (TUNING.shieldRadius + TUNING.bulletRadius) * FP + speed * Math.SQRT2;
    const b = 2 * reach * speed;
    const a = 2 * speed * speed;
    const c = 2 * reach * reach;
    expect(b * b).toBeLessThan(Number.MAX_SAFE_INTEGER);
    expect(a * c).toBeLessThan(Number.MAX_SAFE_INTEGER);
    expect(TUNING.arenaWidth * FP * T_ONE).toBeLessThan(Number.MAX_SAFE_INTEGER);
  });

  it('LUT は単位円から Q14 で1以内、対称性を保つ', () => {
    for (let i = 0; i < 256; i++) {
      expect(Math.abs(COS[i]! - Math.cos((i / 128) * Math.PI) * DIR_SHIFT)).toBeLessThanOrEqual(1);
      expect(Math.abs(SIN[i]! - Math.sin((i / 128) * Math.PI) * DIR_SHIFT)).toBeLessThanOrEqual(1);
      expect(COS[i]! + COS[(i + 128) & 255]!).toBe(0);
    }
  });

  it('高速移動でもすり抜けない', () => {
    expect(sweepCircle(0, 0, 100000, 0, 50000, 0, 10)).toBeLessThanOrEqual(T_ONE);
    expect(sweepCircle(0, 0, -100000, 0, 50000, 0, 10)).toBe(NO_HIT);
    expect(sweepRect(0, 0, 100000, 0, 49999, -5, 50001, 5)).toBeLessThanOrEqual(T_ONE);
    expect(sweepRect(0, 10, 100000, 0, 49999, -5, 50001, 5)).toBe(NO_HIT);
  });

  it('入力の量子化は往復し、不正値を拒否する', () => {
    const i = packInput(-1, 0.4, 300, BTN_FIRE | BTN_SHIELD);
    expect([inputMoveX(i), inputMoveY(i), inputAim(i), inputButtons(i)]).toEqual([-AXIS_MAX, 48, 44, 5]);
    expect(packInput(NaN, NaN, 0, 0)).toBe(0);
    expect(isValidInput(0xff000000)).toBe(false);
    expect(isValidInput(packRaw(-128, 0, 0, 0))).toBe(false);
    expect(isValidInput(-1)).toBe(false);
  });

  it('弾スロットが溢れても壊れない', () => {
    const s = createState({ seed: 1, mode: Mode.Lab });
    for (let k = 0; k < MAX_BULLETS; k++) {
      s[bulletAt(k) + B.active] = 1;
      s[bulletAt(k) + B.life] = 90;
      s[bulletAt(k) + B.x] = 100 * FP;
      s[bulletAt(k) + B.y] = 60 * FP;
      s[bulletAt(k) + B.id] = 1000 + k;
    }
    expect(() => step(s, packRaw(0, 0, 0, BTN_FIRE), 0)).not.toThrow();
  });
});
