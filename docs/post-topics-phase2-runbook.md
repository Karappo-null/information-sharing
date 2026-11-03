# Post / Topic多対多: Phase 2切替手順

作成日: 2026-10-31。更新日: 2026-11-01。Phase 2・新アプリ配信・ユーザーによる実操作確認・一般書き込み再開は完了済み。

**以下は切替時の記録です。通常運用中に停止SQL・本体SQL・旧列との一致検証を再実行しないでください。** 現在の仕様と将来の撤去対象は[旧列依存の棚卸し](./post-topics-legacy-audit.md)を参照してください。

## 現在と切替後

- 実DBでPhase 1完了: 229関連、missing/extra/duplicate/orphan=0、RLS有効、authenticatedの直接書き込み不可。
- 切替前はposts.topic_idが正、post_topicsはshadow。同期triggerはないため、その後の旧アプリ操作で差が出るのは正常。
- 切替後はpost_topicsだけが正。旧topic_idは凍結し、FKを撤去する。列と旧indexはPhase 3検証完了まで残す。
- 新アプリはPhase 2 DBが必要。新アプリだけを本番へ先行配信しない。既存DBへschema.sqlを丸ごと実行しない。
- SQL Editorで下記順序のファイルを手動実行する。ファイル名順に自動適用しない。

## 直前の必要最小限確認

1. 利用者へ作業時間を伝え、一般利用を止める。旧ブラウザ・旧デプロイ・外部バッチからの書き込みもDB停止で防ぐ。
2. SQL Editorのsession_userがpostgresまたはsupabase_adminであることを確認。REST/APIは通常authenticator接続。DBガードはcurrent_userではなくsession_userを使い、SECURITY DEFINER経由も止める。
3. hidden Topicが確認済み3件のままか確認する。変わっていれば自動変換せずレビューする。過去の関連Postは計11件、そのうち通常表示へ戻るactive Postは4件だったが、変化し得るため固定件数へ書き換えない。
4. Dashboardバックアップは利用できないため、今回の切替前提から外す。旧topic_idの値を保持し、SQL内で関連の最終同期と双方向照合、orphan/重複、既存内容・関連データ・activityの不変を検証する。COMMIT後にDB全体を元へ戻せる保証はないため、問題時は停止を維持して前進修正する。
5. 新アプリのビルドとuser/member/adminの確認アカウントを準備する。作業中にSQL EditorやDB接続バッチを並行実行しない。

## 実行順

### A. 書き込み停止

`supabase/migrations/20261031_post_topics_phase2_pause.sql`をBEGIN〜COMMITまで一括実行する。

RLSで非公開の制御テーブルとstatement triggerを追加し、Post/Topic/会話/画像メタデータ/Helpful/ログ/履歴へのAPI書き込みを停止する。EEWとStorageオブジェクトは変更しない。フォーム送信を始めないよう利用自体も止める。進行中アップロードを完了または中止させる。

停止SQLのCOMMITは、対象テーブルの既存書き込み完了を待つ。外部の管理者接続はガードを通過するため別途停止する。停止状態は別トランザクションとして保持され、後続migration失敗時も自動解除されない。Dashboardバックアップ確認を追加で求めず、そのまま本体SQLと検証へ進む。

### B. Phase 2本体

`supabase/migrations/20261031_post_topics_phase2.sql`の全文を一括実行する。本体は単一の`DO $phase2_atomic$ ... $phase2_atomic$;`であり、BEGIN/COMMITを別途追加する必要はない。内部の一時テーブルは同じSQL文のトランザクション中だけ存在する。

処理順:

1. 停止状態を確認し、対象テーブルをロック。内容・関連データ・activityの比較用baselineを取得。
2. 旧topic_idを正としてshadowの余分を除去し、不足をコピー。両方向EXCEPTが0でなければ中断。最終同期時にactivity triggerはまだ存在しない。
3. 確認済みhidden-only Topic 3件の全フィールドと関連Postの状態を`phase2_topic_hidden_archive`へ退避。一般ユーザーに閲覧権限を与えない。
4. hidden日時/操作者をdeleted_at/deleted_byへ移し、旧hidden値をNULLへ。Topic本体・関連Post・post_topicsを削除しない。
5. 実DBの広いTopic UPDATE policyを撤去。テーブル権限と明示カラム権限の両方を取り消す。Topic作成はtitle/descriptionのINSERTを許可し、本文更新は本人/admin用RPCだけにする。
6. 旧分類RPC・Topic hidden RPC・旧Post activity triggerを撤去。旧Post→Topic CASCADE FKを撤去。旧列は残す。
7. RPC/RLSを多対多へ切替。Post/Comment/Reply/画像/Helpful/計測の可否をTopic状態に依存させない。既存のPost/会話自身のモデレーション条件は維持。
8. post_topicsは認証済みSELECTのみ。関連追加triggerとComment/Reply INSERT triggerでactive Topicへactivityを更新。Post作成・関連編集はRPCのトランザクションで処理。
9. 既存本文・会話・画像・Helpful・revision・ログ・activityが不変か検証。旧Topic依存の関数が残れば中断。API schema cacheを更新し、単一DO文の成功時にトランザクションを確定する。

再実行は既存archiveを検出して停止する。失敗時はROLLBACKしてエラー原因と停止状態を確認し、途中から継ぎ足して実行しない。

`phase2_preserved_rows does not exist`が出た旧版の実行後は、まず停止状態・archive・新RPC・旧FK・hidden件数を確認する。エラーだけで未適用と断定せず、旧状態が維持されている場合だけ修正版全文を再実行する。

archiveと新RPCが存在し旧FKが撤去済みの場合、本体は再実行しない。`supabase/checks/20261101_post_topics_phase2_recovery_verify.sql`の全文を実行し、単一結果で整合性・権限・trigger・退避データを検証して不足部分だけ前進修正する。失われた一時baselineによる全データの前後比較は再現できないため、その検証が済んだとは扱わない。

### C. データ/権限確認と新アプリ配信

`supabase/checks/20261031_post_topics_phase2_verify.sql`を実行する。複数SELECTの結果をそれぞれ確認する。

- 新規書き込み前は旧関連とのmissing/extra=0。新アプリで複数関連を作った後は旧列と比較しない。
- orphan=0、archive=3、hidden残存=0、旧FK/RPCなし、bridge RLS有効。
- Topic直接UPDATE、Post直接INSERT、bridge直接書き込みは不可。
- 認証済みcreate/edit RPCは可、匿名create/Topic count RPCは不可。
- 退避したPostの内容・状態と関連が変わっていない。Topic UPDATE/ALL policyなし。

停止したまま新アプリを配信し、旧アプリが配信されていないことを確認する。古いタブの直接Post INSERTや旧set_post_topic()は失敗するのが正しい。

### D. 限定動作確認

DB停止中は一般アカウントの書き込みテストも拒否される。必要ならSQL Editorで制御テーブルのverification_usersへ、確認に使うuser/member/adminの実UUIDだけを一時設定する。これは切替用ガードの例外で、恒久的なコンテンツ閲覧ACLではない。

```sql
-- 実UUIDへ置換してから使用。空配列に戻すと確認アカウントも再停止。
-- update public.post_topics_cutover_control
-- set verification_users = array['確認用UUID'::uuid]
-- where singleton;
```

一般利用停止を維持したまま、以下を実際のREST/画面で確認する。SQL Editorのpostgresとして成功しただけではuser権限の検証にならない。

- user: Topic 0/1/複数で作成、Topic詳細初期選択・解除、画像付き作成、本人関連編集。他人userの編集拒否。
- member/admin: 他人の関連編集・解除。memberに他人本文編集/削除やTopic編集権限が増えていない。
- PC/スマホ: 複数選択とラベルの折り返し、Topicリンクで親Postへ誤遷移しない。
- 削除Topicラベル非表示、全関連削除でもPost/会話/画像/Helpful/計測が使える。
- 検索Post/Commentが関連数で増えない。統計Post数はPost自身の件数。
- activityは追加先のみ。Comment/Reply作成は全active関連Topic。解除/再保存/編集/削除/hide/unhideで変わらない。
- 本番での物理DELETEテストはしない。関連だけCASCADEするFKをカタログで確認する。

### E. 一般利用再開

確認後に`supabase/migrations/20261031_post_topics_phase2_resume.sql`を実行する。paused=falseになり確認用UUIDも消える。

問題があればpause SQLで再停止できる。Phase 2本体の再実行はしない。Phase 3完了まで旧列・旧index・hidden archive・停止ガードを保持する。Phase 4撤去は別途レビューする。

## ロールバック

- Phase 2 COMMIT前: ROLLBACK。旧アプリ/旧方式は維持され、停止だけ残る。状態確認後、切替中止ならresume SQLで停止解除。
- COMMIT後、新規書き込み前: 停止と旧topic_idを維持し、退避情報と検証結果を基に問題箇所を前進修正して再検証する。FKだけを戻したり旧アプリだけ再配信しない。
- 複数Topic関連/新規Postが保存された後: 旧単一列では表現できないため機械的に戻さない。停止して新関連を退避し、前進修正または復元時点後のデータ保全を計画する。
- 旧topic_id保持とhidden archiveはDB全体のバックアップではなく、COMMIT後の完全復旧を保証しない。今回の障害対応は停止・前進修正・再検証を基本とする。

## ローカル検証

`node --test tests/*.test.mjs`でUI/既存機能の回帰テスト。DBテストは外部の一時フォルダーへインストールした`@electric-sql/pglite`をPGLITE_MODULEで指定して実行する。アプリ依存関係へ追加しない。

DBテストは旧schemaの固定commitを基に、実DBで確認した広いTopic UPDATE権限とPhase 1状態を再現してからSQLを実行する。これはSupabase本番API/Storage/実機の完全な代替ではない。本番のPhase 2適用・実操作確認・一般書き込み再開はユーザー報告で確認済み。

buildはTurbopackのCSS子プロセス起動エラーを回避するため、Next.jsが正式サポートするWebpackをpackage.jsonで指定する。通常の`npm run build`で本番ビルドを確認する。
