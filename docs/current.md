# 現在の開発状態

最終更新: 2026-10-22

## 現在実装済みの機能

- メールアドレス・パスワードによる登録とログイン
- 表示名の登録と画面表示
- Topicの作成・作成者本人または管理者による編集・管理者による削除
- Postの作成・投稿者本人または管理者による編集・削除
- ホーム・Topic一覧・Topic詳細・Post一覧・検索・統計から開ける共通投稿ボトムシート。関連Topicは任意で、Topic詳細では開いているTopicを初期選択する。選択解除も可能。
- 分類済み／未分類共通のPost詳細`/posts/[id]`と、Post／Commentの恒久リンク
- Postカードからの詳細遷移、Commentアンカー移動、Helpful・画像・Comment・編集等の既存処理の再利用
- Post / Commentの操作を集約する「…」メニュー。memberとadminはTopic分類変更・Post／Comment運営非表示を実行できる
- Postへの画像添付・削除・拡大表示（ブラウザでデコード可能な画像を30MBまで受け付け、WebPへ最適化）
- PostとCommentへのHelpfulの記録・取り消し・件数表示（自分の投稿・コメントも対象）
- PostとCommentの編集日時表示、編集前本文の履歴保存
- Post詳細での新規Comment画像添付（最大4枚、既存WebP最適化と非公開Storage・ライトボックスを再利用）。新規Commentのキャンセルボタンを削除し、共通textareaの入力を通常サイズ/通常の太さへ変更。
- 検索イベントと検索結果クリックの記録
- Topic詳細の閲覧履歴と、Postカードが50%以上画面内に入った時の表示履歴の記録・総回数表示
- Post詳細を開いた履歴を独立したpost_detail_viewsへ記録。既存impression（詳細画面での50%表示も含む）を維持し、詳細閲覧も同一ユーザー・同一Postの直近1分はDBで重複抑止する。生ログの一般向け閲覧・直接更新は許可しない。
- PostのHelpful右隣に会話数を共通表示。Post表示回数はuser/member/adminへ表示し、詳細閲覧数と内部集計RPCはmember/admin限定。Comment/Replyは共通textareaでEnter改行・ボタン送信・IME誤送信防止・キャンセル・送信中ロックを統一し、通常カードを白背景と薄いborderへ整理。
- Topic / Post / Commentの論理削除と、adminによる運営非表示・解除用のDB状態・RLS・RPC
- Topic詳細のadmin専用「運営管理」欄と、Post / Commentの「…」メニューからの非表示・解除操作
- admin向けの削除済み・非表示状態バッジと、一般ユーザー向けの運営非表示プレースホルダー表示
- Post編集画面での画像追加、削除予定、保存前プレビューの取り消し
- Post詳細でのCommentとReplyの投稿・編集・論理削除。ReplyはCommentだけを親とする3階層固定で、古い順に表示する。本人/admin編集削除、member/admin非表示・解除、編集履歴とアンカーを実装。
- Home・Post一覧・Topic内Post一覧は会話数（有効なComment＋Reply）と詳細リンクを表示。削除Commentの配下は通常表示しない。hidden Commentはプレースホルダーで、通常Replyは残す。ReplyにはHelpful・個別view・検索を追加しない。
- Post / Comment本文の長い英数字・URLの折り返しと、HTTP(S) URLの安全な自動リンク化（新しいタブ）。共通表示で一覧の行数制限とカード遷移を維持。
- `user`（一般ユーザー）／`member`（研究メンバー・限定運営）／`admin`（管理者）。memberの追加権限はPost分類とPost／Comment非表示・解除で、他人の本文編集・削除は許可しない
- SupabaseのDB、Storage、RLSを作成するSQL
- EEW取り込みAPI（`POST /api/ingest/eew`）と、ログイン後の地震情報一覧`/eew`・詳細`/eew/[id]`。1電文1カード、状態別の配色とラベル、日本時間の発表日時、手動更新。

## 現在作業中の内容

- Comment画像の実装・適用用SQLを作成。supabase/migrations/20261022_comment_images.sqlは実DB未適用。SQL適用後、user/member/adminの保存・画像表示・非表示/削除時の保護、スマホでの選択/IME入力を実機確認する。本文は必須。Replyへの画像追加と既存Comment画像の編集は対象外。RPC送信後の失敗では安全のためファイルを保持し、孤立ファイルが残る可能性がある。

- 2026-10-20にPost詳細閲覧の独立計測を追加。`supabase/migrations/20261020_add_post_detail_views.sql`は実DB未適用。SQL適用後、user/member/adminで記録・1分重複抑止・生ログの権限拒否を確認する。Home・Post一覧・Topic内Post一覧・検索Post結果には既に会話本文が出ないことをテストで確認し、専用Comment検索結果は維持した。実ブラウザのPC/スマホ・戻る時のスクロール位置は別途確認が必要。
- 続いて表示/入力を整理。会話数から非表示Comment配下のReplyも除外する新仕様に変更した（本文の既存表示は維持）。`supabase/migrations/20261020_post_metrics_and_conversation_ui.sql`も未適用。先の詳細閲覧テーブル移行の後に実行し、3roleの指標表示と集計RPCの拒否・実機での改行/IME入力を確認する必要がある。commit/pushは行わない。
- 2026-10-19にReply実装と移行SQLを作成。実Supabaseには未適用。`supabase/migrations/20261019_add_comment_replies.sql`を全文適用した後、user/member/adminで作成・編集履歴・削除ツリー・非表示・会話数・スマホ表示を確認する必要がある。
- 2026-10-18にEEW表示を実装。ユーザーからUbuntu→parser→取り込みAPI→Supabaseの稼働報告を受領。表示側は実DBへの接続・PC/スマホ実機確認待ち。DB/RLS・取り込みAPIは今回変更していない。
- Post詳細とmemberの限定運営を実装。2026-10-16にユーザーから`supabase/migrations/20261014_member_moderation_and_post_detail.sql`適用後の関数定義と、memberの操作不具合が解消したとの報告を受けた。3roleの権限拒否を含む網羅的な実DB確認は別途必要。

- Topic任意化と操作メニュー共通化を実装。`supabase/migrations/20261014_optional_post_topic.sql`は実Supabaseへ未適用。SQL適用後、未分類投稿・分類変更・権限・画像・コメントを実環境で確認する。

- 論理削除と運営非表示の画面側・DB側の実装を完了し、Supabase SQL Editorへの移行SQL適用とブラウザでの手動確認待ち。
- スマホ／タブレット／PCの操作感を比較するため、共通ナビゲーションUIのv1試作を実装した。最終仕様としては未確定であり、実機確認後に見直す。
- `/stats`の実装中。ログイン済みユーザーに集計値だけを返す`get_public_stats()`を追加し、SidebarとDrawerから統計画面を開けるようにする。Supabase SQL Editorへの移行SQL適用と画面での確認が必要。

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
- Topic更新と、管理者による他ユーザーPostへの画像追加に必要なRLS変更を`supabase/schema.sql`へ反映した。現在使用中のSupabaseプロジェクトへの適用状況は未確認。
- 新規登録のrole既定値は`user`。既存`member`を研究メンバー／限定運営として使用し、ユーザーのrole値は今回の移行では変更しない。

## 次に行う予定の作業

member移行SQLは適用後の解消報告を受領済み。引き続きPost詳細の表示とリンク、user／member／adminの権限の違い（他人の本文編集・削除等の拒否も含む）を確認する。

既存の論理削除・統計のDB変更が適用済みであることを確認した後、`supabase/migrations/20261014_optional_post_topic.sql`をSQL Editorで実行し、Topicなしでの投稿、admin分類変更、権限別操作メニューを確認する。

Supabase SQL Editorで、論理削除・運営非表示の移行SQLを適用し、ブラウザと接続して操作・RLSを動作確認する。

その後、統計用の`get_public_stats()`移行SQLを適用し、`/stats`で集計値が表示されることを確認する。

## 確認が必要な事項

- Supabase DashboardのAuth設定が文書どおりか
- 新規登録を現在も受け付けるか、停止するか
- 現在のSupabaseプロジェクトで画像・コメントを含む一連の動作を確認済みか
- `profiles(...)`関係指定の変更をSupabase上で確認済みか
- Topic更新・管理者向けの`post_images`追加ポリシーを適用済みか
- `profiles.role`のDEFAULT・CHECK変更を適用済みか
- Topic/Post閲覧・表示履歴のテーブル、関数、RLS、インデックスを適用済みか
- 論理削除・運営非表示用の移行SQLを適用済みか
- 統計用`get_public_stats()`関数の移行SQLを適用済みか
