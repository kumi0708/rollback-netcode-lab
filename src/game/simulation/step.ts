import { BOUNDS_FP, OBSTACLES_FP } from '../collision/arena';
import { clamp, idiv, isqrt, NO_HIT, sweepCircle, sweepRect, T_ONE } from '../collision/math';
import { inputAim, inputButtons, inputMoveX, inputMoveY, type PackedInput } from '../input/input';
import { B, bulletAt, H, MAX_BULLETS, P, playerAt, SPAWNS, type GameState } from '../state/layout';
import { BTN_DASH, BTN_FIRE, BTN_SHIELD, FP, Mode, Phase, PLAYERS, TUNING as T } from './constants';
import type { SimEvent, SimEventType } from './events';
import { COS, DIR_SHIFT, SIN } from './lut';
import { nextRandom } from './rng';

const R = T.playerRadius * FP;
const BR = T.bulletRadius * FP;
const MUZZLE = (T.playerRadius + 8) * FP;
const AXIS_FULL = 112;

type Emit = (type: SimEventType, key: string, player: number, bullet: number, x: number, y: number, value: number) => void;

/**
 * 状態を1tick進める(破壊的)。処理順はすべて固定:
 *   ボタン → 移動 → プレイヤー押し離し → 射撃 → 弾(スロット順) → KO → ラウンド進行
 * events を渡すとこのtickで起きた出来事を追記する。判定はeventsの有無に影響されない。
 */
export function step(s: GameState, input0: PackedInput, input1: PackedInput, events?: SimEvent[]): void {
  const tick = s[H.tick]!;
  const emit: Emit = (type, key, player, bullet, x, y, value) => {
    events?.push({ id: `${type}:${key}`, tick, type, player, bullet, x: x / FP, y: y / FP, value });
  };

  const fighting = s[H.phase] === Phase.Fight;
  for (let i = 0; i < PLAYERS; i++) {
    updatePlayer(s, i, i === 0 ? input0 : input1, fighting, tick, emit);
  }
  separatePlayers(s);
  for (let i = 0; i < PLAYERS; i++) {
    tryFire(s, i, i === 0 ? input0 : input1, fighting, tick, emit);
  }
  for (let slot = 0; slot < MAX_BULLETS; slot++) updateBullet(s, slot, tick, emit);
  resolveKnockouts(s, emit);
  advancePhase(s, tick, emit);

  for (let i = 0; i < PLAYERS; i++) {
    s[playerAt(i) + P.prevButtons] = inputButtons(i === 0 ? input0 : input1);
  }
  s[H.tick] = tick + 1;
}

function updatePlayer(s: GameState, i: number, input: PackedInput, fighting: boolean, tick: number, emit: Emit): void {
  const p = playerAt(i);
  if (s[p + P.alive] === 0) {
    if (s[H.mode] === Mode.Practice && --s[p + P.respawn]! <= 0) respawn(s, i, tick, emit);
    return;
  }

  s[p + P.aim] = inputAim(input);
  const buttons = fighting ? inputButtons(input) : 0;
  const pressed = buttons & ~s[p + P.prevButtons]!;
  const mx = fighting ? clamp(inputMoveX(input), -AXIS_FULL, AXIS_FULL) : 0;
  const my = fighting ? clamp(inputMoveY(input), -AXIS_FULL, AXIS_FULL) : 0;
  const mag = isqrt(mx * mx + my * my);

  if (s[p + P.fireCd]! > 0) s[p + P.fireCd]!--;
  if (s[p + P.dashCd]! > 0) s[p + P.dashCd]!--;
  if (s[p + P.shieldCd]! > 0) s[p + P.shieldCd]!--;

  // シールド: 押した瞬間に展開。最低時間を過ぎて離すか、最大時間で解除。
  if (s[p + P.shieldTicks]! > 0) {
    const elapsed = T.shieldTicks - s[p + P.shieldTicks]!;
    s[p + P.shieldTicks]!--;
    if (elapsed >= T.shieldMinTicks && (buttons & BTN_SHIELD) === 0) s[p + P.shieldTicks] = 0;
  } else if (pressed & BTN_SHIELD && s[p + P.shieldCd] === 0 && s[p + P.dashTicks] === 0) {
    s[p + P.shieldTicks] = T.shieldTicks;
    s[p + P.shieldCd] = T.shieldCooldown;
    emit('shield', `${i}:${tick}`, i, -1, s[p + P.x]!, s[p + P.y]!, 0);
  }

  // ダッシュ: 移動入力の方向、無入力なら照準方向。無敵はない。
  if (pressed & BTN_DASH && s[p + P.dashCd] === 0 && s[p + P.shieldTicks] === 0) {
    const aim = s[p + P.aim]!;
    const dirX = mag > 0 ? idiv(mx * DIR_SHIFT, mag) : COS[aim]!;
    const dirY = mag > 0 ? idiv(my * DIR_SHIFT, mag) : SIN[aim]!;
    s[p + P.dashVx] = idiv(dirX * T.dashSpeed, DIR_SHIFT);
    s[p + P.dashVy] = idiv(dirY * T.dashSpeed, DIR_SHIFT);
    s[p + P.dashTicks] = T.dashTicks;
    s[p + P.dashCd] = T.dashCooldown;
    emit('dash', `${i}:${tick}`, i, -1, s[p + P.x]!, s[p + P.y]!, 0);
  }

  if (s[p + P.dashTicks]! > 0) {
    s[p + P.dashTicks]!--;
    s[p + P.vx] = s[p + P.dashVx]!;
    s[p + P.vy] = s[p + P.dashVy]!;
    // 終わり際に通常速度へ落とし、滑りすぎないようにする
    if (s[p + P.dashTicks] === 0) {
      s[p + P.vx] = idiv(s[p + P.dashVx]!, 3);
      s[p + P.vy] = idiv(s[p + P.dashVy]!, 3);
    }
  } else {
    const speed = s[p + P.shieldTicks]! > 0 ? T.moveSpeed >> 1 : T.moveSpeed;
    const denom = mag > AXIS_FULL ? mag : AXIS_FULL;
    const targetX = idiv(mx * speed, denom);
    const targetY = idiv(my * speed, denom);
    s[p + P.vx] = s[p + P.vx]! + clamp(targetX - s[p + P.vx]!, -T.acceleration, T.acceleration);
    s[p + P.vy] = s[p + P.vy]! + clamp(targetY - s[p + P.vy]!, -T.acceleration, T.acceleration);
  }

  s[p + P.x] = s[p + P.x]! + s[p + P.vx]!;
  s[p + P.y] = s[p + P.y]! + s[p + P.vy]!;
  collideWorld(s, p);
}

/** 円 vs 障害物・外壁。1tickの最大移動量(12単位)は最小の壁厚(24単位)より小さいため貫通しない。 */
function collideWorld(s: GameState, p: number): void {
  for (let pass = 0; pass < 2; pass++) {
    for (const [minX, minY, maxX, maxY] of OBSTACLES_FP) {
      const x = s[p + P.x]!;
      const y = s[p + P.y]!;
      const nx = clamp(x, minX, maxX);
      const ny = clamp(y, minY, maxY);
      const dx = x - nx;
      const dy = y - ny;
      const d2 = dx * dx + dy * dy;
      if (d2 >= R * R) continue;
      if (d2 === 0) {
        // 中心が矩形内: 最も近い辺へ押し出す (左→右→上→下の順で同値を解決)
        const left = x - minX;
        const right = maxX - x;
        const top = y - minY;
        const bottom = maxY - y;
        const m = Math.min(left, right, top, bottom);
        if (m === left) s[p + P.x] = minX - R;
        else if (m === right) s[p + P.x] = maxX + R;
        else if (m === top) s[p + P.y] = minY - R;
        else s[p + P.y] = maxY + R;
      } else {
        const d = isqrt(d2) || 1;
        s[p + P.x] = nx + idiv(dx * R, d);
        s[p + P.y] = ny + idiv(dy * R, d);
      }
    }
    s[p + P.x] = clamp(s[p + P.x]!, BOUNDS_FP.minX + R, BOUNDS_FP.maxX - R);
    s[p + P.y] = clamp(s[p + P.y]!, BOUNDS_FP.minY + R, BOUNDS_FP.maxY - R);
  }
}

function separatePlayers(s: GameState): void {
  const a = playerAt(0);
  const b = playerAt(1);
  if (s[a + P.alive] === 0 || s[b + P.alive] === 0) return;
  const dx = s[b + P.x]! - s[a + P.x]!;
  const dy = s[b + P.y]! - s[a + P.y]!;
  const min = R * 2;
  if (Math.abs(dx) >= min || Math.abs(dy) >= min) return;
  const d2 = dx * dx + dy * dy;
  if (d2 >= min * min) return;
  const d = isqrt(d2);
  const push = (min - d) >> 1;
  const px = d === 0 ? push : idiv(dx * push, d);
  const py = d === 0 ? 0 : idiv(dy * push, d);
  s[a + P.x] = s[a + P.x]! - px;
  s[a + P.y] = s[a + P.y]! - py;
  s[b + P.x] = s[b + P.x]! + px;
  s[b + P.y] = s[b + P.y]! + py;
  collideWorld(s, a);
  collideWorld(s, b);
}

function tryFire(s: GameState, i: number, input: PackedInput, fighting: boolean, tick: number, emit: Emit): void {
  const p = playerAt(i);
  if (!fighting || s[p + P.alive] === 0 || s[p + P.fireCd]! > 0) return;
  if ((inputButtons(input) & BTN_FIRE) === 0) return;
  if (s[p + P.shieldTicks]! > 0 || s[p + P.dashTicks]! > 0) return;

  let slot = -1;
  for (let k = 0; k < MAX_BULLETS; k++) {
    if (s[bulletAt(k) + B.active] === 0) {
      slot = k;
      break;
    }
  }
  if (slot < 0) return;

  const aim = s[p + P.aim]!;
  const x = s[p + P.x]!;
  const y = s[p + P.y]!;
  const ox = idiv(COS[aim]! * MUZZLE, DIR_SHIFT);
  const oy = idiv(SIN[aim]! * MUZZLE, DIR_SHIFT);
  const id = s[p + P.shotSeq]! * PLAYERS + i;
  s[p + P.shotSeq]!++;
  s[p + P.fireCd] = T.fireInterval;
  s[p + P.lastFireTick] = tick;
  emit('fire', `${id}`, i, id, x + ox, y + oy, aim);

  // 銃口が壁の中なら、壁越しに撃てないようその場で消す
  const t = worldHit(x, y, ox, oy);
  if (t <= T_ONE) {
    emit('wall', `${id}`, -1, id, x + idiv(ox * t, T_ONE), y + idiv(oy * t, T_ONE), i);
    return;
  }
  const b = bulletAt(slot);
  s[b + B.active] = 1;
  s[b + B.id] = id;
  s[b + B.owner] = i;
  s[b + B.x] = x + ox;
  s[b + B.y] = y + oy;
  s[b + B.dx] = idiv(COS[aim]! * T.bulletSpeed, DIR_SHIFT);
  s[b + B.dy] = idiv(SIN[aim]! * T.bulletSpeed, DIR_SHIFT);
  s[b + B.life] = T.bulletLife;
}

/** 弾の移動線分が外壁・障害物に当たる最初の時刻 */
function worldHit(x: number, y: number, dx: number, dy: number): number {
  let best = NO_HIT;
  for (const [minX, minY, maxX, maxY] of OBSTACLES_FP) {
    const t = sweepRect(x, y, dx, dy, minX - BR, minY - BR, maxX + BR, maxY + BR);
    if (t < best) best = t;
  }
  const limits = [
    [x, dx, BOUNDS_FP.minX + BR, BOUNDS_FP.maxX - BR],
    [y, dy, BOUNDS_FP.minY + BR, BOUNDS_FP.maxY - BR],
  ] as const;
  for (const [pos, d, lo, hi] of limits) {
    if (pos <= lo || pos >= hi) return 0;
    const edge = d > 0 ? hi : lo;
    if (d !== 0 && (d > 0 ? pos + d >= edge : pos + d <= edge)) {
      const t = idiv((edge - pos) * T_ONE, d);
      if (t < best) best = t;
    }
  }
  return best;
}

function updateBullet(s: GameState, slot: number, tick: number, emit: Emit): void {
  const b = bulletAt(slot);
  if (s[b + B.active] === 0) return;
  const id = s[b + B.id]!;
  const owner = s[b + B.owner]!;
  const x = s[b + B.x]!;
  const y = s[b + B.y]!;
  const dx = s[b + B.dx]!;
  const dy = s[b + B.dy]!;

  let best = worldHit(x, y, dx, dy);
  let victim = -1;
  for (let i = 0; i < PLAYERS; i++) {
    const p = playerAt(i);
    if (i === owner || s[p + P.alive] === 0) continue;
    const radius = (s[p + P.shieldTicks]! > 0 ? T.shieldRadius : T.playerRadius) * FP + BR;
    const t = sweepCircle(x, y, dx, dy, s[p + P.x]!, s[p + P.y]!, radius);
    if (t < best) {
      best = t;
      victim = i;
    }
  }

  if (best <= T_ONE) {
    const hx = x + idiv(dx * best, T_ONE);
    const hy = y + idiv(dy * best, T_ONE);
    s.fill(0, b, b + 8);
    if (victim < 0) {
      emit('wall', `${id}`, -1, id, hx, hy, owner);
      return;
    }
    const p = playerAt(victim);
    if (s[p + P.shieldTicks]! > 0) {
      emit('block', `${id}:${victim}`, victim, id, hx, hy, owner);
      return;
    }
    if (s[H.phase] !== Phase.Fight) return;
    s[p + P.hp] = Math.max(0, s[p + P.hp]! - T.damage);
    s[p + P.lastHitTick] = tick;
    s[p + P.vx] = s[p + P.vx]! + idiv(dx * T.knockback, T.bulletSpeed);
    s[p + P.vy] = s[p + P.vy]! + idiv(dy * T.knockback, T.bulletSpeed);
    emit('hit', `${id}:${victim}`, victim, id, hx, hy, s[p + P.hp]!);
    return;
  }

  s[b + B.x] = x + dx;
  s[b + B.y] = y + dy;
  if (--s[b + B.life]! <= 0) {
    s.fill(0, b, b + 8);
    emit('expire', `${id}`, -1, id, x + dx, y + dy, owner);
  }
}

/** KO は弾をすべて処理した後に判定するので、同tickの相打ちは必ず引き分けになる。 */
function resolveKnockouts(s: GameState, emit: Emit): void {
  for (let i = 0; i < PLAYERS; i++) {
    const p = playerAt(i);
    if (s[p + P.alive] === 0 || s[p + P.hp]! > 0) continue;
    s[p + P.alive] = 0;
    s[p + P.respawn] = T.respawnTicks;
    s[p + P.shieldTicks] = 0;
    s[p + P.dashTicks] = 0;
    if (s[H.mode] === Mode.Practice) s[H.score0 + (1 - i)]!++;
    emit('ko', `${i}:${s[H.round]}:${s[H.score0 + (1 - i)]}`, i, -1, s[p + P.x]!, s[p + P.y]!, 1 - i);
  }
}

function resetPlayer(s: GameState, i: number, x: number, y: number): void {
  const p = playerAt(i);
  s[p + P.x] = x * FP;
  s[p + P.y] = y * FP;
  s[p + P.vx] = 0;
  s[p + P.vy] = 0;
  s[p + P.hp] = T.maxHp;
  s[p + P.alive] = 1;
  s[p + P.respawn] = 0;
  s[p + P.fireCd] = 0;
  s[p + P.dashTicks] = 0;
  s[p + P.dashCd] = 0;
  s[p + P.shieldTicks] = 0;
  s[p + P.shieldCd] = 0;
  s[p + P.lastHitTick] = -1000;
}

const RESPAWN_POINTS: readonly (readonly [number, number])[] = [
  [110, 320],
  [850, 320],
  [110, 90],
  [850, 550],
  [110, 550],
  [850, 90],
];

/** 乱数で選んだ地点から順に見て、相手から最も遠い地点へ復帰する。 */
function respawn(s: GameState, i: number, tick: number, emit: Emit): void {
  const other = playerAt(1 - i);
  s[H.rng] = nextRandom(s[H.rng]!);
  const start = (s[H.rng]! >>> 0) % RESPAWN_POINTS.length;
  let best = RESPAWN_POINTS[start]!;
  let bestDistance = -1;
  for (let k = 0; k < RESPAWN_POINTS.length; k++) {
    const point = RESPAWN_POINTS[(start + k) % RESPAWN_POINTS.length]!;
    const dx = point[0] - idiv(s[other + P.x]!, FP);
    const dy = point[1] - idiv(s[other + P.y]!, FP);
    const d = dx * dx + dy * dy;
    if (d > bestDistance) {
      bestDistance = d;
      best = point;
    }
  }
  resetPlayer(s, i, best[0], best[1]);
  emit('respawn', `${i}:${tick}`, i, -1, best[0] * FP, best[1] * FP, 0);
}

function startRound(s: GameState, round: number, tick: number, emit: Emit): void {
  s[H.round] = round;
  s[H.phase] = Phase.Countdown;
  s[H.phaseTicks] = T.countdownTicks;
  s[H.roundTicks] = T.roundTicks;
  s[H.roundWinner] = -1;
  for (let i = 0; i < PLAYERS; i++) resetPlayer(s, i, SPAWNS[i]![0], SPAWNS[i]![1]);
  for (let k = 0; k < MAX_BULLETS; k++) s.fill(0, bulletAt(k), bulletAt(k) + 8);
  emit('roundStart', `${round}:${tick}`, -1, -1, 0, 0, round);
}

function advancePhase(s: GameState, tick: number, emit: Emit): void {
  if (s[H.mode] !== Mode.Match) return;
  switch (s[H.phase]) {
    case Phase.Countdown:
      if (--s[H.phaseTicks]! <= 0) s[H.phase] = Phase.Fight;
      return;
    case Phase.Fight: {
      s[H.roundTicks]!--;
      const a = playerAt(0);
      const b = playerAt(1);
      const anyDown = s[a + P.alive] === 0 || s[b + P.alive] === 0;
      if (!anyDown && s[H.roundTicks]! > 0) return;
      const ha = s[a + P.hp]!;
      const hb = s[b + P.hp]!;
      const winner = ha === hb ? 2 : ha > hb ? 0 : 1;
      s[H.roundWinner] = winner;
      if (winner < 2) s[H.score0 + winner]!++;
      s[H.phase] = Phase.RoundEnd;
      s[H.phaseTicks] = T.roundEndTicks;
      emit('roundEnd', `${s[H.round]}:${tick}`, -1, -1, 0, 0, winner);
      return;
    }
    case Phase.RoundEnd: {
      if (--s[H.phaseTicks]! > 0) return;
      const sa = s[H.score0]!;
      const sb = s[H.score1]!;
      if (sa >= T.winsNeeded || sb >= T.winsNeeded || s[H.round]! >= T.maxRounds) {
        s[H.matchWinner] = sa === sb ? 2 : sa > sb ? 0 : 1;
        s[H.phase] = Phase.MatchEnd;
        emit('matchEnd', `${tick}`, -1, -1, 0, 0, s[H.matchWinner]!);
      } else {
        startRound(s, s[H.round]! + 1, tick, emit);
      }
      return;
    }
    default:
      return;
  }
}
