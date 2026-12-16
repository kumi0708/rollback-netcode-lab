# 設計

```mermaid
flowchart TB
  In["入力元<br>人間 / CPU / 台本 / 記録"] --> Trace["InputTrace<br>全入力 + 基準シミュレーション"]
  Clock["Experiment<br>60Hzの実験時計"] --> Trace
  Trace --> D["Delay: 2クライアント"]
  Trace --> R["Rollback: 2クライアント"]
  D <--> ND["SimNetwork"]
  R <--> NR["SimNetwork (同じseed・条件)"]
  R --> Core["RollbackCore<br>GekkoNet WASM / TypeScript"]
  D --> Step["step(): 決定論シミュレーション"]
  Core --> Step
  D --> View["ArenaRenderer / HUD"]
  R --> View
  R --> Log["TickRecord / RollbackEvent<br>タイムライン・ログ・計測"]
  Trace -. "全確定tickのハッシュ照合" .-> Log
```

| 場所 | 役割 |
|---|---|
| `src/game` | ルール。整数のみ。通信も描画も知らない |
| `src/netcode` | Delay / Rollback クライアント、GekkoNet境界、TypeScriptコア |
| `src/network` | 疑似ネットワークとWebRTC |
| `src/experiment` | 実験時計、入力トレース、CPU、シナリオ、オンライン対戦の進行 |
| `src/rendering` `src/audio` | 描画と音。シミュレーションへ値を戻さない |
| `src/app` `src/ui` | コントローラーとReact UI |

## 決定論

- `GameState` は固定長の `Int32Array`。座標はQ8固定小数点、方向は256分割の表引き、乱数は状態内の整数。保存と復元は配列コピー、比較はFNV-1aハッシュ。
- 入力は32bitに量子化する。マウス角度などの浮動小数はここで消える。
- 弾IDはプレイヤーごとの連番。相手の入力で再計算しても自分の弾のIDは変わらない。

## 比較の公平さ

- 入力nは実験時計nで一度だけ捕捉し、両方式へ同じ値を渡す。
- パケットの喪失・遅延は `(通信seed, 方向, 送信時計)` のハッシュだけで決まる。方式・端末性能・フレームレートに依存しない。
- 片道遅延は `RTT/2 ± ジッター` を1tick単位に切り上げる。0msなら同じクロックで届く。
- 実装の壁時計は描画の進行にだけ使う。GekkoNet内部の時刻と乱数もJSから注入している。

## 記録と巻き戻し操作

過去への移動は状態の保存ではなく、記録した入力と設定変更から実験を作り直して行う。リプレイも同じ経路を通るので、予測の外れ方や訂正の列まで再現する。

## 演出

イベントにはtickを含まない決定論IDが付く。同じIDの演出は一度だけ出し、訂正で消えたイベントは粒子を消して取消の印を出す。KO・ラウンド終了・勝敗画面は、入力が確定してから出す。
