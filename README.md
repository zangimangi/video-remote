# Video Remote v0.2.0

MacのChromeでモニター再生中の動画を、スマホから遠隔操作するリモコン。
仕様の正本は `~/workspace/video-remote/SPEC.md`。

## 構成

- `extension/` — Chrome拡張 Manifest V3（Mac側ホスト、PeerJS同梱）
- `docs/` — スマホ用リモコンWebアプリ（静的・ビルドなし、PeerJSはCDN、PWA対応）
- `tests/` — ロジック単体テスト（node）

## Mac側: 拡張の読み込み

1. Chromeで `chrome://extensions` を開く
2. 右上のデベロッパーモードをON
3. 「パッケージ化されていない拡張機能を読み込む」で `extension/` フォルダを選択
4. 動画ページ（YouTube等）を開く
5. 拡張アイコンをクリックするとポップアップに**6文字の接続コード**と**QRコード**、接続状態が出る
   - QRコードの内容は `https://zangimangi.github.io/video-remote/?c=<CODE>`。スマホのカメラで読み取るとリモコンが開いて自動接続する（iPhone標準カメラではSafariで開く。ホーム画面に追加したPWA内で自動接続したい場合は、接続画面の「QRで接続」からアプリ内スキャナを使う）

## スマホ側: リモコンの公開と使い方

1. `docs/` をGitHub Pages等で公開する
2. スマホで公開URLを開く
3. Macの拡張ポップアップのコードを入力して「接続」。または「QRで接続」ボタンでアプリ内カメラスキャナを使う
4. 操作:
   - 十字配置: 上=音量＋ / 下=音量− / 左=−10秒 / 右=+10秒 / 中央=再生・一時停止
   - シークバー、音量スライダー、速度（0.5〜2）、消音、全画面、次へ
   - 「候補」タブ: Mac側ページの動画候補をタップして遷移
   - 「URL」タブ: URLを入力してMacで開く
5. ホーム画面に追加して使うのが前提:
   - iPhone: 共有 →「ホーム画面に追加」（接続画面に案内表示あり）
   - Android等: 「ホーム画面に追加」ボタン、またはブラウザメニューから追加
   - ホーム画面から起動（standalone）すると追加ボタンは表示されない

## テスト

```
node --test tests/logic.test.js tests/popup.test.js
```

## v0.2.0 の変更点

- **ボタン無反応の修正**: 対象タブ選択を見直し。動画のないタブは対象にならず、再生中タブを最優先する（`logic.js` の `selectTarget`）。スマホへ中継する状態も対象タブのものだけにした。対象タブが閉じられたらクリアし、Service Worker再起動時は storage から対象を復元する
- **ACK/NAK**: コマンドの実行結果を拡張側からスマホへ返し、届かない／実行できない場合はリモコン画面に小さく表示する（無言で失敗しない）
- **QRコード**: 拡張ポップアップにQR表示、スマホ側は `?c=` リンクでの自動接続とアプリ内QRスキャナ（BarcodeDetector、なければ jsQR をCDNから読み込む）に対応

## 同梱ライブラリ

- PeerJS 1.5.4（`extension/lib/peerjs.min.js`、スマホ側はCDN）
- qrcode-generator 1.4.4（`extension/lib/qrcode.js`）— Copyright (c) 2009 Kazuhiko Arase, MIT License. https://github.com/kazuhikoarase/qrcode-generator
- jsQR 1.4.0（スマホ側スキャナ用にCDNから動的読み込み、Apache-2.0）

## 資産バージョン運用

- リモコン側 `docs/index.html` の CSS/JS 参照には `?v=<表示バージョン>` を付ける。更新時は表示バージョン（画面最下部の小さい表記）と `?v=` を一緒に上げる。

## 制約

- 通信はPeerJS（WebRTC P2P、シグナリングはPeerJS Cloud）。対称NAT同士など環境によっては接続できない場合がある
- 他サイトの候補・「次へ」はベストエフォート（取れなければ候補は空）
- DRMサイトではサイト側仕様によりDOM操作が効かない場合がある（回避はしない。通常のDOM操作のみ）
- 実機2台でのPeerJS接続、実サイトでの動作、QR接続は未確認（v0.2.0時点）
