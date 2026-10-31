# 現在の開発状態

最終更新: 2026-11-01

- Phase 2切替の前提からDashboardバックアップを外す方針で確定。書き込み停止・最終同期・transaction・旧列保持・直後検証・実操作確認は維持する。
- lint/build/diffチェックとローカルDBを含む78テストが成功。buildはTurbopack内部エラー回避のためWebpack指定。本番DBはユーザー提供の適用後SQL結果で切替状態を検証済み。新アプリ配信と実アカウント操作は未確認。

## Phase 2切替状況（DB検証済み・アプリ配信待ち）

- Phase 1は実DBで229関連、差分/重複/orphanなし、RLS有効・直接書き込み不可を確認済み。
- Post 0..many Topic、複数選択・複数ラベル、本人/member/adminによる関連編集を実装。
- Topic状態からPost/Comment/Reply/画像/Helpful/計測/統計を独立。Topic hiddenは停止し、旧3件を退避してsoft deleteへ変換するSQLを作成。
- Topicの広い直接UPDATEを閉じ、本文編集は本人/admin用RPCへ限定。
- 切替SQL、DB書き込み停止/再開SQL、検証SQL、[本番切替手順](./post-topics-phase2-runbook.md)を準備。旧topic_id列は残し、FKと旧RPCは切替時に撤去。
- 実DBはPost252件・関連231件、旧関連との不足/余分・重複・orphan=0。hidden退避3件、対象Post11件と関連の保持、権限・trigger・旧依存なしを確認。paused=trueを維持。
- 本体の最終一時baseline検証はエラーとなったため、全データの移行前後一致を検証済みとは扱わない。退避データと適用後の構造/権限を読み取り専用SQLで確認した。
- ユーザーからmainへのcommit/pushによるVercel反映を承認済み。以下の旧実装記述より本節とdesign.mdのPhase 2仕様を優先する。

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

- Phase 2のDB切替状態はユーザー提供SQL結果で検証済み。アプリ配信とuser/member/adminの実操作確認を進める。完了までは書き込み停止を維持。
- 実DBカタログではReply/Comment画像/詳細閲覧/統計等の既存定義を確認済み。過去の移行SQLを再適用する段階ではない。
- ローカルPostgreSQLで旧schema＋実DBの広いTopic UPDATE＋Phase 1を再現し、切替・権限拒否・activity・関連保持を検証。
- Supabase REST/Storage実体とPC/スマホの実機検証は切替手順に沿って実施する。実DBで検証済みとは扱わない。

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
- 実DBのTopic UPDATEが全authenticatedへ開放されていることを確認済み。Phase 2で直接UPDATEと広いpolicyを撤去し本人/admin用RPCへ限定する。既存の厳しい画像/Helpful/Storage policyは維持する。
- 新規登録のrole既定値は`user`。既存`member`を研究メンバー／限定運営として使用し、ユーザーのrole値は今回の移行では変更しない。

## 次に行う予定の作業

[本番切替手順](./post-topics-phase2-runbook.md)をレビューし、直前バックアップ・DB書き込み停止・最終同期・SQL・新アプリ配信・権限確認・再開の順でPhase 2を適用する。今回は適用/commit/pushしない。Phase 3検証後、旧列/旧index等の撤去をPhase 4として別途実施する。
