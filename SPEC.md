# Video Remote 仕様書 v0.3.0

作成: 2026-12-27 / 状態: v0.3.0 実装済み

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
- v0.3.0追加の理由: `no-channel-tab`（「<サービス名>のタブが開かれていません」と表示）、`no-skip-button`（「スキップできる広告ではありません」と表示）

### 状態（拡張 → リモコン）

`{type:'state', state:{...}, candidates:[...]}` を1秒間隔＋変化時に送信。

state:
- `title`（document.title 等）, `url`, `site`（`youtube` / `generic`）
- `playing`, `currentTime`, `duration`, `volume`, `muted`, `playbackRate`
- `hasVideo`（対象 `<video>` が無い場合は false）
- `navActive` / `navTitle`（選択モード中か、選択中の候補タイトル。v0.3.0）
- `adPlaying` / `adSkippable`（広告再生中か、スキップボタンがあるか。v0.3.0）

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
| goBack | - | 対象タブで `history.back()`（v0.3.0） |
| skipAd | - | ページ上の広告スキップボタンをクリック。無ければNAK `no-skip-button`（v0.3.0） |
| navStart / navEnd | - | 選択モード開始／終了（v0.3.0） |
| navMove | dir（up/down/left/right） | 選択モードのハイライト移動（v0.3.0） |
| navSelect | - | 選択中の候補をクリック（v0.3.0） |
| setChannel | service（id or null） | backgroundが保持するチャンネル選択。タブへは転送せずbackgroundがACKを返す（v0.3.0） |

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

## 選択モード（v0.3.0）

- リモコンの「選択モード」ボタンでON/OFF。ON中は十字キーの意味が変わる（上下左右=候補間の選択移動、中央=決定）。OFFで通常操作（上下=音量、左右=∓10秒、中央=再生・一時停止）に戻る。モード状態はリモコン側に表示する（ボタンのアクティブ表示、十字ラベルの切替、LCDに選択中候補のタイトル）
- Mac側は開始時に候補要素（YouTubeは関連／再生リストのレンダラー要素、汎用は動画リンク要素）を列挙し、選択位置にハイライト枠を付ける（太いアウトライン＋表示範囲へスクロール）
- 移動は空間ナビゲーション（`logic.js` の `navMoveIndex`）: 要素の画面上の中心座標で、方向軸の距離＋直交軸の距離×2 が最小の候補へ移る
- 決定は対象要素内のリンクをクリック。モード終了・ページ遷移でハイライトを消す
- 候補が0件ならNAK `no-candidate`（スマホ側に「候補がありません」）

## チャンネル選択（v0.3.0）

- リモコンで動画サービスを「チャンネル」として選択でき、選択後はそのサービス以外に反応しない
- サービス定義（`logic.js` の `SERVICES`）にドメインパターンを併せ持つ: youtube.com / netflix.com / primevideo.com と amazon.co.jp・amazon.com の `/gp/video` 配下 / disneyplus.com / video.unext.jp / abema.tv / tver.jp / hulu.jp。ホスト判定は完全一致またはサブドメイン
- サービスホームボタンと連動: サービスボタンを押すとそのサービスが選択中チャンネルになり、Mac側タブはそのサービスのホームへ移動する。選択中サービスはリモコン側でハイライト表示
- 選択中はMac側の操作対象タブをそのサービスのドメインのタブだけに限定する（`selectTarget` のチャンネルフィルタ）。チャンネルはスマホから `setChannel` コマンドで送り、backgroundが保持して storage（`vr-channel`）にも保存する
- 状態の中継も選択中チャンネルのタブからのものだけ
- 選択中チャンネルのタブが開かれていない場合、操作コマンドにはNAK `no-channel-tab` を返し、スマホ側に「<サービス名>のタブが開かれていません」と表示する
- 解除は選択中サービスの再タップ、または「指定なし」ボタン。初期状態は「指定なし」（従来どおり全タブが対象）
- チャンネル選択はスマホ側 localStorage（`video-remote-v1` の `channel`）に保存し、再接続時にMac側へ再送する

## 広告スキップ（v0.3.0）

- リモコンの「広告スキップ」ボタン（`skipAd` コマンド）。Mac側は YouTube のスキップボタン（`.ytp-skip-ad-button` 系）を優先検出し、無ければ「Skip Ad / 広告をスキップ / スキップ」等の文言を持つ表示中のボタンをベストエフォートで探してクリックする
- ページ上に表示されている正規のスキップボタンのクリックのみ（DRM回避等はしない）
- state の `adSkippable` が true のときだけスマホ側ボタンを表示する。ボタンが無い場合はNAK `no-skip-button`

## 次へ（next）のフォールバック（v0.3.0で強化）

- YouTube: `.ytp-next-button` → 再生リストの次項目（再生リストパネルで `selected` の次のレンダラー）→ 関連動画の先頭候補、の順に試す
- 汎用: 「次へ」系ボタンのクリック → 先頭候補への遷移
- クリック／遷移できたらACK、できなければ理由付きNAK（`no-next`）

## アプリウィンドウ対応（v0.3.0）

- Chromeの「アプリとしてインストール」した動画ページ（アプリウィンドウ、windowType: 'app'）のタブも通常タブと同等に扱う。対象選択・復元・配送の経路で windowType やウィンドウ種別による絞り込みはしない
- アプリウィンドウのページに content script が未注入で状態が来ていない場合は、最後にアクティブだったアプリウィンドウのタブへ scripting 注入リトライ経由で配送を試みる（チャンネル選択中はそのサービスのタブに限る）
- アプリウィンドウにはツールバーが無く拡張ポップアップを開けないため、接続コード／QRの確認は通常のChromeウィンドウ側で行う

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
  - ボタン群2（v0.3.0）: 広告スキップ（スキップ可能なときだけ表示）/ 戻る / 選択モード切替
  - 速度切替: 0.5 / 0.75 / 1 / 1.25 / 1.5 / 2
  - 接続状態表示、切断（切断後は自動再接続を試みる）
- 候補一覧とURL入力はタブ切替パネル（リモコン／候補／URL）に置き、本体の世界観を壊さない
- 「サービス」タブ（v0.3.0）: サービス8件のホームボタン（favicon＋名前）兼チャンネル選択。選択中はハイライト、「指定なし」ボタンと現在のチャンネル表示あり
- 最下部に小さくバージョン表示（v0.3.0）
- コマンド未達／実行不可のときは LCD 下に小さくステータス表示（ACK/NAKフィードバック）

## PWA（ホーム画面に保存して使う前提）

- `manifest.webmanifest`（standalone表示、theme-color #14151a）
- アイコンPNG: apple-touch-icon 180 / icon 192 / 512（リモコンをモチーフにしたオリジナル、文字なし）。`docs/icons/` に配置
  - 注意: スナップショットpushはテキストのみのため、PNGは別途ブラウザ経由アップロードが必要な場合がある
- safe-area対応（env(safe-area-inset-*)）
- 入力欄は16px以上（iOSフォーカス時ズーム防止）
- 「ホーム画面に追加」ボタン: beforeinstallprompt が使える環境では実ダイアログを出す。iOSでは「共有 → ホーム画面に追加」の手順案内を表示。ホーム画面から起動したとき（standalone）は追加ボタン・案内を非表示にする

## 保存

- リモコン側 localStorage: `video-remote-v1`（前回コード、選択中チャンネル）
- 拡張側 chrome.storage.local: `vr-code`, `vr-peer-status`, `vr-remote-connected`, `vr-channel`（選択中チャンネル、v0.3.0）

## 資産バージョン運用

- リモコン側の CSS/JS 参照に `?v=` を付け、更新時はバージョンを上げる（例 `app.js?v=0.1.0`）。表示バージョンと揃える。

## v0.3.0 で実装済み（ユーザー承認済み）

ユーザーが「それでOK」と承認済み（2026-12-27）。当初案に加え、ユーザー指示で3件を追加して同版に実装した。

1. **動画選択専用の十字キー移動**（選択モード切替方式）→「選択モード」節
2. **ページを戻るボタン**（`goBack`）
3. **サービスホームボタン**: YouTube / Netflix / Prime Video / Disney+ / U-NEXT / ABEMA / TVer / Hulu（favicon＋名前、同梱せず各サービスのfaviconを読み込む）
4. **チャンネル選択と反応範囲の制限**（追加指示）→「チャンネル選択」節
5. **広告スキップ＋next フォールバック強化**（追加指示）→各節
6. **アプリウィンドウ対策**（追加情報: 動画は「アプリとしてインストール」したページで再生しており反応が悪い）→「アプリウィンドウ対応」節

## 制約・未確認

- 対称NAT同士など環境によっては PeerJS の P2P が成立しない場合がある
- Netflix等のDRMサイトでは、サイト側の仕様によりDOM操作が効かない場合がある（回避はしない）
- 実機2台でのPeerJS接続、実サイト（YouTube等）での動作、ボタン動作・QR接続は v0.2.0 時点で未確認
- v0.3.0 の選択モードの操作感、チャンネル選択時の実挙動、各サービストップへの遷移、広告スキップ、アプリウィンドウでの実動作は実機未確認
