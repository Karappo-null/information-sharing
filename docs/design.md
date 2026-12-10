# 現在の詳細設計

最終更新: 2026-10-31

## 情報の扱い

この文書では、次のように情報源を区別する。

- **実装済み**: 現在のソースコードまたは `supabase/schema.sql` で確認できる動作
- **文書化済み仕様**: 旧仕様文書・READMEに明記されていた内容
- **要確認**: 実装や文書から確定と判断できない内容

コードとこの文書が食い違う場合は、コードを優先せず、矛盾として報告する。

## システム全体構成

### 実装済み

```text
ブラウザ
  └─ Next.jsのクライアント画面（src/app/page.tsx）
       ├─ Supabase Auth
       ├─ Supabase Database
       └─ Supabase Storage
```

- 画面とSupabaseへの読み書きは、現在はブラウザから直接行う。
- EEW取り込み専用の`POST /api/ingest/eew`がある。取り込みトークンを検証し、サーバー専用のSupabase Secret keyで`eew_messages`へ保存する。通常のPostとは別の経路である。
- `NEXT_PUBLIC_SUPABASE_URL` と `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` が設定されていない場合、接続設定を促す画面を表示する。

### 要確認

- Vercelへの本番デプロイ状況
- 開発環境・本番環境を分ける方針
- EEW以外のバックエンド処理を追加するか

## EEW保存と表示

### EEW（別系統の保存済み電文）

- `eew_messages`はユーザーがSupabase側で作成済みと報告した専用テーブル。現在の`supabase/schema.sql`には未収録であり、今回DB定義・RLS・取り込みAPIは変更していない。
- ユーザー提示の列は`id`, `ingest_id`, `source`, `event_id`, `serial`, `body`, `origin_at`, `announced_at`, `hypocenter`, `latitude`, `longitude`, `magnitude`, `depth_km`, `max_intensity`, `is_warning`, `is_final`, `is_cancelled`, `is_training`, `is_assumption`, `created_at`。`ingest_id`で同一電文の再送を重複防止し、`event_id`と`serial`の組には一意制約を設けない方針。
- ユーザー提示のRLSはauthenticatedのSELECTのみ許可する構成。実DBの権限はこの作業では直接取得していない。画面では既存の認証済みブラウザクライアントでSELECTし、Secret keyを使わない。
- 通常のPost・Comment・Helpful・閲覧履歴・検索・統計とは結合せず、電文を独立した情報として表示する。

### 地震情報画面（EEW）

- `/eew`は保存済みEEWの一覧。PC Sidebarとスマホのメニューから「地震情報」を開き、一覧・詳細で選択状態を表示する。スマホ上部は共通4タブを使用する。
- `/eew/[id]`は電文1件の詳細。カード全体のリンクから移動し、一覧に戻るリンクを設ける。両ルートとも既存のログイン画面・認証ガードを使う。
- 一覧は1電文1カード。`announced_at DESC`、`created_at DESC`で取得する。EventID単位にまとめない。一覧取得はSupabaseのAPI返却上限に従い、今回ページ分割・追加読み込みは実装していない。
- 一覧カードは共通のRadioアイコン、bodyの1行目のタイトル、YYYY/MM/DD HH:mm:ss 発表（日本時間）、タイトルを除く本文冒頭2文、下部の状態タグ、詳細を見るの順に表示する。続きがある場合だけ末尾に「…」を付ける。本文はHTMLとして解釈しない。
- 前面は白背景のメインカード、背面は左へ5pxずらした角丸の状態色レイヤーとし、左辺と左上/左下に色を見せる。border-leftだけの表現にはしない。予報は黄、警報は赤、キャンセルはグレー。is_finalだけで色を変えず、予報/警報の色と最終報タグで表す。訓練/想定は従来どおり無彩色・注意文で明確に区別する。
- キャンセルでは予報/警報/最終報タグを出さず、キャンセル、NULLでない場合の第◯報の順に表示する。訓練/想定フラグが付く場合の注意表示は維持する。詳細画面の全文・各フィールド表示は維持し、最終報の色とキャンセルタグの判定は一覧と共通にする。
- 訓練/想定は一覧から除外しない。無彩色のカードと「訓練」「想定」のラベル・注意文で区別する。本文は元のテキストを安全に描画し、画面側で再生成しない。
- 発表日時は常に年・秒を含む日本時間（Asia/Tokyo）で表示する。一覧・詳細の共通説明文には、非公式の外部サービス由来かつ公的機関とは無関係であること、遅延・欠落・誤りと正確性/完全性/即時性を保証しないこと、参考情報であり公式情報の確認が必要なこと、取得元Wolfx Projectをユーザー指定の文面で表示する。
- 詳細にはbody全文、announced_at、origin_at、event_id、serial、hypocenter、latitude、longitude、magnitude、depth_km、max_intensity、source、5つの状態フラグを表示する。NULL/空値は「不明」、数値0は0として扱う。
- 詳細の電文本体も一覧と同じ2層カード・共通アイコン・タイトル・発表日時・状態タグで表示し、本文だけは省略せず全体を表示する。タイトル行を本文へ重複表示しない。「電文の詳細」の各データはカードの外に置き、区切り線の下にカード枠なしで表示する。
- 初回表示と「手動更新」で取得する。通信中は更新ボタンを無効化し、読み込み中・通信失敗・一覧0件・詳細対象なしを区別する。離脱時は取得を中止し、旧リクエストが別ページの状態を上書きしないようにする。
- Realtime・自動更新・最新報への集約・地域向け警報・強い揺れの予想地域の表示は今回実装しない。

## DBテーブルと関係

### 実装済みテーブル

| テーブル | 主な列 | 用途 |
|---|---|---|
| `profiles` | `id`, `display_name`, `role`, `created_at` | アプリ用の最低限のユーザー情報 |
| `topics` | `id`, `title`, `description`, `author_id`, `created_at`, `last_activity_at` | 自由な話題 |
| `posts` | `id`, `author_id`, `body`, `created_at`, `updated_at` | 投稿。Topicは親ではなく0〜3件のの分類・文脈情報。旧`topic_id`は移行確認用legacy columnで、互換用途も含め新規処理では使用しない |
| `post_topics` | `post_id`, `topic_id`, `created_at`, `created_by` | 複合主キー。Post/TopicへのFKは関連行のみCASCADE。通常クライアントはSELECTのみ |
| `comments` | `id`, `post_id`, `author_id`, `body`, `created_at`, `updated_at` | Postへのコメント |
| `post_images` | `id`, `post_id`, `storage_path`, `created_at` | Storage画像とPostの対応 |
| `post_helpful` | `id`, `post_id`, `user_id`, `created_at` | Postへの「役に立った」 |
| `comment_helpful` | `id`, `comment_id`, `user_id`, `created_at` | Commentへの「役に立った」 |
| `post_revisions` | `id`, `post_id`, `editor_id`, `body`, `created_at` | Post編集前本文の履歴 |
| `comment_revisions` | `id`, `comment_id`, `editor_id`, `body`, `created_at` | Comment編集前本文の履歴 |
| `comment_images` | `id`, `comment_id`, `storage_path`, `created_at` | Comment添付画像の対応。通常削除では保持 |
| `replies` | `id`, `comment_id`, `author_id`, `body`, `created_at`, `updated_at`, `deleted_at`, `deleted_by`, `hidden_at`, `hidden_by`, `hidden_reason` | Commentへの返信。再帰的な親Reply列は持たない |
| `reply_revisions` | `id`, `reply_id`, `editor_id`, `body`, `created_at` | Reply編集前本文の履歴 |
| `search_events` | `id`, `user_id`, `query`, `result_count`, `searched_at` | 検索イベント |
| `search_result_clicks` | `id`, `search_event_id`, `user_id`, `target_type`, `target_id`, `clicked_at` | 検索結果からのクリック |
| `topic_views` | `id`, `topic_id`, `user_id`, `viewed_at` | Topic詳細の閲覧履歴 |
| `post_views` | `id`, `post_id`, `user_id`, `viewed_at` | Postカードの表示履歴 |
| `post_detail_views` | `id`, `post_id`, `user_id`, `viewed_at` | Post詳細を開いた履歴。impressionとは別に保存 |

`get_public_stats()`は、ログイン済みユーザーに8種類の集計値だけを返す`SECURITY DEFINER`関数である。個別のユーザーID、検索語、閲覧対象、日時は返さない。関数名に`public`を含むが、`authenticated`だけに実行権限を与え、未ログイン利用者は実行できない。

`auth.users` はSupabase Authが管理する認証ユーザーのテーブルである。

### 関係

```text
auth.users 1 ─ 1 profiles
profiles   1 ─ * topics
profiles   1 ─ * posts
profiles   1 ─ * comments
posts      1 ─ * post_topics * ─ 1 topics
posts      1 ─ * comments
posts      1 ─ * post_images
topics     1 ─ * topic_views
posts      1 ─ * post_views
posts      1 ─ * post_detail_views
```

- PostとTopicは多対多（Post 0..3 Topic）。関連は`post_topics`が正。関連0件と、削除済みTopicへの関連だけ残る状態はDBで区別し、通常UIでは両方「関連Topicなし」と表示する。
- Topic/Postのsoft deleteは本文・関連・画像・履歴を保持する。Topicを物理削除した場合も削除するのは`post_topics`の関連行だけで、Post本体は残す。Postを物理削除した場合の既存CASCADEは維持する。
- Post編集中に画像だけを削除する場合は、Storageファイルを削除してから画像レコードを削除する。
- Topic activityは関連追加・Comment/Reply作成時にactiveな関連Topicへ更新する。TopicなしPost作成では更新しない。新規Postの関連は作成RPC内で追加する。
- 関連追加は追加先のactive Topicだけactivityを更新する。解除・同じ関連の再保存・本文編集・削除・hide/unhide・migration/backfillでは更新せず、日時を巻き戻さない。

## 認証

### 実装済み

- 認証はSupabase Authのメールアドレス・パスワードを使用する。
- 新規登録時、画面は表示名、メールアドレス、6文字以上のパスワードを送信する。
- 登録・ログイン成功時、`profiles` を読み込み、画面のログイン状態を更新する。
- 未ログイン時はTopicなどを取得せず、ログイン／登録画面を表示する。
- 新規ユーザー登録時、DBトリガーが`profiles`を自動作成する。

### 文書化済み仕様

- 表示名は1〜30文字で、重複を許可する。
- メールアドレスは他ユーザーへ表示しない。
- 表示名はMVPでは変更しない。
- Supabase AuthでConfirm Emailを無効にし、登録受付中だけ新規登録を有効にする運用。

### 要確認

- 現在のSupabase Dashboardで、Confirm Emailと新規登録の設定が実際にどうなっているか
- パスワード再設定、アカウント削除、メールアドレス変更を提供するか

## ユーザーと権限

### 実装済み

- `profiles.role` は `user`、`member`、または`admin`。
- 新規登録者の既定値は `user`。
- `user`は一般ユーザー、`member`は研究メンバー／限定運営、`admin`は管理者。`moderator`などの新しいroleは追加しない。
- `public.can_moderate()`はmember/adminを判定し、他人Postの関連整理とPost/Comment/Reply運営非表示・解除に使用する。Topic本文編集・削除、他人本文編集・削除、role変更へ流用しない。
- memberは本人の本文編集・削除権限を通常userと同様に持つ。他人の本文編集・削除やユーザー管理はできない。Topic作成は従来どおりログイン済み全員が可能。
- memberは運営非表示のPost/Comment/Replyと画像を確認・解除できる。削除済み本文・revisionの確認はadminのみ。Topicの削除状態はPostやその会話の可視性に影響しない。
- `public.is_admin()` が、ログイン中のユーザーが管理者かをDB側で判定する。
- 画面は管理者にのみTopic削除ボタンを表示する。
- Post・Comment・Replyでは、本人または管理者に編集・削除操作を表示する。

### RLS

RLSは、許可のないデータ操作をDB側で拒否する仕組み。

| 対象 | 読み取り | 作成 | 編集 | 削除 |
|---|---|---|---|---|
| Profile | ログイン済み全員 | 登録トリガー | 許可なし | 許可なし |
| Topic | ログイン済み全員 | ログイン済み全員 | 作成者本人または管理者 | 管理者 |
| Post | 自身の状態に従う・Topic状態とは独立 | ログイン済み全員・作成RPC | 本文は本人/admin用RPC | 本人/admin用soft delete RPC |
| post_topics | 認証済み・関連Post/TopicのRLSに従う | Post作成RPC/関連編集RPC | 直接UPDATE不可 | 関連編集RPCのみ。本人/member/admin |
| Comment | ログイン済み全員 | ログイン済み全員 | 投稿者本人または管理者 | 投稿者本人または管理者 |
| Reply | 親の閲覧条件と削除・非表示状態に従う | ログイン済み全員・利用可能なCommentへのRPCのみ | 本人またはadmin・RPCのみ | 本人またはadminによる論理削除RPCのみ |
| 画像レコード | ログイン済み全員 | Post投稿者または管理者 | 許可なし | Post投稿者または管理者 |
| Storage画像 | ログイン済み全員 | 画像アップロード者 | 許可なし | 画像所有者または管理者 |
| Post Helpful | ログイン済み全員 | 本人による1回のみ | 許可なし | 本人のみ |
| Comment Helpful | ログイン済み全員 | 本人による1回のみ | 許可なし | 本人のみ |
| Post / Comment revision | 許可なし | DB編集関数のみ | 許可なし | 許可なし |
| Search event | 本人のみ | 本人のみ | 許可なし | 許可なし |
| Search result click | 許可なし | 本人かつ本人の検索イベントに対してのみ | 許可なし | 許可なし |
| Topic / Post view | 許可なし | DB閲覧記録関数のみ | 許可なし | 許可なし |

- Topic、Post、Commentの作成者IDは、DBトリガーにより更新できない。
- Post作成は`create_post(body, topic_ids[])`、関連編集は`set_post_topics(post_id, topic_ids[])`へ集約する。本人/member/adminが関連編集でき、他人userは不可。Post本体・関連テーブルの直接書き込みは許可しない。旧`topic_id`は凍結。Commentの`post_id`は作成後変更不可。
- 非表示・解除は専用RPCで行う。`hidden_by`は実行者の`auth.uid()`で設定し、直接APIによるhidden系カラムの更新は許可しない。解除時はhidden系3列をNULLへ戻す。

### 要確認

- `supabase/schema.sql`の更新後のTopic更新ポリシーと、管理者向けの`post_images`追加ポリシーを、現在使用中のSupabaseプロジェクトへ適用済みか。

## Topic

### 実装済み

- タイトルは1〜100文字、概要は任意で最大280文字。
- ログイン済みユーザーはTopicを作成できる。
- Topicは作成者本人または管理者が編集できる。
- 管理者のみ削除できる。
- 作成者IDは内部情報として保存するが、画面には表示しない。
- 削除は物理DELETEではなく、`deleted_at`と`deleted_by`を記録する論理削除である。通常ユーザーには表示しない。
- Topicはadminによるsoft deleteのみ。Topic hidden RPCとUIは廃止する。Post/Comment/Replyのhiddenとsoft deleteは別状態として維持する。

### 表示順

- Topicの新着順は`created_at`の降順で取得する。人気順は直近30日以内の有効な関連PostのHelpful合計で並べる。

## 画面とナビゲーション

- `/` はホーム。重要な投稿、人気のトピック、人気の投稿、最近のトピック、最近の投稿の順に、各最大10件表示する。最近の情報は作成日時順、人気順は既存の直近30日・Helpful基準を維持する。
- `/topics` は全Topic一覧。Topic作成はこの画面から行う。
- `/topics/[id]` はTopic詳細とPost一覧。Post、画像、編集・削除、投稿用ボトムシートをここで使用する。Comment/Reply本文・会話入力フォームは表示せず、会話数からPost詳細へ移動する。
- `/posts` は全Topicを横断したPost一覧。
- `/posts/[id]` は会話の中心となるPost詳細。分類済み・未分類のどちらも、Topic、本文、画像、投稿者、作成／編集日時、Helpful、表示回数、Commentとその下のReply、操作メニューを表示する。Topic名からTopic詳細へ移動できる。
- `/search` はTopic、Post、Commentを横断して検索する画面。
- `/stats` はShareBoard全体の累計統計を表示する画面。SidebarとDrawerから開ける。
- Home・Post一覧・検索結果・Topic詳細のPostカードは`/posts/[id]`へ移動する。Helpful、メニュー、画像、Comment、入力フォーム等の操作ではカード遷移を起こさない。
- Postの標準URLは`/posts/[id]`、Commentは`/posts/[postId]#comment-[commentId]`。Topic分類の変更・解除によってURLは変化しない。Commentアンカーは詳細データ取得後に該当要素へスクロールする。

### 共通レイアウトとデザイン基準（2026-12-08）

- `app-shell.tsx`に認証後のレイアウトと共通ナビゲーションを集約する。既存ページのデータ取得・権限・操作は維持し、ページ内部の全面刷新は段階的に行う。
- `globals.css`の`--sb-*`を共通トークンとする。白のsurface、薄いグレーのcanvas、青`#5068ff`のアクセント、カード26px・パネル36pxの角丸、カード余白22px、控えめな影を基準とする。ライトテーマ、フォーカスリング、本文へのスキップリンクを備える。
- 1024px未満は「ホーム／投稿／トピック／タグ」のカプセル型上部タブと、アカウント・通知・検索・メニュー・投稿の下部フローティングバー。選択中タブは青背景・白文字。上部は周囲の背景帯を透明にした固定オーバーレイとし、タブ本体だけ白背景を持つ。初期本文位置とアンカー移動はタブ分の余白を確保する。下部はsafe areaと本文余白を確保し、入力中のキーボード縮小検知時とモーダル表示中は隠す。
- 下部バーの通知・検索・メニューは23pxアイコンと44pxの円形操作領域。通知の未読は小さなドットで示し、読み上げラベルには件数を含める。Sidebar/メニューの件数表示は維持する。アカウントと投稿＋は直径52pxに揃える。
- 1024px以上は白い丸角の左Sidebar。プロフィール、role、主要メニュー、通知、検索、統計、地震情報、投稿、ログアウトを配置する。全員通知の管理リンクはadmin限定。既存routeのない使い方ページは追加しない。
- 1440px以上の情報閲覧画面（ホーム、一覧、Topic/Tag詳細、検索、EEW一覧）には右パネルを表示する。Post/EEW詳細、通知、設定、管理、作成・編集モーダル中は表示しない。
- 右パネルは検索入力、本人の直近検索履歴、人気情報。履歴は既存`search_events`の本人RLSの範囲で直近20イベントから重複を除き6語まで表示する。他人の履歴は取得しない。人気情報は既存RPCの順位と閲覧可能なPostを使い5件まで表示し、未整備・失敗・0件の場合に架空の値を補わない。
- ホームは共通`HomeSection`と既存Topic/Postカードを使用する。重要は薄い暖色、人気は薄い青、最近は中立色。カードは768px未満で1列、以上で2列。空の場合も見出し・空状態を残す（以前の人気枠非表示方針を更新）。全セクションに「もっと見る」を設ける。
- 重要枠の一覧は`/posts?importance=important`。人気順との併用時も絞り込みを保持する。通常の新着順・人気順の意味は変更しない。
- Postカードは「ユーザー名・投稿日・時刻 → 関連Topic・重要ラベル → 本文 → 長文時の続きを見る → 枠付きの『◯個の画像』 → #なしタグ → Helpful・会話数・表示数・詳細閲覧数」の順に統一する。一覧では画像を表示・ダウンロードせず、0枚の場合は件数表示も出さない。本文は一覧で5行まで、Post詳細では全文と全画像を表示する。画像操作とURL・分類リンクはカード遷移と競合させない。表示数は全role、詳細閲覧数はmember/admin限定を維持する。
- アプリ全体の日時表示は`src/lib/date-time.ts`の`formatAppDate`を使い、`M/D H:mm`（当年以外は`YYYY/M/D H:mm`）へ統一する。月・日・時はゼロ埋めせず、分は2桁。Post/Topic/Comment/Reply/検索/通知/全員通知履歴で共通とする。EEWだけは速報の誤認防止のため年と秒を常に含めた`YYYY/MM/DD HH:mm:ss`（月・日・時・分・秒すべて2桁のゼロ埋め）を使う。既存のタイムゾーン指定（コンテンツはブラウザローカル、通知・全員通知・EEWは日本時間）は保持する。NULL・不正日時は「不明」とし、DB/APIの保存形式は変更しない。タグなど日時表示のない箇所へ新しい項目は追加しない。
- アカウント操作は既存プロフィール情報と通知設定への導線を示すパネルとし、新しいマイページrouteは追加しない。メニュー・アカウントはEscape、Tabのフォーカス制御、閉じた後のフォーカス復帰に対応する。

### 統計

- `/stats`では、ユーザー数、現在利用可能なTopic・Post・Comment数、Helpful数、Topic閲覧回数、Post表示回数、検索回数を表示する。
- 統計のTopic数はdeleted_atがNULLのTopic、Post数は自身が未削除・非表示でないPost、Comment数は自身と親Postが通常利用可能なものを数える。Topic状態や関連件数を条件にせず、関連とのJOINによる重複計上をしない。
- Helpful、Topic閲覧、Post表示、検索は、保存済みイベントの全期間累計を表示する。後から対象コンテンツが削除・非表示になっても、過去イベントは累計に含める。
- 統計画面は集計値だけを表示し、個人を特定できる行動履歴や検索語は表示しない。

## 検索

### 実装済み

- `/search` でTopicの`title`・`description`、Postの`body`、Commentの`body`を検索する。`q`クエリを指定した場合は、その値を検索語と検索に使用する。
- PostgreSQLの`ilike`を使った単純な部分一致検索であり、英字の大文字・小文字を区別しない。
- 入力後400ms待ってから検索し、空欄では検索しない。
- Topicは`last_activity_at`、PostとCommentは`created_at`の新しい順で表示する。
- Comment結果では、関連Topicラベル、親Postの本文の一部、Comment本文、投稿者、投稿日時を表示する。
- Topic結果はTopic詳細へ、Post結果はPost詳細へ、Comment結果はPost詳細のCommentアンカーへ移動する。
- 関連Topicが0件のPostとそのCommentも検索する。関連Topicラベルを複数表示し、表示可能な関連がなければ「関連Topicなし」とする。Post/Comment恒久リンクは関連変更に影響されない。
- 検索入力欄は共通`ShellSearchInput`を使用する。`/search`に入力欄を置き、広いPCでは右パネルからも検索できる。スマートフォン下部とPC Sidebarの検索アイコンは`/search`へ移動する。
- 入力停止後400msで自動検索する。Enterまたは検索キーの操作は必須ではない。
- 検索語をクリアする操作を用意し、空欄では検索結果を表示しない。
- 日本語IMEなどの変換中は検索・URL更新を行わず、変換確定後の値を400msの待機後に検索する。
- 入力値はURLだけに依存せず、共通の画面状態として保持する。`/search?q=...`は初期表示、再読み込み、共有用に同期する。
- 検索結果の更新時に入力欄を作り直さず、検索中もフォーカスとキーボードを維持する。
- 投稿操作はPC Sidebarとスマートフォンの下部フローティングバーに集約する。
- 検索、投稿、戻る、進む、閉じるなどの操作アイコンには、単色SVGの`lucide-react`を使用する。アイコンだけで意味が伝わりにくい操作では文字ラベルも表示する。
- 検索結果が確定した時点で、検索語、検索者、Topic・Post・Commentの合計件数、検索日時を`search_events`へ保存する。0件検索も保存する。
- 同一ユーザーによる同じ検索語が再レンダリングやURL同期で連続して実行されても、重複記録しない。
- `/search`内の結果カードを選んだ場合だけ、元の検索イベント、対象種類（topic / post / comment）、対象ID、クリック日時を`search_result_clicks`へ非同期保存する。通常画面のクリックは保存しない。
- 自分自身の検索語だけをPC右パネルの履歴に表示する。他人の検索語・生ログは公開せず、分析は集計値を中心に扱う。

### 制約

- 高度な全文検索、関連度順、検索対象の画像・ユーザー名・メタデータは実装していない。

## Post

### 実装済み

- 本文は1〜5,000文字。
- Post / Comment / Reply本文の表示には共通の`LinkedText`を使用する。長い英数字・URLは`overflow-wrap: anywhere`で必要に応じて折り返し、元の改行を維持する。
- `http://` / `https://`のURL部分だけをリンク化し、`target="_blank"`・`rel="noopener noreferrer"`で開く。本文をHTMLとして解釈しない。Markdown・URLプレビュー等は追加しない。
- ホーム・投稿一覧・検索・Topic詳細・Post詳細とCommentに同じ表示を適用する。一覧の既存の行数制限は維持する。本文中の外部リンクはカード遷移・検索結果クリック計測を発火させず、通常のカードクリックと日時リンクは既存の詳細URLへ移動する。
- ログイン済みユーザーが作成できる。
- 作成者本人または管理者が編集・削除できる。
- Post作成時とPost編集時に画像を添付できる。
- Topicは必須ではない。未分類Postも通常のPostとしてHome・Post一覧・検索・Helpful・表示回数・Comment・画像の対象になる。
- Topicは「何についての情報か」、タグは「情報の種類・性質」を表す独立した分類とする。
- 本人/member/adminは有効なPostの「関連トピックを編集」から0〜3件のTopicを設定できる。他人の通常userには表示しない。削除・非表示Postは通常の関連編集対象外。
- Post本文を編集すると、編集前の本文と編集者を`post_revisions`に追加し、`updated_at`を更新する。本文が変わらない保存では履歴と`updated_at`を更新しない。
- 未編集のPostは`updated_at`が`null`である。
- ログイン後は、主要画面の共通AppShellから同じ投稿用ボトムシートを開ける。スマホ・タブレットでは下部バーの青い＋、PCではSidebarの「投稿する」を使用する。Post一覧の末尾には投稿フォームを常設しない。
- 作成フォームは「関連トピック（任意・最大3件）」とし、0件でも投稿可能。active Topicを候補にする。Topic詳細からは現在Topicを初期選択し、追加・解除可能。他画面では0件から開始する。
- ボトムシートでは本文入力、写真選択、選択画像の確認・取り消し、投稿先Topic選択、キャンセル、投稿を行える。投稿成功時には入力を初期化してボトムシートを閉じ、成功メッセージを表示する。現在の画面に留まり、ホーム・一覧・Topic詳細・検索結果・統計の必要な表示を更新する。
- 削除済みPostは通常画面と検索から除外するが、本文、画像、Helpful、閲覧履歴、編集履歴はDBに保持する。運営非表示Postは通常ユーザーには本文・投稿者・画像を返さず、Topic詳細ではプレースホルダーとして表示する。

### Post / Commentの操作メニュー

- 右上のLucide「…」ボタンで共通メニューを開く。外側クリック、Escape、項目選択で閉じられ、キーボードでも項目を選べる。
- 一般ユーザーが他人のコンテンツを見る場合は「リンクをコピー」。本人には「編集」「リンクをコピー」「削除」を表示する。
- adminには編集・リンクコピー・運営非表示（または解除）・削除を表示する。Postだけに「トピックを変更」を追加する。
- Postの「関連トピックを編集」は本人/member/adminに表示する。Post/Commentのhide/unhideはmember/admin。他人の本文編集・削除はadminのみで、本人権限は維持する。
- 削除済み・非表示済みの編集・分類変更は禁止。adminの非表示解除操作と状態バッジは維持する。一般ユーザー向け非表示プレースホルダーには操作を出さない。
- リンクコピーはすべてのPostで`/posts/[id]`、Commentで`/posts/[postId]#comment-[commentId]`を使用する。既存のTopic内アンカー要素は引き続き保持する。
- 投稿画像の削除は「編集」内で行い、保存時に確定する。

## 閲覧・表示回数

### 実装済み

- Topicは、詳細ページ`/topics/[id]`を開いた時点で閲覧として`topic_views`へ記録する。
- Postは、Postカードの50%以上が画面内に入った時点で表示として`post_views`へ記録する。Topicを開いた時点で、そのTopic内の全Postを一括記録しない。
- この既存impressionは一覧とPost詳細の両方で記録される。既存計測を維持するという確認に従い、詳細側の計測も削除しない。
- Post詳細`/posts/[id]`を開き、閲覧可能なPostの取得が完了した時点で、独立した`post_detail_views`へ記録する。自分のPostも対象。通常userに返す非表示プレースホルダーや、取得失敗・対象なしでは記録しない。memberの非表示内容確認・adminの確認は既存impressionと同じ閲覧範囲で対象とする。
- 詳細閲覧は専用の描画なしコンポーネントから記録し、通常の再レンダリングや編集・Comment投稿後の再取得だけでは新たに呼び出さない。再訪・リロード・StrictMode等の重複はDB側でも抑止する。
- `record_post_detail_view(uuid)`は認証済みだけが実行できる読み取り対象検証付きのSECURITY DEFINER関数（search_path明示）。user_idはauth.uid()、時刻はDBで設定し、同一user/Postのトランザクションadvisory lock取得後、直近1分以内の行があれば追加しない。返すのは記録有無のbooleanだけ。
- 詳細閲覧テーブルはRLSを有効化し、PUBLIC/anon/authenticatedの直接SELECT・INSERT・UPDATE・DELETE権限を与えない。生ログは通常UIへ返さない。post/user/時刻の複合インデックスとpost単位のインデックスを設ける。
- PostのHelpful右隣にリンクではない会話アイコン＋件数を表示する。棒グラフアイコン＋表示回数（impression）はログイン済み全roleに表示し、目のアイコン＋詳細閲覧数（detail view）だけmember/adminに限定する。可視ラベルは付けずaria-labelとtitleで補足し、Home・Post一覧・Topic内Post・検索Post結果・Post詳細で共通化する。
- userは認証済み限定のget_post_view_counts(uuid[])で閲覧可能なPostの表示回数だけを一括取得する。member/adminはget_post_internal_view_counts(uuid[])で表示/詳細閲覧の集計値を一括取得する。詳細閲覧RPCのrole判定と生ログのRLSは維持し、個別の閲覧者・日時は返さない。記録処理と全体統計ページは変更しない。
- 既存のimpressionデータをdetail viewへコピー・再解釈しない。Helpful・統計・ランキング・last_activity_atの処理は変更しない。既存環境には`supabase/migrations/20261020_add_post_detail_views.sql`を手動適用する。
- Topic・Postとも、同一ユーザーが同一対象を1分以内に再閲覧・再表示した場合は、新しい履歴を追加しない。判定と記録はDB関数で行う。
- 自分が作成したTopic・Postの閲覧・表示も記録する。
- TopicカードとPostの表示回数はログイン済み全roleに表示し、Post詳細閲覧数だけmember/adminの補助情報に限定する。個別の閲覧者や日時は通常UIには表示しない。
- 閲覧履歴は直接読み書きできず、記録・集計用のDB関数を通じて扱う。Post・Topic一覧の集計値はID一覧を渡す関数でまとめて取得し、Postごとの追加問い合わせを避ける。

### 制約

- Commentの閲覧・表示履歴は記録しない。
- 通常の削除は論理削除であり、閲覧履歴は保持する。将来DB管理上で完全削除する場合は、外部キーの`ON DELETE CASCADE`により対応する閲覧履歴も削除される。

### 表示順

- 選択中TopicのPostを`created_at`の降順（新しいものが先）で取得する。

## Comment

### 実装済み

- Commentは1つのPostに紐づく。
- 本文は1〜2,000文字。
- Comment自体はPostだけを親に持つ。Commentへの返信は独立したrepliesテーブルに保存し、Post→Comment→Replyの最大3階層とする。
- 作成者本人または管理者が編集・削除できる。
- Comment本文を編集すると、編集前の本文と編集者を`comment_revisions`に追加し、`updated_at`を更新する。本文が変わらない保存では履歴と`updated_at`を更新しない。
- 未編集のCommentは`updated_at`が`null`である。
- Commentの新規入力・編集とReplyの入力・編集は共通ConversationFormを使う。3行のtextareaでEnterは改行、送信/保存ボタンで確定し、Enterショートカットは設けない。composition中のsubmitも抑止する。空欄・送信中の送信を無効化し、連続送信をロックする。失敗時は入力を保持する。新規Commentにはキャンセルボタンを出さず、Comment編集・Replyでは維持する。textareaと継承元のラベルをtext-base/font-normalにして、入力文字を縮小・太字化しない。
- Post詳細の新規Commentに写真選択・プレビュー・選択取り消しを追加する。本文は従来どおり必須（1〜2,000文字）。画像は最大4枚、image/*で選択し既存prepareImageで30MB以下・ブラウザでデコード可能な画像を長辺1920px以内・WebP品質0.82へ変換する。Reply画像とComment編集時の画像変更は今回対象外。
- 非公開post-images bucketの「自分のID/comments/UUID.webp」へ最適化後の画像のみアップロードする。create_comment_with_images RPCが認証・親Post/Topicの有効状態・4枚上限・Storage所有者を検証し、Commentと画像レコードを同一トランザクションで作成する。画像情報失敗時には本文・activity更新もロールバックする。
- comment_imagesの直接書き込みは不可。RLSとStorage SELECTはComment/Post自身の状態だけを判定し、Topic状態には依存しない。非表示プレースホルダーに画像を出さず、soft delete/hideでは画像も保持する。
- Post詳細でComment ID一覧に対して画像メタデータを一括取得し、既存の画像ダウンロード・ライトボックスを使う。一覧/検索へComment画像は追加しない。送信成功後はフォームを初期化し詳細/会話数を再取得する。送信前のアップロード失敗では今回のファイルだけ削除を試みるが、RPC送信後の失敗ではコミット済みの可能性があるためファイルを削除せず保持する。未参照ファイルが残る場合があり、自動完全削除は今回実装しない。
- 既存環境にはsupabase/migrations/20261022_comment_images.sqlを手動適用する。既存の画像bucket・Post画像処理・Comment/Reply本文編集権限・Helpful・閲覧計測は変更しない。
- 通常Comment/Replyは白背景・薄いborder・角丸・paddingで統一する。Replyのインデントは固定1段で小さく保つ。削除/運営非表示の既存グレー表示・状態バッジ・プレースホルダーは維持する。
- 削除済みCommentは通常画面と検索から除外し、配下Replyも一般user/memberには表示しない。運営非表示Commentは通常userには本文・投稿者を返さず、Post詳細でプレースホルダーを表示する。その配下の通常Replyは表示する。検索結果のComment抜粋は既存仕様を維持し、Reply検索は追加しない。

## Replyと会話数

### 階層・表示

```text
Post（会話の起点）
└─ Comment（Postへの反応・補足）
   └─ Reply（Commentへの応答）
```

- `replies.comment_id`の外部キーはcommentsだけを参照する。`parent_reply_id`やReplyを親にするAPI/UIは作らない。Replyの本文は1〜2,000文字で、同じComment内では`created_at ASC, id ASC`の古い順。Commentは従来どおり新しい順。
- Reply本文と投稿フォームはPost詳細だけに表示する。Home・Post一覧・Topic内Post一覧にはComment/Reply本文を追加しない。検索の既存Comment抜粋は維持する。
- Commentの「返信」でtextareaと投稿/キャンセルを表示する。Replyには返信ボタン、Helpful、個別view計測を付けない。Commentには既存のHelpfulを維持する。
- 本文は既存`LinkedText`で安全なURLリンク化と長文の折り返しを行う。インデントは固定1段かつ控えめで、Replyが増えても横方向に深くならない。
- Replyのリンクは`/posts/[postId]#reply-[replyId]`。画像と返信の取得後に対象アンカーへ移動する。Commentアンカーも維持する。

### 権限・保存

- 本人/adminだけが本文編集・論理削除できる。memberは他人の本文編集・削除不可。member/adminは運営非表示・解除ができる。
- ブラウザからrepliesへ直接INSERT/UPDATE/DELETEする権限・RLS policyは与えない。書き込みは認証と対象権限を検証する限定RPCだけ。作者・親Commentはトリガーでも変更禁止。作成者ID、削除者ID、非表示操作のIDと日時はDB側で設定する。
- 本文編集はReply行をロックし、変更前本文のreply_revisions追加とbody/updated_at更新を同一関数内で行う。同文保存・削除・hide/unhideでは編集日時とrevisionを追加しない。
- reply_revisionsの直接INSERT/UPDATE/DELETEは一般ユーザーに許可せず、SELECTはadminのみ。履歴本文を通常UIには表示しない。
- 新規Replyは利用可能な親Comment/Postに作成可能。hidden Comment配下の既存Replyは表示するが、新規返信・本文編集は停止する。親Comment/Postの削除・Post非表示では通常書き込みを停止し、Topic状態は影響しない。
- 削除/非表示は本文を上書きせず保持する。Reply削除では一般user/memberにプレースホルダーを出さない。adminは削除済み表示と元本文を確認できる。非表示Replyは一般userには本文・作者を隠したプレースホルダー、member/adminには元本文と状態・解除操作を表示する。
- 親Commentの論理削除では配下Replyの状態を一括変更せず、取得時にツリーごと除外する。adminだけは元のツリーを確認できる。親Commentの運営非表示では通常Replyを残す。
- 親子の物理削除時のFK CASCADEは管理上の完全削除に備えて残す。通常操作は論理削除なので、Replyとrevisionは保持される。

### 会話数・取得・activity

- 会話数は削除/非表示でないComment数＋Reply数。ただし削除/非表示Commentの配下Replyはすべて0件とする。削除/非表示のPost/Topic配下も数えない。表示自体はhidden Comment配下の通常Replyを維持するが、今回の件数仕様では集計から除く。member/adminにも同じ一般向け基準の会話数を表示する。
- `get_conversation_counts(uuid[])`でPost ID一覧に対してまとめて集計し、Home・Post一覧・Topic詳細・検索のPostカードとPost詳細へ表示する。
- `get_post_replies_for_display(uuid)`で1Post分を一括取得する。RLSでは非表示元本文を一般userへ公開せず、専用RPCがhidden Replyを安全なプレースホルダー用データに変換する。親CommentがhiddenでもReplyを返せるよう、親の閲覧可否判定は本文を返さないDB helperで行う。
- Reply追加後はReply一覧と現在のPost詳細・会話数を再取得し、ページ全体の再読み込みはしない。
- Reply INSERTは親Postに関連するすべてのactive Topicのactivityを更新する。Reply編集・削除・hide/unhideは更新しない。
- Post詳細openの独立計測は2026-10-20に別途追加した（閲覧・表示回数の節を参照）。一覧のPostカードは会話本文なし、Post詳細はComment/Replyの閲覧・投稿を担う。Searchの独立したComment結果の本文抜粋は維持する。
- 既存環境には`supabase/migrations/20261019_add_comment_replies.sql`を手動適用する。リポジトリのschema/SQL作成を実DB適用済みとは扱わない。
- 閲覧指標表示・会話数の新仕様には、Replyと詳細閲覧テーブルの移行後、`supabase/migrations/20261020_post_metrics_and_conversation_ui.sql`を手動適用する。追加するのは集計関数とその権限制御で、生ログのRLSを緩和しない。

## 論理削除と運営非表示

### 実装済み

- Topic/Post/Comment/Replyはdeleted_at/deleted_byを保持する。Post/Comment/Replyはhidden_at/hidden_by/hidden_reasonも利用する。Topicの旧hidden列は廃止済みの旧列としてNULL固定し、旧値は移行時の非公開退避テーブルに保持する。
- 通常の削除操作は、既存の削除権限を維持したまま論理削除用RPCを呼ぶ。本文を空文字へ変更せず、関連する画像、Helpful、編集履歴、閲覧履歴も残す。
- Topic hidden機能は廃止。既存hidden Topic 3件は元情報と関連Post状態を退避し、hidden日時/操作者を使ってsoft deleteへ変換する。Post/Comment/Reply hide/unhideはmember/adminが「…」メニューから行う。
- 通常ユーザーのRLSは有効なTopic/Post/Comment/Replyだけを直接取得できる。Post詳細では専用RPCが、非表示Post/Comment/Replyを本文・投稿者・画像なしのプレースホルダー用データに変換して返す。Topic内のPost一覧では会話本文を表示しない。
- Post詳細・編集開始は認証必須のget_post_for_display()で取得する。Post自身の削除/非表示だけを判定し、関連Topic状態に依存しない。userにはhidden本文・投稿者・画像を返さず、member/adminは運営確認可能。削除済みはadminだけ。
- adminはRLS上、削除済み・非表示済みの元データとrevisionを確認できる。

### 制約

- 復元用のUI、完全削除UI、本格的な管理画面は実装していない。状態列を`null`へ戻すことで将来復元できる。

### 表示順

- Commentは`created_at`の降順（新しいものが先）で取得する。
- PostとCommentの日時は、今年なら`9/30 15:43`、前年以前なら`2025/9/30 15:43`の形式で表示する。編集済みの場合のみ、作成日時の下に最終編集日時を表示する。

## 編集履歴

### 実装済み

- 編集前本文はPost用・Comment用・Reply用の別テーブルへ編集ごとに追加保存する。履歴は上書きしない。
- 履歴本文は通常画面では取得・表示しない。
- 編集処理はDB関数で行い、履歴保存と本文・編集日時更新を同じトランザクションとして実行する。

### 制約

- 画像、Helpful、Topic、その他のメタデータは今回の履歴対象ではない。
- revisionテーブルには直接の読み取り・追加・更新・削除ポリシーを設定せず、通常ユーザーが直接操作できないようにする。

## Helpful

### 実装済み

- PostとCommentには、それぞれ「役に立った」を1ユーザー1回だけ記録できる。
- 再度押すと自分のHelpfulを取り消す。
- 自分を含むすべてのPost・CommentにHelpfulできる。
- 件数と、自分がHelpful済みかを表示する。操作後は一覧を再取得して状態を更新する。
- Helpfulは`post_helpful`と`comment_helpful`に分けて保存し、対象のPostまたはCommentが管理上物理削除されると連動して削除される。通常の論理削除・運営非表示では保持する。Reply用Helpfulは作らない。

### 制約

- Helpful数を使ったPost・Commentの並び替え、ランキング、検索順位への利用は実装していない。PostとCommentは現在どおり`created_at`の新しい順で表示する。

## 画像

### 実装済み

- 画像はPost作成時またはPost編集時に選択できる。
- 入力として、ブラウザが画像としてデコードできる形式を選択できる。対応ブラウザではHEIC / HEIFも対象になる。
- 入力画像の安全上限は1枚30MB、1Postあたり4枚まで。
- ブラウザのCanvas APIで長辺1920px以内に縮小し、WebP品質0.82へ変換する。
- 変換後のWebPだけを`post-images`という非公開Storage bucketへアップロードする。
- 保存先は`ユーザーID/Post ID/ランダムID.webp`。
- 画像は投稿者または管理者が削除できる。
- 投稿後の画像をクリックまたはタップすると、ライトボックスで拡大表示できる。複数画像では前後の画像へ移動でき、PCではEscapeキーでも閉じられる。
- Post編集画面では既存画像を確認でき、削除操作は「削除予定」として保持する。保存時にStorageのファイルを削除してから`post_images`レコードを削除し、キャンセル時にはDB・Storageを変更しない。
- Post編集画面で追加する画像も、保存前にプレビュー・取り消しできる。残す既存画像と追加画像の合計は4枚まで。
- 投稿前は「画像を追加」ボタンで選択し、選択済みの画像を最大幅160px・最大高さ120pxのプレビューで確認できる。プレビューは元のアスペクト比を維持し、投稿前に取り消せる。
- 投稿後の画像は、元のアスペクト比を維持し、横幅に収まる分は横に並べ、収まらない画像は次の行へ折り返して表示する。PCでは最大幅360px・最大高さ280px、スマートフォンでは画面幅までに収める。

### 制約

- 画像の変換はブラウザで行うため、大きな画像では利用者の端末に負荷がかかることがある。ブラウザがデコードできない形式は投稿できない。
- Storageは非公開であり、画面は認証済みのダウンロード処理を通じて画像を表示する。
- 画像レコードの表示順はクエリで明示していないため、固定順ではない。
- 管理者が他ユーザーのPostに画像を追加するには、Supabase側で`post_images`への管理者追加ポリシーが必要である。適用状況は要確認。

## データ取得方法

### 実装済み

1. ログイン後に`profiles`を読み込む。
2. Topic一覧を取得し、先頭のTopicを選択する。
3. 選択したTopicのPostと画像レコードを取得する。
4. 取得したPost ID一覧でCommentを別途取得し、画面側で各Postにまとめる。
5. 取得したPost ID・Comment IDごとにHelpfulをまとめて取得し、件数と自分の操作済み状態を画面側でまとめる。
6. 表示中のTopic・Post ID一覧に対する閲覧・表示回数を、集計用DB関数でまとめて取得する。
7. 各画像をSupabase Storageからダウンロードし、ブラウザ内URLで表示する。

## 現在確定している仕様

旧仕様文書に明記され、現在の実装とも一致するものは次のとおり。

- 未ログインでは内容を閲覧できない。
- ログイン済みユーザーはすべてのTopic、Post、Comment、画像を閲覧できる。
- Topicの編集は作成者本人または管理者、削除は管理者のみ。
- PostとCommentの編集・削除は本人または管理者。

## 未実装機能の扱い

### 未実装・採用未決定

次の機能は現在実装されていない。今後採用するかは未決定である。

- Web Push・メール通知
- 一般ファイル添付
- Replyへのさらに下の返信（現仕様では作成しない）
- Topicごとの公開範囲
- グループ機能
- そのほか、現在の仕様に明記されていない機能

## 未決定事項・要確認事項

- 画像レコードの表示順を仕様として固定するか
- 実Supabaseのrole制約と今回の限定運営用移行SQLの適用状況。リポジトリではtext型のCHECKがuser/member/adminを許可し、移行SQLはその前提を実行時に検証する。
- Topic分類変更の履歴を保存するか（今回は本文revisionのみを維持）
- Vercelへの公開時のURL、環境変数、本番運用
- 新規登録を停止する具体的な時期と、招待制などへ変更するか
- パスワード再設定、アカウント削除、プロフィール編集
- 将来追加する機能の優先順位


## Post/Topic多対多の正式状態（2026-11-01）

Phase 2のDB・アプリ切替、user/member/adminの動作確認が完了し、一般書き込みを再開済み。切替直後はPost252件・関連231件、旧列との不足/余分・重複・orphanなしを確認した。この件数は切替時の記録であり、新方式で関連を変更した後に旧列との一致を要求しない。[完了済み切替手順](./post-topics-phase2-runbook.md)は経緯として保持し、再実行しない。

`post_topics`だけがPost ↔ Topic関係の正データ。`posts.topic_id`は互換用でも正データでもなく、移行確認用に一時保持するlegacy column。新規アプリ/RPC/RLS/query/activity triggerは参照・更新禁止。既存の凍結triggerによるOLD/NEW比較は誤更新を拒否するためだけに残し、旧indexも撤去まで保持する。列削除は新方式の運用確認後の別作業とし、[旧列依存の棚卸し](./post-topics-legacy-audit.md)に従う。

Topic本文の直接UPDATEはテーブル・カラムGRANTと広いpolicyの両方を撤去し、本人/admin用RPCに限定する。Topic新規作成は従来どおりログイン済み全員。関連編集はPost行ロック、Topic検証、差分DELETE/INSERTを同一トランザクションで行う。削除済みTopicとの既存関連は通常の再保存で消さない。

通常の閲覧範囲はログイン済み利用者に共通公開。個別ユーザー/クラス/グループACLは導入しない。

## 関連Topic上限（0〜3件）

- PostはTopicなしでも投稿・表示可能。関連Topicは保存後の総数が最大3件。重複UUIDは1件として扱い、NULL要素/存在しないTopic/削除Topicの新規指定は拒否する。
- 削除済みTopicとの既存関連は保持するため、選択したactive Topicのユニーク件数＋保持中の削除済み関連件数で判定する。user/member/adminの経路すべてに同じ制限を適用する。
- 作成RPCは関連編集RPCの共通検証を通す。編集RPCはPostをFOR UPDATEでロックし、既存/選択Topicを順序付きでロックしてから最終件数を確認する。削除・追加の前に上限を判定し、失敗時は本文/関連/activityを確定しない。
- post_topicsのINSERT/キー変更triggerでも親Postロックと件数検証を行う。通常クライアントの直接書き込み不可は維持し、trustedな直接INSERTでも4件目を拒否する。
- 作成/編集は同じ選択UIで「現在 2 / 3」等を表示。3件時は未選択チェックボックスを無効化し、解除すると再選択可能。Topic詳細の初期選択も1件として数える。
- 編集用get_post_topic_edit_state()は本人/member/adminだけにactive Topic IDと保持中の件数を返す。通常userへ削除TopicのID/本文は返さない。保持件数もUIの上限へ算入する。
- 上限導入SQLは既存4件以上を検出すると対象Post ID/件数を出して全体中断し、自動解除しない。実DB確認結果ではdc95882a-fc43-44bf-8183-bc1ec328eeaeが33件。現在は実装準備済み・上限SQLは本番未適用。対象の整理後に適用する。

### 投稿タグ

- 投稿ごとに0〜5件。作成時は既存の有効タグから選択し、作成後は投稿者本人とmember/adminが編集できる。削除・運営非表示済みの投稿は編集対象から外す。
- タグの作成・改名・説明（任意、最大280文字）の編集・利用停止・再開はタグ一覧の管理欄でadminのみが行う。停止済みタグは新規付与から外す。既存の関連は保持し、一覧・詳細・投稿ラベル・検索の絞り込みに利用停止と明示して表示する。編集時には停止済みの関連を保持または解除でき、保持中は上限に含める。
- タグ付き投稿の作成は `create_post_with_tags` が既存の `create_post` と `set_post_tags` を同一トランザクションで呼ぶ。タグ変更は投稿行をロックし、関連の重複と上限は `post_tags` の主キーおよび1〜5の枠の一意制約で保証する。
- 投稿の論理削除では関連を保持し、物理削除では関連行だけを連動削除する。タグによる絞り込みは投稿のみが対象。検索語がある場合は、本文の部分一致または検索語に含まれるタグ名で投稿を検索する。絞り込みは検索結果の件数の下に表示し、指定したタグを追加条件にする。投稿単位で表示・集計する。

- `/tags` は新着順・人気順の一覧を提供し、関連投稿件数は呼出者の閲覧権限で集計する。`/tags/[id]` は説明と関連投稿を表示し、既存の投稿一覧カードを再利用する。投稿上のタグラベルもタグ詳細に遷移する。

## ホームと一覧の並び順

- ホームは「重要な投稿」「人気のトピック」「人気の投稿」「最近のトピック」「最近の投稿」の順。各最大10件で、0件なら空状態を表示する。「もっと見る」は重要フィルターまたは分類・投稿一覧の対応する並び順へ移動する。
- 人気Postは過去30日以内に作成され、Helpfulが1件以上あり、削除・運営非表示のないもの。Helpful件数の降順、作成日時の降順、IDの順に表示する。Topicなし、全関連Topic削除済みでもPost本体は対象。将来日時のPostは対象外。
- Topic・Tagの人気は、上記の有効な関連PostのHelpful件数の合計。0件を除外し、同点ならTopic/Tag自身の作成日時が新しい順、IDの順とする。削除済みTopicは人気一覧から除外する。利用停止Tagは既存の閲覧方針に従って表示・関連保持し、新規付与は不可。
- HelpfulをPostごとに集計した後でTopicまたはTagの関連に結合する。同じPostが複数Topic・Tagに属する場合、各分類へそのPostのHelpfulを1回だけ加算し、TopicとTagを横断したJOINは行わない。
- 新着順はPost・Topic・Tagそれぞれの作成日時の降順。Topicのlast_activity_atは維持するが、新着順の基準には使わない。Tagにはcreated_atを追加し、既存Tagへは移行時刻を設定するため、移行前の作成順は復元できない。
- /posts、/topics、/tags、およびTopic/Tag詳細で新着順・人気順を切り替え、?sort=popularをURLに保持する。新着順が既定。順位の説明文は画面に表示しない。空の人気一覧・詳細では対象なしと表示する。
- 集計RPCはログイン済み利用者の権限で動作する読み取り専用処理。既存の検索語・タグ絞り込みは検索画面で維持する。ランキング用テーブルやバッチは使用しない。

## アプリ内通知

- 対象はフォロー中のタグ・トピックへの新規Post、自分のPostへのComment、自分のCommentへのReply。通知履歴は受信者単位で保持し、自分自身が投稿したイベントでは通知しない。Helpful・人気順は通知対象外。
- topic_subscriptions・tag_subscriptionsの行の存在を通知ONとして扱う。初期は購読なし。利用可能な分類のみ新規購読でき、削除・停止後も既存購読は保持して解除可能。通知設定と分類詳細で通知のON/OFFを変更する。分類詳細のボタンはOFF時に「通知する」、ON時に「通知解除」と表示する。
- notification_preferencesはコメント・返信を個別に設定し、未作成の利用者は両方ON。設定RPCは変更したフラグだけを保存する。
- notificationsは本文のスナップショットを保存せず、kind、受信者、Post/Comment/Reply参照、生成日時、既読日時を保存する。source単位と受信者の一意制約で再実行の重複を防止する。
- PostのINSERTに対する遅延制約トリガーがトランザクション終了時に購読者を決定する。既存create_post、create_post_with_tags、分類登録が完了した状態を使い、タグ・トピック両方の購読者をUNIONで1人1件にする。後日の分類追加・編集では通知しない。過去データへの通知の遡及作成は行わない。
- Comment・ReplyはINSERTトリガーで生成し、本文・画像等の保存が失敗すれば同じトランザクションで取り消す。通知失敗時も投稿トランザクションが失敗するため、本文だけが保存される不整合を防ぐ。
- RLSで購読・設定・履歴は本人だけが参照・変更できる。通知のINSERTは内部トリガー、既読更新は本人認証付きRPCへ集約する。通知関数はsearch_pathを固定し、生成関数は一般ロールへ実行権限を与えない。
- 一覧RPCはその時点の対象・親Post・親Commentの削除/非表示を確認し、表示不能なら本文抜粋と遷移先を返さない。admin/memberでも通知画面は同じ扱い。元のコンテンツ画面のモデレーション権限は従来どおり。履歴と未読件数は残し、表示不能通知も既読にできる。
- /notificationsに新しい順の一覧を表示し、未読/既読をテキストと背景色で区別する。カーソルによる30件単位の追加取得。Postは/posts/[id]、CommentとReplyは既存のアンカーへ移動する。
- /notifications/settingsで購読と基本通知を変更する。PC Sidebar、スマートフォン下部バー/メニューにベルと未読件数を表示する。未読件数は表示時、画面復帰時、表示中45秒間隔、既読操作後に取得する。通知一覧は表示時と手動更新で取得する。
- 通知生成・保存と配信方法を分離し、今回はアプリ内表示だけを提供する。Web Push、メール、配信キュー、バッチは導入しない。soft deleteで通知履歴も保持し、DB管理上の物理削除では対象に紐づく通知をCASCADEで削除する。

### タグ・トピックの全体通知

- notification_preferencesにnotify_all_topics、notify_all_tagsを追加し、未設定・新規ユーザーは両方OFF。コメント・返信通知とは独立した設定RPCで、指定したフラグだけを更新する。既存RLSで設定の閲覧・変更は本人に限定する。
- 新規Postの有効な関連Topic/Tagに対し「全体ON」または「個別購読一致」のいずれかで通知する。分類がないPost、削除Topic、利用停止Tagは一致対象から除く。将来作られる分類も投稿時の判定に含め、個別購読行を自動作成しない。
- 全体ONでも個別購読行を保持する。通知設定の個別チェックと分類詳細の通知ボタンは全体ONの間無効にする。OFFへ戻すと保持していた個別設定がそのまま有効になる。
- 既存の遅延Post INSERTトリガーを維持し、分類確定後に判定する。複数の全体・個別設定に一致しても受信者ごとに1件。本人除外、後日の分類編集で再通知しない方針を維持する。
- 一致した有効TopicをTagより優先し、同種類では表示名のC照合順とID順で決定する。生成時にmatched_topic_idまたはmatched_tag_idを記録するため、別の関連の名称が変わっても選択は変わらない。本文・分類名のスナップショットは保存しない。
- 新着Post通知は「分類名」に新しい投稿があります、と表示し、その下の本文抜粋を最大2行にする。名称は参照時に取得するので改名を反映する。記録前の旧通知や削除/利用停止された分類は名前を表示せず「新しい投稿があります」とする。Post自体の削除・非表示時は名前・抜粋・遷移先をすべて返さない。

## Postの重要度と基本通知

- Post.importanceはnormal（初期値）とimportantの2値で、Topic/Tagとは独立した運営メタデータとする。
- member/adminのみがset_post_importanceで変更できる。通常userは本人Postでも変更不可。直接APIからの指定も権限とガードトリガーで拒否する。削除・運営非表示のPostは変更対象外。
- 一覧、検索、Topic/Tag詳細、Post詳細に共通の「重要」バッジを表示する。member/adminのPostメニューに「重要にする」「重要を解除」を表示する。
- ホーム最上部に有効な重要Postを作成日時の新しい順で最大10件表示する。期間制限は設けず、通常へ戻すまで候補に残す。対象がなければ枠を出さない。既存の新着順・人気順の取得・並び順は維持する。
- 重要度だけの更新では本文、Topic、Tag、updated_at、revision、last_activity_atを変更しない。
- 通知設定の見出しは「基本通知」。自分の投稿へのコメント、自分のコメントへの返信、重要なお知らせの3項目は初期ONとする。既存のコメント・返信OFFは維持する。
- 通常から重要へ変わった時だけ、重要なお知らせがONの全利用者へアプリ内通知する。変更した本人は除くが、投稿者が別人なら投稿者も受信対象とする。タグ・トピックの個別/全体通知とは独立して判定する。
- Post行の更新、post_importance_eventsの作成、通知の保存を同じトランザクションで実行する。更新の行ロックと実際の遷移条件により同値再保存・同時再試行を抑制し、通知は受信者・変更イベントIDの一意制約で重複排除する。
- 重要から通常へ戻す時は通知しない。通常から重要へ再設定した場合は新しいイベントとして通知する。新着Postの通知を再発行することはない。
- 変更イベントの生データは一般クライアントへ公開しない。通知一覧では現時点の本文を最大2行で表示し、削除・非表示のPostは本文とリンクを返さない。通常へ戻した後も過去の重要設定通知は履歴として保持する。

## admin専用の全員通知

- /admin/notificationsでadminがタイトル（1〜120文字）と本文（1〜10000文字）を入力し、プレビュー・確認後に送信する。user/memberには管理フォーム・導線を表示せず、送信RPCでもis_adminを検証する。
- 全員通知はPostと重要度から独立したbroadcast_messagesに保存する。タイトル・本文は共通の送信レコード1件だけに保持し、既存notificationsへ受信者単位のbroadcast参照・未読/既読を保存する。
- 送信時点のprofilesを同一トランザクション内で受信者として記録する。送信者adminも含み、タグ・トピック・コメント・返信・重要なお知らせの設定に依存しない。送信後に登録した利用者には遡及配信しない。
- send_broadcastはrequest_idの一意制約で同時再試行を直列化し、同じID・送信者・タイトル・本文なら確定済みの結果を返す。異なる内容で同じIDを再利用することは拒否する。受信者とbroadcast_idにも一意制約を設ける。
- 送信レコード作成、受信履歴、受信者件数の確定は同じトランザクションで処理し、途中失敗はすべて取り消す。再試行で受信者を追加しないため、送信後の新規利用者への意図しない配信を防ぐ。
- 送信画面は同期ロックで連打を抑制する。送信IDと確定した内容をタブ内のsessionStorageへ保存し、通信失敗や再読み込み後も同じIDで確認・再試行する。送信結果が不明な間は内容を変更させず、成功確認後の「新しい通知を作成」で次のIDに進む。
- 送信後のタイトル・本文をアプリから編集・削除する権限は与えない。adminはカーソルで送信履歴を閲覧できる。通常のPost作成・重要度変更はbroadcastを生成しない。
- 通知一覧は全員通知のタイトルと抜粋を表示し、/notifications/broadcasts/[id]で全文を表示する。受信者本人またはadminだけがRLSで本文を取得できる。既読更新は既存の本人向けRPCに統合し、ベル件数にも含める。
- 将来のWeb Pushはbroadcast IDと受信者の確定履歴を参照して端末ごとに配信できる。生成・保存と端末への配信を分離し、今回はアプリ内配信だけを実装する。
