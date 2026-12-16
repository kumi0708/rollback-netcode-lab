# GekkoNet の WASM 化

**結論: 採用。** 無改変の GekkoNet が単独のWASMモジュールとして動き、Rollback側の既定エンジンになっている。

| 項目 | 値 |
|---|---|
| 上流 | https://github.com/HeatXD/GekkoNet |
| コミット | `14cbd83db794049fab0ab7940d83345298117b7d` |
| コンパイラ | Emscripten 7.0.5（emsdk、Python 3.10以上が必要） |
| 主なオプション | `-O3 -flto -std=gnu++20 -DGEKKONET_NO_ASIO -sSTANDALONE_WASM --no-entry` |
| 成果物 | `src/netcode/gekkonet/gekkonet.wasm`（98,340 bytes） |
| SHA-256 | `9503c9c8f8b96e4645b4903155b7f2657f4207a2fd2c5e2c5ac53a7ee7de92bb` |

同じ環境で2回ビルドし、SHA-256が一致することを確認した。

## 進め方

- **通信**: ASIOを外し、`GekkoNetAdapter` を自前で実装した。バイト列を出し入れするだけで、疑似ネットワークとWebRTCのどちらにもつながる。
- **時刻と乱数**: `clock_time_get` と `random_get` をJSから渡す。ローカル実験では仮想時計を渡すので、再送などの内部タイマーも毎回同じに動く。
- **1モジュール = 1クライアント**: 1プロセス内の2端末がグローバル状態を共有しない。
- **状態の受け渡し**: Save / Load / Advance の要求を順に取り出し、JS側のシミュレーションが線形メモリへコピーする。
- **確定フレームの取得**: 公開APIでは「どこまで相手の入力が届いたか」を細かく得られないため、C++の明示的インスタンス化で内部変数を読む。読み取り専用で、上流ソースは変更していない。コミットを更新するときは `glue.cpp` の確認が必要。

## つまずいた点

- `replay.cpp` が `try` を使うため `-fno-exceptions` ではビルドできない。`-sDISABLE_EXCEPTION_CATCHING=1` にした。
- GekkoNetの「frame g を処理した後の保存」は、このアプリの `state[g+1]`（処理前の状態）にあたる。
- 入力遅延dでは、コアのframe g がアプリの tick g−d に対応する。

## 再ビルド

```bash
EMSDK_ENV=/path/to/emsdk/emsdk_env.sh npm run build:wasm
```

スクリプトが固定コミットを取得し、上流に変更がないことを確かめてからビルドする。CIは同梱バイナリのSHA-256だけを照合し、再ビルドはしない。
