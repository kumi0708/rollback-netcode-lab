# 検証結果

実施日: 2026-12-16。macOS 27.0.1 / Apple M2 / Node.js 24.21.0。

| ID | 内容 | 結果 | 場所 |
|---|---|---|---|
| T01–T02 | 決定論、保存と復元 | 合格 | `tests/unit/simulation.test.ts` |
| T03, T07, T08, T13 | 遅延0、弾のID、ロス・重複・逆転、Desync検出 | 合格 | `tests/integration/netcode.test.ts` |
| T04–T06, T09 | 強制訂正、HIT→MISS、MISS→HIT、予測の上限 | 合格 | `tests/integration/scenarios.test.ts` |
| T10–T11 | 同一条件、入力反映の差 | 合格 | `tests/unit/network.test.ts` ほか |
| T12 | 演出の重複防止 | 合格 | `tests/unit/effects.test.ts` |
| T14 | リプレイの再現 | 合格 | `tests/integration/replay.test.ts` |
| T15, T17, T19 | UI、画面幅、サブパスの本番ビルド | 合格（Chromium・WebKit） | `tests/e2e/app.spec.ts` |
| T16 | 2ブラウザのWebRTC | 合格（Chromium、同じPC上） | `tests/e2e/online.spec.ts` |
| T18 | 性能 | 下表 | 手元で計測 |

単体・結合テストは78件、ブラウザテストは27件。netcodeとシナリオの試験は GekkoNet WASM と TypeScript の両方で実行している。

## 訂正の実例（固定シナリオ、RTT 100ms）

| シナリオ | 到着時計 | 再計算 | HP |
|---|---|---|---|
| HIT → MISS | 73 | 11 tick（62..72） | 80 → 100 |
| MISS → HIT | 70 | 12 tick（58..69） | 100 → 80 |
| HIT → BLOCK | 72 | 12 tick（60..71） | 80 → 100 |

いずれも全入力の確定後、全tickのハッシュが基準シミュレーションと一致する。

## T16

ページを2つ開き、画面上の接続コードを交換して対戦した。参加側の送信に RTT 200ms・±30ms・ロス10% を加え、確定した244tickのハッシュが両端で一致。ホスト側の訂正は40回、最大8tick、実RTTは3.4ms。切断の表示も確認した。

## T18

Chromium 159（ヘッドレス、ANGLE Metal）、1920×1080、2画面比較、CPU同士、各30秒。

| 条件 | フレーム間隔 p50 / p95 / p99 | 20ms超 | 1フレームのCPU | 訂正（最大） | 再計算1回 | 停止 |
|---|---|---|---|---|---|---|
| 200ms ±30 ロス5% | 16.7 / 16.8 / 16.8 ms | 17 / 1782 | 0.97 ms | 322回（8 tick） | 43.8 µs | 0 tick |
| 300ms ±60 ロス10% | 16.7 / 16.7 / 16.8 ms | 10 / 1791 | 0.70 ms | 302回（12 tick） | 40.4 µs | 11 tick |

「1フレームのCPU」はJavaScriptの処理時間で、GPUの処理は含まない。

## 公開環境

GitHub Actions（Ubuntu、Chromium）で単体・結合・ブラウザテストが合格。公開先 https://kumi0708.github.io/rollback-netcode-lab/ では、`tests/e2e` のChromium分を実行して確認した。

## 未検証

- インターネット越し、異なるNAT間、TURN経由のオンライン対戦。
- スマホ・タブレットの実機（画面幅とタッチはエミュレーション）。
- Firefox。
- 実物のゲームパッド。
- 音の聴感。
- WebKitでのWebRTC対戦、異なるブラウザ同士の対戦。
