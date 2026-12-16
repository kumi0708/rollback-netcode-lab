# ROLLBACK ARENA — Rollback Netcode Lab

[English](README.en.md)

**▶ 遊ぶ: https://kumi0708.github.io/rollback-netcode-lab/**

遅れて届いた入力が、過去を書き換える。その瞬間を目で見て、自分で操作して確かめられるブラウザ対戦アクションです。
同じ試合を **Delay**（入力が揃うまで待つ）と **Rollback**（予測で進め、後から直す）で同時に動かし、遅延・ジッター・パケットロスを加えながら比べられます。

![命中の予測が、遅れて届いた回避で取り消される](docs/images/hit-to-miss.gif)

右のRollback側は一度「命中、HP 80」と予測します。相手のダッシュ入力が11tick遅れて届くと、tick 62の状態へ戻して計算し直し、HPは100へ戻ります。左のDelay側は間違えない代わりに、入力が届くまで止まります。

| 比較 | 対戦 |
|---|---|
| ![比較画面](docs/images/compare.png) | ![対戦画面](docs/images/battle.png) |

![タイムラインと訂正ログ](docs/images/timeline.png)

## 30秒で体験する

1. 開始画面で「30秒で体験する」を押す。RTT 0ms→300msで、操作の重さの違いがわかります。
2. 「自動実演」で HIT → MISS を見る。見どころは自動で減速します。
3. 「比較」で通信条件のスライダーを動かす。2画面には同じ入力と同じ配送判断が渡ります。
4. 一時停止して `,` と `.` で1tickずつ動かす。タイムラインのtickを選ぶと、使った入力・到着時刻・状態ハッシュが見られます。

## 操作

| 操作 | キーボード・マウス | ゲームパッド | スマホ |
|---|---|---|---|
| 移動 | WASD / 矢印 | 左スティック | 左の円 |
| 照準 | マウス | 右スティック | 右の円 |
| 射撃 | 左クリック | RT / RB | 右の円を大きく倒す |
| ダッシュ | Space | A / LB | ダッシュ |
| シールド | 右クリック / Shift | B / LT | 盾 |
| 一時停止 | Esc（ローカルのみ） | — | ボタン |

## しくみ

1. 相手の入力が未着なら、直前の入力が続くと**予測**して先へ進む。
2. 実際の入力が予測と違っていたら、そのtickの**状態を復元**する。
3. 正しい入力で現在まで**再計算**し、予測で出した演出も取り消す・出し直す。

Delayは予測しないので間違えませんが、入力バッファの分だけ操作が遅れ、途絶えると止まります。Rollbackも遅延を消すわけではなく、予測の上限（既定12tick）を超えると止まります。「予測の上限」の実演で確認できます。

### エンジン

Rollback側は [GekkoNet](https://github.com/HeatXD/GekkoNet) のC++ソースを**無改変で**WebAssemblyにして使っています（コミット `14cbd83`、98KB）。画面の各ペインと設定には、実際に動いているエンジン名が出ます。WASMを読み込めない環境では、同じ境界を実装したTypeScript版に切り替わり、`TypeScript fallback` と表示します。Delay側は自作のロックステップです。

- 設計: [docs/architecture.md](docs/architecture.md)
- WASM化の経緯と再ビルド: [docs/gekkonet-wasm-poc.md](docs/gekkonet-wasm-poc.md)
- 実装上の判断と制限: [docs/implementation-notes.md](docs/implementation-notes.md)
- テスト結果と実測値: [docs/verification.md](docs/verification.md)

### 正しさの確認

ゲーム状態は整数だけの固定長配列で、毎tickハッシュを取ります。ローカル実験では、全入力を知っている基準シミュレーションを並走させ、確定した全tickを照合します。自動テストではRTT 0〜500ms、ロス最大20%、重複・順序逆転を含む条件で、両エンジン・両端末の一致を確かめています。

MacBook（Apple M2、Chromium 159）での実測例: RTT 300ms・±60ms・ロス10%、1920×1080の2画面比較で、フレーム間隔は中央値16.7ms・p99 16.8ms、巻き戻し1回の再計算は平均約40µsでした。条件の詳細は [verification.md](docs/verification.md) にあります。

## オンライン対戦

サーバーなしで、WebRTCによりブラウザ同士を直接つなぎます。

1. ホストが「部屋を作る」を押し、表示されたコードを相手に送る。
2. 参加側は「参加する」から貼り付け、返信コードをホストに送る。
3. ホストが返信コードを貼り付けると始まる。

- 接続コードにはIPアドレスが含まれます。対戦相手だけに渡してください。
- 経路探索に既定で公開STUN（`stun.l.google.com`）を使います。空欄にすると同じLAN内だけで接続します。
- NATの種類によってはTURNサーバーが必要です。「接続サーバーの設定」に自分のものを入力できます。入力値は保存しません。
- 自動テストで確認したのは**同じPC上の2ブラウザ間**までです。インターネット越し・TURN経由は未検証です。
- 比較・自動実演・CPU対戦・リプレイは、通信相手なしで遊べます。

## 開発

Node.js 22以上が必要です。WASMはビルド済みのものを同梱しているので、Emscriptenは要りません。

```bash
npm ci
npm run dev
```

| コマンド | 内容 |
|---|---|
| `npm test` | 単体・結合テスト |
| `npm run build` | 型検査と本番ビルド（`dist/`） |
| `npm run e2e` | 本番ビルドを `/rollback-netcode-lab/` で配信してブラウザテスト。先に `npm run build` と `npx playwright install chromium webkit` |
| `npm run make:replays` | 同梱リプレイの再生成 |
| `npm run build:wasm` | GekkoNetの再ビルド（Emscripten 7.0.5） |

### GitHub Pages

`.github/workflows/ci.yml` がテスト・ビルド・デプロイを行います。リポジトリの Settings → Pages で Source を「GitHub Actions」にしてから `main` へpushしてください。アセットは相対パスなので、リポジトリ名が変わっても動きます。

## ライセンス

コードは [MIT](LICENSE)。第三者ソフトウェアとフォントは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。機体・アリーナの絵と効果音・BGMは、すべてこのリポジトリのコードで生成しています。
