import type { ReplayFile } from '../replay/replay';

/** リプレイをJSONとして保存し、付けたファイル名を返す */
export function downloadReplay(file: ReplayFile): string {
  const stamp = file.createdAt.slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const name = `rollback-arena-${file.kind}-${stamp}.json`;
  const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return name;
}
