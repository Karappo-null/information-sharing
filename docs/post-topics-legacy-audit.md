# Post / Topic移行後の旧列依存棚卸し

確認日: 2026-11-01。Phase 2移行・アプリ配信・ユーザーによる動作確認・一般書き込み再開は完了済み。

関連上限0..3は後続の追加仕様（実装準備済み・本番未適用）。既存33関連Postの整理待ち。上限追加も旧posts.topic_idを使わずpost_topicsだけで判定する。

## 現在の正データ

- Post ↔ Topicは0..3で、`post_topics`だけが正データ。Topicは親や閲覧境界ではなく分類・文脈情報。
- Post作成は`create_post(p_body, p_topic_ids[])`、関連編集は`set_post_topics(p_post_id, p_topic_ids[])`。本人/member/adminが編集可能で、他人userは不可。Topic本文編集は作成者本人/adminの別権限。
- activeな関連だけ通常UIに表示し、0件なら「関連Topicなし」。全関連Topicがsoft deleteされてもPostと会話・画像・Helpful・ログは残る。
- Topic hiddenは廃止。Post/Comment/Replyのhiddenは維持。

## 検索結果と分類

| 対象 | 確認結果 |
|---|---|
| React/TypeScript・Supabase query | Post型には旧topic_idがなく、取得はpost_topicsの配列。Topic詳細も関連テーブル経由。作成/編集のpayloadに旧列なし |
| 現在の表示/検索/統計/画像/Helpful/会話/計測RPCとRLS | 旧単一TopicのJOIN・可視性継承なし。Post/Comment/Reply自身の状態で判定。関連数による重複計上なし |
| activity | 新規関連の追加先だけ更新。Comment/Reply作成時は親Postの全active関連Topic。解除・再保存・編集・削除・hide/unhide・移行では更新なし |
| prevent_post_relationship_change() | 旧列のOLD/NEW比較だけ残存。関連解決ではなく、誤更新を拒否する凍結用。author_id変更拒否も同じ関数にあるため、将来関数全体を削除してはいけない |
| schema.sql | 移行確認用の旧列定義・説明・旧posts_topic_created_at_idxを保持。旧CASCADE FKなし。新規作成RPCは旧列を指定しない |
| tests/post-topic-and-actions.test.mjs | 旧単一Topicの通常fixtureとURLテストを配列へ整理。作成RPCのpayloadと本人分類編集を検証 |
| tests/post-topics-db.test.mjs | 旧schema/Phase 1再現・切替比較・凍結確認のためだけ旧列を使用。新規Postは旧列NULL、関連編集で旧値が変わらないことを実DB相当のローカルPostgreSQLで検証 |
| 過去migration・history・decision | 移行経緯として保持。再実行・再同期の指示としては使わない |
| supabase/checksのPhase 2検証・復旧SQL | 切替直後専用の記録。旧列を読むが、通常運用の整合性チェックではない。新方式で関連編集した後の一致判定に使用しない |

`post_topics.topic_id`、`topic_views.topic_id`、Topic RPCの`p_topic_id`は現行の有効な列/引数であり、`posts.topic_id`とは異なる。関連追加triggerの`NEW.topic_id`もpost_topicsの行を指す。

## 旧列への新規書き込み防止

- 通常クライアントのPost直接INSERT/UPDATE権限を閉じ、RPCへ集約済み。
- 新規作成RPCのINSERT対象はauthor_id/bodyだけ。関連はpost_topicsに書く。
- 関連編集RPCはpost_topicsの差分更新だけで、Post本文・updated_at・旧列は変更しない。
- 旧値のUPDATEは凍結triggerで拒否。DB管理者の任意SQLまで完全に封じる仕組みではない。
- schema.sqlのCOLUMN COMMENTは新規DB用の説明。今回既存本番DBへ追加DDLは適用していない。

## 将来の旧列撤去（別作業）

1. 新方式の通常運用を確認し、実DBのカタログで旧列に依存するFK/index/policy/function/trigger/viewを再確認する。旧列とpost_topicsの一致は要求しない。
2. 必要なら旧列の移行証跡を保持する方法を決める。旧列からの再backfillは行わない。
3. 凍結関数から旧topic_idの比較だけを除去し、author_id変更拒否とposts_keep_relationship triggerは維持する。
4. 旧posts_topic_created_at_idxを撤去し、旧列を明示的にDROPするmigrationを用意する。安易なDROP COLUMN CASCADEは使用しない。
5. schema.sql、旧列前提の検証SQLの扱い、移行fixture/回帰テスト、現在docsを更新する。過去migration/historyは記録として残す。
6. 停止ガード/制御テーブルやhidden archiveの保存・撤去は旧列削除とは分けて判断する。Topic旧hidden列の撤去も別途依存確認する。
7. lint/build/diff、RPC・権限・activity・画像/会話/検索/統計の回帰を検証し、専用の適用手順で実行する。

今回は旧列・index・凍結処理・退避データを削除せず、アプリの表示/保存挙動も変更しない。
