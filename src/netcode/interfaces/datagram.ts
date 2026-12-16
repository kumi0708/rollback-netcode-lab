/**
 * 1 クロックtick・1方向につき必ず 1 データグラムにまとめる。
 * これにより Delay と Rollback で内部メッセージ数が違っても
 * 「同じ論理ID (方向, 送信tick) には同じ配送判断」を適用できる。
 *
 * 形式: [magic:u8][count:u8] ( [length:u16le][bytes] )*
 */
const MAGIC = 0xa7;
export const MAX_DATAGRAM = 16 * 1024;

export function encodeBundle(messages: readonly Uint8Array[]): Uint8Array {
  if (messages.length > 255) throw new Error('too many messages in one datagram');
  let size = 2;
  for (const m of messages) size += 2 + m.length;
  const out = new Uint8Array(size);
  out[0] = MAGIC;
  out[1] = messages.length;
  let at = 2;
  for (const m of messages) {
    out[at] = m.length & 0xff;
    out[at + 1] = m.length >>> 8;
    out.set(m, at + 2);
    at += 2 + m.length;
  }
  return out;
}

/** 壊れたデータは null。呼び出し側は捨てるだけでよい。 */
export function decodeBundle(data: Uint8Array): Uint8Array[] | null {
  if (data.length < 2 || data.length > MAX_DATAGRAM || data[0] !== MAGIC) return null;
  const count = data[1]!;
  const out: Uint8Array[] = [];
  let at = 2;
  for (let i = 0; i < count; i++) {
    if (at + 2 > data.length) return null;
    const length = data[at]! | (data[at + 1]! << 8);
    at += 2;
    if (at + length > data.length) return null;
    out.push(data.slice(at, at + length));
    at += length;
  }
  return at === data.length ? out : null;
}
