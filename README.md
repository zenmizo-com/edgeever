# 起業家コミュニティ（投資先の社長だけが見るページ）

HUB（EdgeEver）とは別のWorkerと別のデータベースで動きます。HUBのノートには触れられません。

- ログイン：Cloudflare Access（メールに届く確認コード）。パスワードは預かりません
- 入れる人：Accessの許可リストと、このページの「参加者」の両方に登録された人だけ
- 投稿：管理者だけ。全員向けか、選んだ人だけ。下書きと宛先は参加者に送られません

## 最初の設定（Cloudflare）

1. Workers & Pages で、このリポジトリの `founder-portal` ブランチを使うWorker `founder-portal` を作る（デプロイコマンド `npx wrangler deploy`）
2. Settings → Variables and Secrets に `ADMIN_EMAILS`（管理者のメール、カンマ区切り）をSecretで登録
3. Access タブ → Protect this Worker behind Access → All traffic。Zero Trust側でOne-time PINを有効にし、ポリシーに参加者のメールを入れる

Accessを有効にするまでは、誰が開いても「準備中です」としか表示されません。

## 確認

`npm test`（wrangler devを人ごとに立ち上げ、見える範囲を確かめます）

投稿や参加者の情報はデータベースにだけ入ります。このリポジトリは公開なので、実名やメールをコードに書かないでください。
