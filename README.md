# Shareboard

友人グループ向けの、認証付き情報共有アプリです。Next.js / Supabase / Vercel で構成しています。

## 実装済みのMVP機能

- メールアドレス・パスワードによる登録とログイン
- 登録時の表示名（1〜30文字、重複可）
- Topicの作成・作成者本人またはadminによる本文編集・adminによるsoft delete
- Postの作成、投稿者本人または管理者による編集・削除
- PostとTopicは`post_topics`による多対多（Post 0〜3件のTopic）。本人は自分のPost、member/adminは他人のPostの関連Topicも追加・解除可能
- Post → Comment → Replyの最大3階層。会話はPost詳細で表示
- 共通AppShell：スマホの上部タブと下部操作バー、PCの丸角Sidebarと右検索パネル。ホームは重要・人気Topic・人気Post・最近Topic・最近Postを表示
- Post/Commentに画像を最大4枚添付（ブラウザでデコード可能な画像、入力上限30MB）
  - ブラウザ内で長辺1920pxまで縮小し、WebP品質0.82へ変換してから保存
  - 元画像はSupabaseへ送信・保存しません

## Supabaseの設定

1. 新しいSupabaseプロジェクトを作成します。
2. SQL Editorで [`supabase/schema.sql`](./supabase/schema.sql) を実行します。
3. Authentication > Providers > Emailで、**Confirm Email** を無効にします。
4. Authentication > General Configurationで、登録受付の間だけ **Allow new users to sign up** を有効にします。友人の登録後は無効にしてください。
5. `.env.example` を `.env.local` にコピーし、Project URLとPublishable keyを設定します。

### 初期管理者の設定

自分のアカウントを登録してから、SQL Editorで以下のSQLを実行します。メールアドレスは自分のものに置き換えてください。

```sql
update public.profiles
set role = 'admin'
where id = (select id from auth.users where email = 'your-email@example.com');
```

管理者はTopicを削除でき、すべてのPost・コメント・画像を編集または削除できます。

## ローカル起動

```bash
npm run dev
```

## Vercelへのデプロイ

GitリポジトリをVercelに接続し、`NEXT_PUBLIC_SUPABASE_URL` と `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` をEnvironment Variablesへ登録してください。Supabase AuthenticationのSite URLもVercelの公開URLへ変更します。


### Post/Topic Phase 2完了

2026-11-01にDB・アプリ切替、user/member/adminの動作確認、一般書き込み再開が完了しました。PostはTopicなしでも存在でき、activeな関連Topicだけをラベル表示します。表示可能な関連が0件なら「関連Topicなし」。Topicをsoft deleteしてもPost本体は残ります。Topic hiddenは廃止し、Post/Comment/Replyのhiddenは維持します。

`posts.topic_id`は正データでも互換用でもなく、移行確認用に一時保持したlegacy columnです。新規処理での参照・更新は禁止し、関連は`post_topics`のみを使用します。旧列削除は別作業です。[旧列依存の棚卸しと撤去準備](docs/post-topics-legacy-audit.md)を参照してください。

関連Topic上限は0〜3件（今回追加、本番未適用）。既存の33関連Postを自動変更せず、整理後に`20261101_limit_post_topics_to_three.sql`を適用してから新UIを配信します。削除済みTopicとの保持中の関連も上限に含めます。

新規DBにはschema.sqlを使用します。既存DBへschema.sqlを丸ごと実行しないでください。[完了済み切替手順](docs/post-topics-phase2-runbook.md)は記録として保持しており、本番へ再実行しません。
