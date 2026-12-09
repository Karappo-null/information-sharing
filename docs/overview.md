# Shareboard 概要

最終更新: 2026-12-08

## この文書の読み方

この文書は、プロジェクト全体を短時間で把握するための概要です。詳細な現在設計は [design.md](./design.md)、作業状況は [current.md](./current.md) を参照してください。

## プロジェクトの目的

既存のREADMEと仕様文書では、Shareboardは友人グループ向けの認証付き情報共有アプリと説明されている。

より詳しい背景や、なぜこのアプリが必要になったかは、リポジトリ内の資料からは確認できない。**要確認**。

## 解決したい問題

Postを中心に情報を共有し、0〜3件ののTopic（関連する話題）で整理する。TopicはPostの親や閲覧境界ではない。

Topicの具体的な用途や、既存のどの手段を置き換えるかは未確認。

## 想定利用者

既存仕様文書では「自分と友人グループ」を対象としている。利用人数、利用頻度、公開後の対象範囲は未確認。

## アプリの基本構造

```text
ログインユーザー
  └─ Post（本文・画像）
       ├─ Topics[]（0〜3件のの関連する話題。post_topicsで関連）
       └─ Comment（Postへのコメント）
            └─ Reply（Commentへの返信。ここまでの3階層）
```

ログイン済みユーザーはすべてのTopic、Post、コメント、画像を閲覧できる構成である。詳細な権限は [design.md](./design.md) を参照。

## 現在の主要機能

- メールアドレスとパスワードによる登録・ログイン
- 表示名の登録と表示
- Topicの作成・作成者本人/adminによる本文編集・adminによるsoft delete（Topic hiddenは廃止）
- Postの作成・編集・削除
- Topicを0〜3件の選択する投稿と、本人／member／adminによる関連Topic編集
- 分類に依存しないPost詳細・Commentの恒久リンク
- Post・Commentの低頻度操作をまとめた「…」メニュー
- Postへの画像添付
- Post詳細でのCommentとReplyによる最大3階層の会話。CommentにはHelpful、ReplyにはHelpful・個別閲覧数を付けない。
- Topic、Post、Commentを対象とした横断検索
- 通常投稿とは分離した、保存済み緊急地震速報（EEW）の一覧・詳細表示。ログイン後に地震情報メニューから閲覧し、手動更新する。
- 一般user・研究メンバーmember（限定運営）・adminの区別

## 使用技術

共通UIは白い丸角パネルと青アクセントを基準とする。スマホは上部4タブ＋下部操作バー、PCは左Sidebarと画面幅・用途に応じた右の検索/履歴/人気情報パネルを使う。ホームは重要な投稿・人気Topic・人気Post・最近Topic・最近Postの5枠。データ取得や権限を維持し、他ページ内部の再設計は段階的に行う。詳細は[共通レイアウトの設計](./design.md#共通レイアウトとデザイン基準2026-12-08)を参照。

- Next.js / React: ブラウザで動く画面
- Supabase Auth: アカウント登録・ログイン
- Supabase Postgres: Topicなどのデータ保存
- Supabase Storage: 投稿画像の保存
- Vercel: GitHubのmainへのpushでアプリをデプロイ

2026-11-01にcommit `17e272a`のVercelデプロイ成功を確認済み。

## 開発方針

- ChatGPT: 要件整理、設計相談、仕様決定、意思決定
- Codex: コード調査、実装、テスト、実装状態の確認
- GitHub上のMarkdown: 確定した知識の保存

Codexは、コードや文書から確認できない設計意図を推測しない。仕様が不足する場合は、実装前に不足点と選択肢を示し、決定を待つ。


Phase 2はDB・アプリ切替とuser/member/adminによる動作確認が完了し、一般書き込みを再開済み。Post ↔ Topicは0〜3件のの関連であり、Topicは親ではなく分類・文脈情報。activeなTopicだけを表示し、0件なら「関連Topicなし」。すべての関連Topicが削除済みでもPost本体は残る。

関連Topicは本人/member/adminが編集でき、他人userは不可。Topic本文の編集権限（作成者本人/admin）とは別の権限である。activityは新規関連追加先と、Comment/Reply作成時の全active関連Topicを更新し、解除・再保存・編集・削除・hide/unhideでは更新しない。

`posts.topic_id`は移行確認用legacy columnで、互換用途・正データとして使用しない。新規処理での参照・更新は禁止し、運用確認後の別作業で撤去する。

最大3件の上限は追加実装済み・本番未適用。既存33関連Postを自動変更せず、ユーザーが整理した後に上限SQLと新UIを反映する。
