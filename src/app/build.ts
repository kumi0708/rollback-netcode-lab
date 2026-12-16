declare const __BUILD_ID__: string;
export const BUILD_ID: string = typeof __BUILD_ID__ === 'undefined' ? 'dev' : __BUILD_ID__;
/** オンライン対戦の通信手順。互換性のない変更をしたら上げる。 */
export const PROTOCOL_VERSION = 1;
