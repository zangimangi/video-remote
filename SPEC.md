# Video Remote 仕様書 v0.2.0

作成: 2026-12-27 / 状態: v0.2.0 実装済み

- リポジトリ: https://github.com/zangimangi/video-remote
- 公開URL（GitHub Pages、docs/ 配信想定）: https://zangimangi.github.io/video-remote/
  - Pages有効化はユーザー側設定。有効化前は404になる

## 目的

MacのChrome（モニター接続）で再生中の動画を、スマホのブラウザから遠隔操作する。

## 対象範囲

- YouTube: 専用アダプタ（次の動画、候補一覧）
- 他サイト: 汎用アダプタ（`<video>` 操作＋候補・次へボタンのベストエフォート抽出）

## 構成

| 側 | 実体 | 配信 |
|---|---|---|
| Mac | Chrome拡張 Manifest V3（`extension/`） | ローカル読み込み（デベロッパーモード） |
| スマホ | 静的Webアプリ（`docs/`、ビルドなし） | GitHub Pages 想定 |
| 通信 | PeerJS（WebRTC P2P、シグナリングは PeerJS Cloud 無料枠） | 拡張側に peerjs.min.js を同梱、リモコン側はCDN |

サーバー・認証情報は使わない。通常のDOM操作のみで、DRM回避は行わない。

## 通信仕様

- 拡張側がホスト。Peer ID = `vremote-` + 6文字コード
  - コード文字種: 紛らわしい文字（0/O/1/I）を除いた英数字
- 拡張ポップアップにコードと接続状態（待機中／接続中／リモコン接続済み）を表示
- リモコン側はコード入力で接続。前回コードを localStorage キー `video-remote-v1` に保存し、次回入力欄へ復元する
- メッセージ形式: JSON `{type: ...}`

### QRコード接続（v0.2.0）

- 拡張ポップアップにQRコードを表示。内容は `https://zangimangi.github.io/video-remote/?c=<CODE>`
  - QR生成は同梱の qrcode-generator（Kazuhiko Arase、MIT）を使い、外部CDNに依存しない
- スマホ側は起動時に `?c=` / `?code=` パラメータがあればコード欄へセットして自動接続し、`history.replaceState` でパラメータを消す
- 接続画面の「QRで接続」ボタンでアプリ内スキャナを開く（getUserMedia、BarcodeDetector 優先、なければ jsQR をCDNから動的読み込み）。キャンセル可。カメラ権限拒否時はその旨を表示
- 注意: iPhone標準カメラで読むとSafariで開く（iOSの仕様でホーム画面PWAは開けない）。その場合はSafari版が自動接続する。PWA内で自動接続する本命経路はアプリ内スキャナ

### コマンドのACK/NAK（v0.2.0）

- content script はコマンド実行結果 `{ok, command, reason}` を返す（reason例: `no-video` / `unknown-command` / `no-candidate` / `no-next` / `bad-url`）
- background は結果を `{type:'ack', ok, command, reason}` としてスマホへ中継。対象タブなし（`no-target`）・タブ送信失敗（`send-failed`、content script 未注入のタブへは scripting で注入して1回再試行）の場合もNAKを返す
- スマホ側はコマンド送信後2秒以内にACKが来なければ「Mac側に届きませんでした」を小さく表示。NAK時は「Mac側で実行できませんでした（理由）」を表示。ACK（ok）で通常表示に戻る

### 状態（拡張 → リモコン）

`{type:'state', state:{...}, candidates:[...]}` を1秒間隔＋変化時に送信。

state:
- `title`（document.title 等）, `url`, `site`（`youtube` / `generic`）
- `playing`, `currentTime`, `duration`, `volume`, `muted`, `playbackRate`
- `hasVideo`（対象 `<video>` が無い場合は false）

candidates: `{id, title, thumb, durationText, url, kind}` 最大20件

### コマンド（リモコン → 拡張）

`{type:'command', command:..., ...}`

| command | 引数 | 動作 |
|---|---|---|
| play / pause / toggle | - | 対象videoの再生制御 |
| seekTo | time（秒） | 絶対シーク |
| seekBy | delta（秒、±10想定） | 相対シーク |
| setVolume | volume（0..1） | 音量 |
| toggleMute | - | ミュート切替 |
| setRate | rate | 再生速度 |
| toggleFullscreen | - | document.documentElement に対して切替 |
| openUrl | url | そのタブで遷移（http/https のみ） |
| selectCandidate | id | 候補のURLへ遷移 |
| next | - | 下記「次へ」仕様 |

## 拡張の内部構成

- `content.js`: 各ページで対象video特定・状態送信・コマンド実行・アダプタ
- `background.js`（Service Worker）: コード生成/保存、offscreen管理、対象タブ選択（下記）、メッセージ中継、ACK/NAK中継

### 対象タブ選択（v0.2.0、`logic.js` の `selectTarget`）

全タブの content script が状態を送るため、単純な「最後の送信者」では動画のないタブが対象になってしまう（v0.1.x のボタン無反応の原因）。ルール:

- `hasVideo` が false のタブは対象にならない・既存対象を奪わない
- 再生中（playing）のタブを最優先。複数あれば最後に再生状態を送ったもの
- 再生中がなければ、動画のあるタブのうち最後に状態を送ったもの
- 対象タブが閉じられたら対象をクリアし、storage の `vr-target` も消す
- Service Worker 再起動に備え、対象タブIDは storage の `vr-target` から復元してからコマンドを送る
- スマホへ中継する状態は対象タブからのものだけ（対象未定の間は hasVideo の状態のみ中継可）
- `offscreen.js`: PeerJSホスト。Peer接続を保持し、状態/コマンドを中継（Service WorkerはWebRTCを直接扱えないため）
- `popup`: コード・接続状態・対象タブ表示

## 対象videoの特定

ページ内の `<video>` のうち、再生中を優先し、次に面積（表示サイズ）が最大のもの。無ければ面積最大。

## YouTubeアダプタ

- next: `.ytp-next-button` をクリック。無ければ候補先頭へ遷移
- 候補抽出（最大20件）:
  1. 再生リストパネル（`ytd-playlist-panel-video-renderer`）があればその項目を優先
  2. 無ければ関連動画（`ytd-compact-video-renderer` 等）
  - 取得: タイトル、サムネイル、長さテキスト、URL（videoId）
  - ショートは `kind:'short'` を付けて区別（除外はしない）

## 汎用アダプタ

- 候補（ベストエフォート、最大20件、重複排除）:
  ページ内の `<a>` で `<img>` を含み、同一ドメインで、href に `watch` / `video` / `episode` / `play` 等を含むもの。タイトルは img alt / 近傍テキスト / aria-label 等から取得。取れなければ空配列（エラーにしない）
- next: aria-label / title / テキストに `next` / `次へ` / `次のエピソード` を含む button / a があればクリック

## リモコンUI

スマホメイン。**実物のテレビリモコンの質感**で作る（フラットなWebフォームにしない）。
説明文は最小限、絵文字をアイコンに使わない（SVGアイコン＋短いラベル）。

- 画面全体に縦長のリモコン本体（ダークな筐体、グラデーションと影で立体感、ボタンは押し込み感のある立体ボタン。押下時に沈む）
- 接続画面も同じ筐体デザインで統一
- 操作画面レイアウト:
  - 上部: 電源風アイコン＋接続状態（LED）、再生中タイトル等の小型ディスプレイ（LCD風）
  - 中央: 十字配置（上=音量＋ / 下=音量− / 左=−10秒 / 右=+10秒 / 中央=大きな再生・一時停止）
  - 音量スライダー
  - シークバー（現在時間／総時間）
  - ボタン群: 次へ / 消音（ミュート）/ 全画面（フルスクリーン）
  - 速度切替: 0.5 / 0.75 / 1 / 1.25 / 1.5 / 2
  - 接続状態表示、切断（切断後は自動再接続を試みる）
- 候補一覧とURL入力はタブ切替パネル（リモコン／候補／URL）に置き、本体の世界観を壊さない
- 最下部に小さくバージョン表示（v0.2.0）
- コマンド未達／実行不可のときは LCD 下に小さくステータス表示（ACK/NAKフィードバック）

## PWA（ホーム画面に保存して使う前提）

- `manifest.webmanifest`（standalone表示、theme-color #14151a）
- アイコンPNG: apple-touch-icon 180 / icon 192 / 512（リモコンをモチーフにしたオリジナル、文字なし）。`docs/icons/` に配置
  - 注意: スナップショットpushはテキストのみのため、PNGは別途ブラウザ経由アップロードが必要な場合がある
- safe-area対応（env(safe-area-inset-*)）
- 入力欄は16px以上（iOSフォーカス時ズーム防止）
- 「ホーム画面に追加」ボタン: beforeinstallprompt が使える環境では実ダイアログを出す。iOSでは「共有 → ホーム画面に追加」の手順案内を表示。ホーム画面から起動したとき（standalone）は追加ボタン・案内を非表示にする

## 保存

- リモコン側 localStorage: `video-remote-v1`（前回コードのみ）
- 拡張側 chrome.storage.local: `vr-code`, `vr-peer-status`, `vr-remote-connected`

## 資産バージョン運用

- リモコン側の CSS/JS 参照に `?v=` を付け、更新時はバージョンを上げる（例 `app.js?v=0.1.0`）。表示バージョンと揃える。

## 今後の予定 v0.3.0（ユーザー承認済み・未実装）

ユーザーが「それでOK」と承認済み（2026-12-27）。実装は v0.2.0 完了後に別途着手する。v0.2.0 には入れない。

1. **動画選択専用の十字キー移動**: 上下左右でページ内の動画候補／サムネイル間を移動し、決定で再生する。Mac画面側に選択中のハイライトを表示する
   - 現行の十字配置（上=音量＋ / 下=音量− / 左=−10秒 / 右=+10秒）と競合するため、**「選択モード」切替方式**で設計する想定（リモコン側でモードを切り替え、十字キーの役割が変わる）
2. **ページを戻るボタン**: Mac側タブの `history.back` を実行するボタンを追加
3. **サービスホームボタン**: 各動画サービスのロゴ（ボタン）を押すと、そのサービスのホームに戻る機能
   - サービス初期セット（確定）: **YouTube / Netflix / Prime Video / Disney+ / U-NEXT / ABEMA / TVer / Hulu**

## 制約・未確認

- 対称NAT同士など環境によっては PeerJS の P2P が成立しない場合がある
- Netflix等のDRMサイトでは、サイト側の仕様によりDOM操作が効かない場合がある（回避はしない）
- 実機2台でのPeerJS接続、実サイト（YouTube等）での動作、ボタン動作・QR接続は v0.2.0 時点で未確認
