# 現在の開発状態

最終更新: 2026-11-01

## 関連Topic最大3件（実装済み・本番未適用）

- 0〜3件の選択、現在件数、上限時の追加停止/解除後の再選択を作成/編集UIへ実装。
- 作成/編集RPCで重複を除いた最終関連総数を検証。保持中の削除済み関連も数え、Postロックとテーブルtriggerで全roleの上限を保証する。
- 既存超過確認でPost `dc95882a-fc43-44bf-8183-bc1ec328eeae` に33件を確認。自動解除せず保持。本番は引き続きPhase 2方式で稼働し、3件上限のSQL/新UIは未適用・未配信。
- `supabase/migrations/20261101_limit_post_topics_to_three.sql`は超過が残ると全体中断する。対象関連をユーザーが選んで整理した後、SQL適用→新UI反映の順で進める。旧列には書き込まない。

- ユーザーからPhase 2移行・動作確認完了と、一般書き込み再開の報告を受領。Post ↔ Topicの正データは`post_topics`で、0〜3件のTopicを許容する。
- 新アプリはcommit `17e272a`でVercelデプロイ成功を確認済み。user/member/adminによる操作もユーザーが確認済み。buildはWebpack指定。

## Phase 2完了・旧列の運用確認期間

- Phase 1は実DBで229関連、差分/重複/orphanなし、RLS有効・直接書き込み不可を確認済み。
- Post 0..3 Topic、複数選択・複数ラベル、本人/member/adminによる関連編集を実装。
- Topic状態からPost/Comment/Reply/画像/Helpful/計測/統計を独立。Topic hiddenを廃止し、旧3件を退避してsoft deleteへ変換済み。Post/Comment/Replyのhiddenは維持。
- Topicの広い直接UPDATEを閉じ、本文編集は本人/admin用RPCへ限定。
- 切替時の実DBはPost252件・関連231件、旧関連との不足/余分・重複・orphan=0。hidden退避3件、対象Post11件と関連の保持、権限・trigger・旧依存なしを確認。一般書き込みは再開済み。
- `posts.topic_id`は互換用でも正データでもなく、移行確認用の一時legacy column。旧FK/旧分類RPCは撤去済み。旧値は凍結して保持し、新規アプリ/RPC/RLS/queryで参照・更新しない。
- 本体の最終一時baseline検証はエラーとなったため、全データの移行前後一致を検証済みとは扱わない。退避データと適用後の構造/権限を読み取り専用SQLで確認した。
- [切替手順](./post-topics-phase2-runbook.md)と切替前提の検証SQLは過去の記録。新方式の関連編集後に旧列との一致を求めたり、本体を再実行したりしない。撤去対象は[旧列依存の棚卸し](./post-topics-legacy-audit.md)を参照。

## 現在実装済みの機能

- メールアドレス・パスワードによる登録とログイン
- 表示名の登録と画面表示
- Topicの作成・作成者本人または管理者による編集・管理者による削除
- Postの作成・投稿者本人または管理者による編集・削除
- ホーム・Topic一覧・Topic詳細・Post一覧・検索・統計から開ける共通投稿ボトムシート。関連Topicは任意で、Topic詳細では開いているTopicを初期選択する。選択解除も可能。
- 分類済み／未分類共通のPost詳細`/posts/[id]`と、Post／Commentの恒久リンク
- Postカードからの詳細遷移、Commentアンカー移動、Helpful・画像・Comment・編集等の既存処理の再利用
- Post / Commentの「…」メニュー。本人は自分の関連Topicを編集でき、member/adminは他人の関連も編集できる。Topic本文編集（作成者本人/admin）とは分離する。
- Postへの画像添付・削除・拡大表示（ブラウザでデコード可能な画像を30MBまで受け付け、WebPへ最適化）
- PostとCommentへのHelpfulの記録・取り消し・件数表示（自分の投稿・コメントも対象）
- PostとCommentの編集日時表示、編集前本文の履歴保存
- Post詳細での新規Comment画像添付（最大4枚、既存WebP最適化と非公開Storage・ライトボックスを再利用）。新規Commentのキャンセルボタンを削除し、共通textareaの入力を通常サイズ/通常の太さへ変更。
- 検索イベントと検索結果クリックの記録
- Topic詳細の閲覧履歴と、Postカードが50%以上画面内に入った時の表示履歴の記録・総回数表示
- Post詳細を開いた履歴を独立したpost_detail_viewsへ記録。既存impression（詳細画面での50%表示も含む）を維持し、詳細閲覧も同一ユーザー・同一Postの直近1分はDBで重複抑止する。生ログの一般向け閲覧・直接更新は許可しない。
- PostのHelpful右隣に会話数を共通表示。Post表示回数はuser/member/adminへ表示し、詳細閲覧数と内部集計RPCはmember/admin限定。Comment/Replyは共通textareaでEnter改行・ボタン送信・IME誤送信防止・キャンセル・送信中ロックを統一し、通常カードを白背景と薄いborderへ整理。
- Topic / Post / Commentの論理削除。Post / Comment / Replyのmember/adminによる運営非表示。Topic hiddenはPhase 2でsoft deleteに統一。
- Post / Commentの「…」メニューからの非表示・解除操作。Topic hiddenのUIはPhase 2で廃止。
- admin向けの削除済み・非表示状態バッジと、一般ユーザー向けの運営非表示プレースホルダー表示
- Post編集画面での画像追加、削除予定、保存前プレビューの取り消し
- Post詳細でのCommentとReplyの投稿・編集・論理削除。ReplyはCommentだけを親とする3階層固定で、古い順に表示する。本人/admin編集削除、member/admin非表示・解除、編集履歴とアンカーを実装。
- Home・Post一覧・Topic内Post一覧は会話数（有効なComment＋Reply）と詳細リンクを表示。削除Commentの配下は通常表示しない。hidden Commentはプレースホルダーで、通常Replyは残す。ReplyにはHelpful・個別view・検索を追加しない。
- Post / Comment本文の長い英数字・URLの折り返しと、HTTP(S) URLの安全な自動リンク化（新しいタブ）。共通表示で一覧の行数制限とカード遷移を維持。
- `user`（一般ユーザー）／`member`（研究メンバー・限定運営）／`admin`（管理者）。memberの追加権限はPost分類とPost／Comment非表示・解除で、他人の本文編集・削除は許可しない
- SupabaseのDB、Storage、RLSを作成するSQL
- EEW取り込みAPI（`POST /api/ingest/eew`）と、ログイン後の地震情報一覧`/eew`・詳細`/eew/[id]`。1電文1カード、状態別の配色とラベル、日本時間の発表日時、手動更新。

## 現在作業中の内容

- 多対多方式で通常運用し、旧列を撤去する前の整理・依存監査を行う。追加の書き込み停止や切替SQLの再実行は不要。
- 実DBカタログではReply/Comment画像/詳細閲覧/統計等の既存定義を確認済み。過去の移行SQLを再適用する段階ではない。
- ローカルPostgreSQLで旧schema＋実DBの広いTopic UPDATE＋Phase 1を再現し、切替・権限拒否・activity・関連保持を検証。
- 実操作確認の完了はユーザー報告に基づく。こちらから全実アカウントを操作したとは扱わない。

## 判明している不具合

### 確認済み

- Comment送信後、非同期保存の完了時点でフォーム参照が`null`になり、一覧再取得前に例外となる不具合があった。2026-09-20に修正した。
- Post・Commentのプロフィール結合結果を配列として参照していたため、表示名を取得できず「メンバー」と表示される不具合があった。2026-09-20に修正した。

### 要確認

- 2026-10-17、PCではmember運営操作が成功するが、スマホでメニュー項目を選択しても反応しないとの報告。PC/スマホは同じprofile・メニュー・handler・RPCを使用。共通メニューが移動先不明（relatedTarget=null）のblurでクリック前に閉じる経路をイベント単位テストで再現して修正し、親カードへのクリック伝播も抑止した。DB・権限は変更なし。スマホ実機でTopic変更・未分類化・Post/Commentの非表示と解除の再確認が必要。
- member操作の不具合は2026-10-16に解消報告あり。実DBの操作RPCとTopic変更トリガーがadmin限定の旧定義だったことが原因。member移行SQL適用後、can_moderate()と非表示RPCの更新を提供された定義で確認し、ユーザーから操作成功の報告を受けた。旧定義が残っていた経緯は未確認。アプリには失敗理由を確認するエラー表示とテストを追加済み。
- 画像アップロード・削除、RLS、Supabase Auth設定を現在のSupabaseプロジェクトでどこまで検証済みかは、ソースコードからは判定できない。

## 現在の課題

- Post詳細／Commentアンカーの実画面動作と、memberが非表示内容を確認・解除できることの実DB確認が必要。

- 2026-09-19に`origin/main`の未取り込み2コミットを取り込み、PostとCommentの表示順を新しい順に統一した。取り込み前の変更は`backup-docs-and-profile-query`ブランチにも保存されている。
- 画像のStorageファイル削除は画面操作で行う。ネットワーク失敗時に孤立ファイルが残る可能性への対策は未実装。
- 実DBにあったTopicの広いUPDATE policy/権限はPhase 2で撤去済み。本文編集は本人/admin用RPCへ限定。既存の画像/Helpful/Storage policyは維持する。
- 新規登録のrole既定値は`user`。既存`member`を研究メンバー／限定運営として使用し、ユーザーのrole値は今回の移行では変更しない。

## 次に行う予定の作業

多対多の運用確認後、旧列・旧index・旧列凍結triggerの比較部分・切替専用オブジェクトを撤去するPhase 4を別作業で計画する。今回は旧列を削除せず、DB変更の適用・commit/pushもしない。

### 投稿タグ

投稿は既存タグを0〜5件付けられる。全ログイン利用者が `/tags` でタグ一覧と関連投稿件数を確認でき、タグ詳細や投稿のタグラベルから関連投稿を読める。adminはタグ一覧の管理欄で作成・改名・説明編集・利用停止・再開ができる。停止済みタグは新規付与から外し、既存の関連と利用停止表示を維持する。DBは `20261104_add_post_tags.sql`、`20261104_tag_catalog_and_five_slots.sql` の順で適用する。

## ホームと新着順・人気順

ホームは人気Topic、人気Post、最近のTopic、最近のPostを順に最大10件ずつ表示する。人気は過去30日以内の有効PostのHelpfulを用い、Topic/Tagでは関連Postの合計とする。人気の0件を除外し、削除済みTopicは表示しない。新着順は各コンテンツの作成日時。/posts・/topics・/tags・Topic詳細・Tag詳細で並び順をURLに保持できる。

適用SQLは supabase/migrations/20261118_popular_topics_tags.sql。先の20261118_popular_posts.sqlが未適用でも、この拡張SQLだけで必要な人気順RPCを作成できる。Tagのcreated_atが未導入なら追加し、既存行に移行時刻を設定する。本番適用は別途実施する。

## アプリ内通知

ベルから/notificationsへ移動し、未読/既読通知を確認できる。/notifications/settingsでコメント・返信通知（初期ON）とタグ・トピックの購読（初期なし）を設定する。タグ・トピック詳細でも、OFF時の「通知する」とON時の「通知解除」から切り替え可能。新規Postの分類確定後に通知し、複数購読一致でも1件にまとめる。後日の分類追加では再通知しない。

必要SQLはsupabase/migrations/20261206_in_app_notifications.sql。削除・非表示の対象は通知の本文と遷移先を返さず、履歴は保持する。本番適用は未実施。

### すべて通知する設定

通知設定ページに「トピックをすべて通知」「タグをすべて通知」を追加。両方初期OFFで、将来作成される分類にも適用する。全体ONの間は個別選択を無効にし、個別購読を保持してOFF時に復元する。新着通知は一致したTopicを優先した名前と本文最大2行で表示する。既存通知など分類名を特定できない場合は汎用文面になる。

必要SQLはsupabase/migrations/20261208_notify_all_classifications.sql。前回のアプリ内通知SQL適用後に実行する。本番適用は未実施。

## 重要度と基本通知

Postの重要度をnormal/importantで保存し、member/adminのメニューから変更できる。重要Postは共通バッジとホーム最上部の最大10件の枠で確認する。ホームの重要枠は全期間の有効Postを新しい順で取得する。

通知設定を「基本通知」へ改称し、コメント・返信・重要なお知らせを初期ONにする。通常から重要へ変わった時だけ、重要なお知らせがONの全利用者（操作本人を除く）へ通知する。同値保存、通常へ戻す操作、新着通知の再発行は通知対象外。既存のコメント/返信OFF設定は保持する。

必要SQLはsupabase/migrations/20261208_post_importance.sql。既存のアプリ内通知・全体購読設定のSQLを適用済みの環境で実行する。本番適用は未実施。

## admin全員通知

/admin/notificationsに独立した全員通知の作成・プレビュー・送信・履歴を追加。タイトル・本文を共通保存し、受信者ごとの履歴を既存通知一覧・ベル・既読管理へ統合する。全利用者には送信者adminも含む。通知設定がOFFでも配信し、送信後の登録者には遡及しない。

送信はadmin専用RPCで原子的に確定する。同じ送信IDの再試行は確定済みの結果を返す。通信結果が不明な場合も、画面や再読み込み後から同じ内容で再試行できる。

必要SQLはsupabase/migrations/20261208_admin_broadcast_notifications.sql。既存の重要度・通知設定SQL適用後に実行する。本番適用は未実施。
