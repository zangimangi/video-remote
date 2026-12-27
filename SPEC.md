# Video Remote 仕様書 v0.4.1

作成: 2026-12-27 / 状態: v0.4.1 実装済み

- リポジトリ: https://github.com/zangimangi/video-remote
- 公開URL（GitHub Pages、docs/ 配信想定）: https://zangimangi.github.io/video-remote/
  - Pages有効化はユーザー側設定。有効化前は404になる

## 目的

MacのChrome（モニター接続）で再生中の動画を、スマホのブラウザから遠隔操作する。

## 対象範囲

- YouTube: 専用アダプタ（次の動画、候補抽出）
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

- content script はコマンド実行結果 `{ok, command, reason}` を返す（reason例: `no-video` / `unknown-command` / `no-candidate` / `no-next`）
- background は結果を `{type:'ack', ok, command, reason}` としてスマホへ中継。対象タブなし（`no-target`）・タブ送信失敗（`send-failed`、content script 未注入のタブへは scripting で注入して1回再試行）の場合もNAKを返す
- スマホ側はコマンド送信後2秒以内にACKが来なければ「Mac側に届きませんでした」を小さく表示。NAK時は「Mac側で実行できませんでした（理由）」を表示。ACK（ok）で通常表示に戻る
- その他の理由: `no-skip-button`（「スキップできる広告ではありません」）、`no-tab`（チャンネル切替先のタブが無い／チャンネルが無い）、`fullscreen-denied`（要素フルスクリーンが許可されなかった。background がウィンドウ全画面へフォールバックするため通常はスマホに届かない）、`fullscreen-failed`（ウィンドウ全画面への切替も失敗した）

### 状態（拡張 → リモコン）

`{type:'state', state:{...}, tabs:[...]}` を1秒間隔＋変化時に送信。タブの開閉・変更時は `{type:'tabs', tabs:[...]}` も送る（「チャンネル」節）。

state:
- `title`（document.title 等）, `url`, `site`（`youtube` / `generic`）
- `playing`, `currentTime`, `duration`, `volume`, `muted`, `playbackRate`
- `hasVideo`（対象 `<video>` が無い場合は false）
- `navActive` / `navTitle`（選択モード中か、選択中の候補タイトル）
- `adPlaying` / `adSkippable`（広告再生中か、スキップボタンがあるか）
- `fullscreen`（v0.4.1: 要素フルスクリーン中 `document.fullscreenElement` あり、または対象ウィンドウが全画面状態。background がウィンドウ状態をマージする）

候補データは v0.4.0 からスマホへ送らない（選択モードと next フォールバックのための content 内部処理としてのみ使う）。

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
| toggleFullscreen | - | 要素フルスクリーンを試し、拒否されたらウィンドウ全画面へフォールバック（「全画面」節） |
| next | - | 下記「次へ」仕様 |
| goBack | - | 対象タブで `history.back()` |
| skipAd | - | ページ上の広告スキップボタンをクリック。無ければNAK `no-skip-button` |
| navStart / navEnd | - | 選択モード開始／終了 |
| navMove | dir（up/down/left/right） | 選択モードのハイライト移動 |
| navSelect | - | 選択中の候補をクリック |
| switchTab | tabId | backgroundが処理: タブを前面化し操作対象に固定（「チャンネル」節） |
| channelNext / channelPrev | - | 前後のチャンネルへ巡回（backgroundが処理） |

v0.4.0 で削除したコマンド: `openUrl`（URLタブ廃止に伴い）、`selectCandidate`（候補タブ廃止に伴い）、`setChannel`（チャンネル方式の置き換えに伴い）。

## 拡張の内部構成

- `content.js`: 各ページで対象video特定・状態送信・コマンド実行・アダプタ
- `background.js`（Service Worker）: コード生成/保存、offscreen管理、対象タブ選択（下記）、チャンネル一覧の構築と切替、メッセージ中継、ACK/NAK中継
- `offscreen.js`: PeerJSホスト。Peer接続を保持し、状態/コマンドを中継（Service WorkerはWebRTCを直接扱えないため）
- `popup`: コード・接続状態・対象タブ表示

### 対象タブ選択（v0.2.0、`logic.js` の `selectTarget`）

全タブの content script が状態を送るため、単純な「最後の送信者」では動画のないタブが対象になってしまう（v0.1.x のボタン無反応の原因）。ルール:

- `hasVideo` が false のタブは対象にならない・既存対象を奪わない
- 再生中（playing）のタブを最優先。複数あれば最後に再生状態を送ったもの
- 再生中がなければ、動画のあるタブのうち最後に状態を送ったもの
- 対象タブが閉じられたら対象をクリアし、storage の `vr-target` も消す
- Service Worker 再起動に備え、対象タブIDは storage の `vr-target` から復元してからコマンドを送る
- スマホへ中継する状態は対象タブからのものだけ（対象未定の間は hasVideo の状態のみ中継可）
- **固定（v0.4.0）**: `switchTab` で選んだタブは操作対象に固定され、他のタブの再生状態では奪われない。固定は storage の `vr-pinned-tab` に保存し、タブが閉じられたら解除する

## 対象videoの特定

ページ内の `<video>` のうち、再生中を優先し、次に面積（表示サイズ）が最大のもの。無ければ面積最大。

## チャンネル＝開いているタブ（v0.4.0）

v0.3.0 の「固定サービスから選ぶチャンネル（setChannel）」は廃止し、**現在開いているタブそのものをチャンネルとする**方式に置き換えた。

- background が `chrome.tabs` を走査し（タブの開閉・タイトル変更・アクティブ変更に追従）、次のタブをチャンネルとしてスマホへ送る:
  - URLが既知の動画サービス（`logic.js` の `SERVICES` のドメイン判定）に一致するタブ
  - または、content script が動画あり（`hasVideo`）と報告したタブ
  - アプリウィンドウ（windowType `app`）のタブも含む
- チャンネル情報: `{tabId, title, serviceId, serviceName, favIconUrl, active, playing}`
  - `serviceName` はサービス判定できればサービス名、できなければホスト名
  - `active` は現在の操作対象タブ、`playing` は再生中か
  - 一覧の構築は `logic.js` の `buildChannelList`（単体テスト対象）
- リモコン本体のチャンネル欄に **CH1, CH2, …** と番号付きで表示し、タップで切替:
  - `switchTab(tabId)` → background が `chrome.windows.update(対象ウィンドウ, {focused:true})` ＋ `chrome.tabs.update(tabId, {active:true})` で前面化し、そのタブを操作対象に固定する
  - 切替先が無ければNAK `no-tab`
- **CH＋／CH－** ボタンで前後のチャンネルへ巡回する（`channelNext` / `channelPrev`、端で折り返し。巡回計算は `logic.js` の `nextChannelIndex`）
- 状態中継も固定タブのものだけになる（固定中は他タブの状態で表示が変わらない）

## 動画候補の抽出（v0.4.0で一本化）

候補リスト表示は廃止したが、候補データは選択モードと next のフォールバックに使う。抽出は content の `collectVideoItems()` に一本化し、候補リストと選択モードが常に対象を共有する。

- YouTube（フォールバック順）:
  1. 再生リストパネル（`ytd-playlist-panel-video-renderer`）
  2. 関連・一覧のレンダラー（`ytd-compact-video-renderer` / `ytd-video-renderer` / `ytd-rich-item-renderer` / `yt-lockup-view-model`）。リンクは `a#thumbnail`、`a.yt-simple-endpoint[href*="/watch"]`、lockup の `a.yt-lockup-view-model__content-image`、`a[href*="/watch?v="]`、`a[href*="/shorts/"]` から、タイトルは `#video-title`、lockup の `.yt-lockup-metadata-view-model__title`、`h3`、リンクの title / aria-label、img alt から取る
  3. ページ内の `a[href*="/watch?v="]` / `a[href*="/shorts/"]` アンカー
  - ショートは `kind:'short'` を付けて区別（除外はしない）
- 汎用: ページ内の `<a>` で `<img>` を含み、同一ドメインで、href に `watch` / `video` / `episode` / `play` 等を含むもの。タイトルは img alt / 近傍テキスト / aria-label 等
- 共通: URLで重複排除、最大20件（候補リスト用）。**可視でなくても（画面外・非表示コンテナ内でも）候補に含める**（選択モードのハイライト時にスクロールして表示する）

### 「候補がありません」不具合（v0.3.0、v0.4.0で修正）

実機で選択モードの移動を押すと「候補がありません」（NAK `no-candidate`）が出て使えなかった。原因は2つ:

1. **現在のYouTubeのDOMにセレクタが合っていなかった**: 関連動画が `yt-lockup-view-model` 構造に変わっており、旧セレクタ（`a#thumbnail` / `#video-title` 前提）では候補・navとも0件になった
2. **nav抽出とstate抽出が別経路で、navだけ可視フィルタがあった**: 再生リストパネルが閉じている（`display:none`）ページでは、候補リストには項目が出るのに、nav側はパネル項目だけを見て rect=0 で全て除外し0件になった

修正: 抽出を `collectVideoItems()` に一本化し、上記フォールバック（lockup対応・アンカーfallback）を追加、可視フィルタを撤廃した。選択モードの開始位置は「サイズのある最初の項目」（非表示項目にハイライトが付いて見えない、という事態の回避）。YouTube実DOMに近いモック（lockup構造／閉じた再生リストパネル＋関連動画）で再現テストを作り、修正前は失敗・修正後は成功することを確認済み。

## 選択モード

- リモコンの「選択モード」ボタンでON/OFF。十字キーの割り当て:
  - 選択モード中: 上下左右=候補間の選択移動、中央=決定
  - 通常モード: 左右=∓10秒、中央=再生・一時停止、**上下=選択モードに入る**（音量の＋/－ボタンは v0.4.0 で廃止。音量はスライダーのみ）。デッドキーにはせず、押すと選択モードへ入ってハイライトが始まる
- Mac側は開始時に候補要素を列挙し、選択位置にハイライト枠を付ける（太いアウトライン＋表示範囲へスクロール）
- 移動は空間ナビゲーション（`logic.js` の `navMoveIndex`）: 要素の画面上の中心座標で、方向軸の距離＋直交軸の距離×2 が最小の候補へ移る
- 決定は対象要素内のリンクをクリック。モード終了・ページ遷移でハイライトを消す
- 候補が0件ならNAK `no-candidate`（スマホ側に「候補がありません」）。スマホ側は navStart/navMove の `no-candidate` で選択モードUIを通常に戻す

## 広告スキップ

- リモコンの「広告スキップ」ボタン（`skipAd` コマンド）。Mac側は YouTube のスキップボタン（`.ytp-skip-ad-button` 系）を優先検出し、無ければ「Skip Ad / 広告をスキップ / スキップ」等の文言を持つ表示中のボタンをベストエフォートで探してクリックする
- ページ上に表示されている正規のスキップボタンのクリックのみ（DRM回避等はしない）
- state の `adSkippable` が true のときだけスマホ側ボタンを表示する。ボタンが無い場合はNAK `no-skip-button`

## 次へ（next）のフォールバック

- YouTube: `.ytp-next-button` → 再生リストの次項目（再生リストパネルで `selected` の次のレンダラー）→ 関連動画の先頭候補、の順に試す
- 汎用: 「次へ」系ボタンのクリック → 先頭候補への遷移
- クリック／遷移できたらACK、できなければ理由付きNAK（`no-next`）

## 全画面（v0.4.1で修正）

リモコンからの `toggleFullscreen` は二段構え:

1. **要素フルスクリーン（content）**: `document.fullscreenElement` があれば `exitFullscreen()`、なければ `document.documentElement.requestFullscreen()`。Fullscreen API はページ側の transient activation（最近のユーザー操作）がないと NotAllowedError で拒否されるため、遠隔コマンドではページを最近触っていないと失敗する。成否は Promise で正しく判定し、拒否時は理由 `fullscreen-denied` を返す（v0.4.0 までは Promise を無視して常に成功を返していたため、無言で効かないことがあった）
2. **ウィンドウ全画面（background、フォールバック）**: `fullscreen-denied` の場合、background が対象タブのウィンドウを `chrome.windows.get` で判定し、`chrome.windows.update(windowId, {state:'fullscreen'|'normal'})` で切り替える。拡張APIなのでジェスチャー不要で確実に効き、アプリウィンドウ（windowType 'app'）でも同じ経路を使う。ウィンドウ切替にも失敗した場合は理由 `fullscreen-failed` のNAKを返す

注意: ウィンドウ全画面はページ全体の全画面であり、動画要素だけのフルスクリーンとは見え方が異なる（ツールバー等が消えた通常ページ表示）。解除も同じ経路: 要素フルスクリーン中は content が解除し、ウィンドウ全画面中は content の要求が再度拒否されてフォールバックが 'normal' に戻す。

## アプリウィンドウ対応

- Chromeの「アプリとしてインストール」した動画ページ（アプリウィンドウ、windowType: 'app'）のタブも通常タブと同等に扱う。対象選択・復元・配送・チャンネル一覧の経路で windowType やウィンドウ種別による絞り込みはしない
- アプリウィンドウのページに content script が未注入で状態が来ていない場合は、最後にアクティブだったアプリウィンドウのタブへ scripting 注入リトライ経由で配送を試みる
- アプリウィンドウにはツールバーが無く拡張ポップアップを開けないため、接続コード／QRの確認は通常のChromeウィンドウ側で行う

## リモコンUI

スマホメイン。**実物のテレビリモコンの質感**で作る（フラットなWebフォームにしない）。
説明文は最小限、絵文字をアイコンに使わない（SVGアイコン＋短いラベル）。

- 画面全体に縦長のリモコン本体（ダークな筐体、グラデーションと影で立体感、ボタンは押し込み感のある立体ボタン。押下時に沈む）
- 接続画面も同じ筐体デザインで統一
- 操作画面は **単一画面**（v0.4.0でタブ切替UIを全廃）:
  - 上部: 電源風アイコン＋接続状態（LED）、再生中タイトル等の小型ディスプレイ（LCD風）
  - チャンネル欄: 開いている動画タブを CH番号＋favicon＋サービス名＋タイトル＋再生中表示で一覧。タップで切替、CH−／CH＋で巡回
  - 中央: 十字配置（上/下=選択モードへ／移動、左=−10秒、右=+10秒、中央=大きな再生・一時停止／決定）
  - 音量スライダー（音量調整はこれのみ）
  - シークバー（現在時間／総時間）
  - ボタン群: 次へ / 消音（ミュート）/ 全画面（フルスクリーン）
  - ボタン群2: 広告スキップ（スキップ可能なときだけ表示）/ 戻る / 選択モード切替
  - 速度切替: 0.5 / 0.75 / 1 / 1.25 / 1.5 / 2
  - 接続状態表示、切断（切断後は自動再接続を試みる）
- 最下部に小さくバージョン表示（v0.4.1）
- コマンド未達／実行不可のときは LCD 下に小さくステータス表示（ACK/NAKフィードバック）

v0.4.0 で廃止したUI: 候補タブ（候補一覧表示）、URLタブ（URL入力）、サービスタブ（固定サービスボタン）、音量＋/－ボタン（十字上下の音量割り当ても含む）。

## PWA（ホーム画面に保存して使う前提）

- `manifest.webmanifest`（standalone表示、theme-color #14151a）
- アイコンPNG: apple-touch-icon 180 / icon 192 / 512（リモコンをモチーフにしたオリジナル、文字なし）。`docs/icons/` に配置
  - 注意: スナップショットpushはテキストのみのため、PNGは別途ブラウザ経由アップロードが必要な場合がある
- safe-area対応（env(safe-area-inset-*)）
- 入力欄は16px以上（iOSフォーカス時ズーム防止）
- 「ホーム画面に追加」ボタン: beforeinstallprompt が使える環境では実ダイアログを出す。iOSでは「共有 → ホーム画面に追加」の手順案内を表示。ホーム画面から起動したとき（standalone）は追加ボタン・案内を非表示にする

## 保存

- リモコン側 localStorage: `video-remote-v1`（前回コード）
- 拡張側 chrome.storage.local: `vr-code`, `vr-peer-status`, `vr-remote-connected`, `vr-target`（対象タブ）, `vr-pinned-tab`（チャンネル切替で固定したタブ、v0.4.0）

## 資産バージョン運用

- リモコン側の CSS/JS 参照に `?v=` を付け、更新時はバージョンを上げる（例 `app.js?v=0.4.1`）。表示バージョンと揃える。

## v0.4.1 の変更点

ユーザー報告（2026-12-27）「全画面が効かないことがある」への修正:

1. **原因**: Fullscreen API の transient activation 要求。遠隔コマンドはページ側ジェスチャーにならないため、Mac側ページを最近操作したかどうかで `requestFullscreen()` の成否が変わった。加えて旧実装はその Promise の拒否を握り潰し、失敗しても成功（ACK）を返していた
2. **修正**: content が要素フルスクリーンの成否を正しく返し（拒否=`fullscreen-denied`）、background が `chrome.windows.update` のウィンドウ全画面へフォールバックする二段構えにした（詳細は「全画面」節）。state に `fullscreen` を追加し、リモコンの全画面ボタンに状態を反映する

## v0.4.0 の変更点

ユーザー指示（2026-12-27）で実装:

1. **チャンネル＝開いているタブの自動取得**: Macで開いている動画サービスのタブ（または動画のあるタブ）を自動取得してリモコンのチャンネル欄に CH番号付きで表示。タップでそのタブへ移動（前面化）して操作対象に固定。CH＋/CH－で巡回。v0.3.0 の固定サービスによるチャンネル選択とサービスホームボタンは廃止（ドメイン判定はサービス名表示に再利用）
2. **タブUIの廃止とリモコンへの統合**: 候補／URL／サービス各タブを全廃し単一画面に。候補データは選択モードの内部処理として存続、URL入力は削除
3. **音量はスライダーのみ**: 音量＋/－ボタン（十字上下の割り当て含む）を削除。十字の上下は「押すと選択モードに入る」に変更（デッドキーにしない）
4. **「候補がありません」不具合の修正**: 候補抽出を一本化し、YouTube の lockup 構造への対応とアンカーfallbackを追加、可視フィルタを撤廃（詳細は「動画候補の抽出」節）

## v0.3.0 で実装済みの内容（履歴）

1. **動画選択専用の十字キー移動**（選択モード切替方式）
2. **ページを戻るボタン**（`goBack`）
3. **サービスホームボタン**: YouTube / Netflix / Prime Video / Disney+ / U-NEXT / ABEMA / TVer / Hulu（v0.4.0で廃止）
4. **チャンネル選択と反応範囲の制限**（v0.4.0で「開いているタブ」方式に置き換え）
5. **広告スキップ＋next フォールバック強化**
6. **アプリウィンドウ対策**

## 制約・未確認

- 対称NAT同士など環境によっては PeerJS の P2P が成立しない場合がある
- Netflix等のDRMサイトでは、サイト側の仕様によりDOM操作が効かない場合がある（回避はしない）
- 実機2台でのPeerJS接続、実サイト（YouTube等）での動作は未確認
- v0.4.0 のチャンネル切替（前面化・固定）と選択モードの実機動作は未確認
- v0.4.1 の全画面トグル（要素→ウィンドウのフォールバック含む）の実機動作は未確認
