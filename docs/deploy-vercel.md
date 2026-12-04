# ロボ組み立てナビを Vercel に公開する（grockbot 向け）

## お願いしたいこと
リポジトリ **koheip/koheip-robo-navi** を Vercel（Hobby）に公開してください。スマホのカメラで試すために HTTPS のURLが必要です。

## 手順
1. Vercel の「Add New → Project」で `koheip/koheip-robo-navi` をインポート
2. 設定
   - Framework Preset：**Other**
   - Build Command：空のまま
   - Output Directory：`public`（`vercel.json` に書いてあるので自動で入るはず）
3. 環境変数（Production と Preview の両方）
   | 名前 | 値 |
   |---|---|
   | `GEMINI_API_KEY` | 松延の Gemini API キー（AI Studio） |
   | `APP_PASSCODE` | 合言葉（松延に決めてもらう。**必ず設定**） |
   | `LIVE_MODEL` | 入れなくてよい（既定：gemini-3.8-live） |
   | `CHECK_MODEL` | 入れなくてよい（既定：gemini-3.8-flash） |
4. Deploy

## 公開後の確認
1. 発行されたURLを開き、画面が出ることを確認
2. 「はじめる」を押す → 合言葉を聞かれるので入力 → カメラとマイクを許可
3. AIが日本語で SO-101 の手順1を話し始めればOK
4. 合言葉なしで `/api/token` に POST すると `合言葉がちがいます`（401）が返ることを確認

## 注意
- `GEMINI_API_KEY` を **コードやリポジトリに書かない**（このリポジトリは public）
- `APP_PASSCODE` が空だと誰でもキーを使えてしまう
- 構成：静的ファイルは `public/`、関数は `api/token.js`（一時トークン発行）と `api/check.js`（高画質チェック）。音声・映像はブラウザから Gemini Live に直接つながる

## 返してほしいもの
- 公開URL
- 上の確認1〜4の結果（エラーが出たら、画面下のログと Vercel の Function ログをそのまま）
