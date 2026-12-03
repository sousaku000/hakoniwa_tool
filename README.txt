ちいさな箱庭 - 初期開発版

内容
- index.html: 画面構造
- styles.css: iPhone縦画面向けデザイン
- app.js: IndexedDB保存、キャラクター登録・編集・削除、お世話、バックアップ
- manifest.webmanifest: PWA設定
- service-worker.js: オフライン用シェルキャッシュ

起動
PWAとして利用するにはHTTPSで配信する必要があります。
ローカル確認は簡易HTTPサーバーで行ってください（file:// 直開きではService Workerは動きません）。
iPhoneではHTTPSのURLをSafariで開き、「ホーム画面に追加」します。

注意
これは開発の土台となる初期版です。仕様書にある全機能はまだ実装されていません。
特に睡眠・お腹/機嫌の経時変化・進化・イベント・交流・画像最適化・ドラッグ配置・個別部屋の完全動作は今後の実装対象です。
