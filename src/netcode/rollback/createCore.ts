import { GekkoCore } from '../gekkonet/GekkoCore';
import type { RollbackCore, RollbackCoreOptions } from '../interfaces/types';
import { TsRollbackCore } from './TsRollbackCore';

/** module があれば GekkoNet WASM、なければ TypeScript フォールバック。kind は実際に作ったものを返す。 */
export function createRollbackCore(module: WebAssembly.Module | null, options: RollbackCoreOptions): RollbackCore {
  return module ? new GekkoCore(module, options) : new TsRollbackCore(options);
}
