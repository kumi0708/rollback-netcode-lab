import wasmUrl from './gekkonet.wasm?url';

let modulePromise: Promise<WebAssembly.Module> | null = null;

/** コンパイルは1回だけ。インスタンスはクライアントごとに作る。 */
export function loadGekkoModule(): Promise<WebAssembly.Module> {
  modulePromise ??= fetch(wasmUrl)
    .then((response) => {
      if (!response.ok) throw new Error(`gekkonet.wasm: HTTP ${response.status}`);
      // MIME 設定に依存しないよう compileStreaming ではなく arrayBuffer 経由にする
      return response.arrayBuffer();
    })
    .then((bytes) => WebAssembly.compile(bytes));
  modulePromise.catch(() => {
    modulePromise = null;
  });
  return modulePromise;
}
