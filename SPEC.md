# Video Remote 仕様書 v0.1.0

作成: 2026-12-27 / 状態: v0.1.0 実装済み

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
- `background.js`（Service Worker）: コード生成/保存、offscreen管理、対象タブ（最後に状態を送ったタブ）の保持、メッセージ中継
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
- 最下部に小さくバージョン表示（v0.1.0）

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

## 制約・未確認

- 対称NAT同士など環境によっては PeerJS の P2P が成立しない場合がある
- Netflix等のDRMサイトでは、サイト側の仕様によりDOM操作が効かない場合がある（回避はしない）
- 実機2台でのPeerJS接続、実サイト（YouTube等）での動作は v0.1.0 時点で未確認
