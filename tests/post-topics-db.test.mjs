import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

// Optional local PostgreSQL WASM runtime. Never connects to Supabase.
// PGLITE_MODULE points to an externally installed @electric-sql/pglite package.
const require = createRequire(import.meta.url);
let PGlite;
try { ({ PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite')); }
catch (error) { if (process.env.PGLITE_MODULE) throw error; }
const read = (path) => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const managed = `
create role anon; create role authenticated; create role authenticator login;
grant anon, authenticated to authenticator;
create schema auth; create schema storage;
create table auth.users(id uuid primary key, raw_user_meta_data jsonb, email text);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
grant usage on schema public, auth, storage to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(id uuid default gen_random_uuid(), bucket_id text, name text, owner_id text);
alter table storage.objects enable row level security;
create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1, '/'); $$;
create function storage.extension(text) returns text language sql immutable as $$ select split_part($1, '.', -1); $$;
`;
const ids = {
  user: '10000000-0000-0000-0000-000000000001',
  other: '10000000-0000-0000-0000-000000000002',
  member: '10000000-0000-0000-0000-000000000003',
  admin: '10000000-0000-0000-0000-000000000004',
};
const hidden = ['a2fb3cd2-79bf-4273-9c1c-a7016db2e8c2','d862653c-9955-46a5-b5cf-b6a8490248f9','6faa0613-7357-4af9-8cc9-65b75ea52284'];

async function bootstrap(db, schema) {
  await db.exec(managed);
  await db.exec(schema);
  // Supabase default table grants; policies/RPC revokes still determine access.
  await db.exec('grant select, insert, update, delete on all tables in schema public to authenticated;');
  for (const [role, id] of Object.entries(ids)) {
    await db.query(`insert into auth.users(id,raw_user_meta_data) values($1, $2)`, [id, {display_name:role}]);
    await db.query('update public.profiles set role = $1 where id = $2', [role === 'other' ? 'user' : role, id]);
  }
}

test('Phase 2 executes against a production-shaped Phase 1 database', { skip: !PGlite }, async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  // Pin the pre-cutover baseline: HEAD will change after this feature is committed.
  const legacy = execFileSync('git', ['show', '9abcb6386497cfacd44555f4291a7e42a871b6e7:supabase/schema.sql'], {encoding:'utf8'});
  await bootstrap(db, legacy);
  await db.exec(`create policy "Authenticated users edit topics" on public.topics for update to authenticated using(true) with check(true);`);
  for (const id of hidden) await db.query(`insert into topics(id,title,author_id,hidden_at,hidden_by) values($1,'hidden',$2,now(),$2)`, [id,ids.admin]);
  const active = (await db.query(`insert into topics(title,author_id,last_activity_at) values('active',$1,'2000-01-01') returning id`, [ids.user])).rows[0].id;
  const active2 = (await db.query(`insert into topics(title,author_id,last_activity_at) values('second',$1,'2000-01-01') returning id`, [ids.user])).rows[0].id;
  const oldPost = (await db.query(`insert into posts(topic_id,body,author_id) values($1,'preserved',$2) returning id`, [hidden[0],ids.user])).rows[0].id;
  await db.exec(`create table post_topics(post_id uuid references posts(id) on delete cascade, topic_id uuid references topics(id) on delete cascade, created_at timestamptz not null default now(), created_by uuid references profiles(id) on delete set null, primary key(post_id,topic_id)); create index post_topics_topic_post_idx on post_topics(topic_id,post_id); alter table post_topics enable row level security; revoke all on post_topics from public,anon,authenticated; insert into post_topics(post_id,topic_id) select id,topic_id from posts where topic_id is not null;`);
  const before = (await db.query('select id,last_activity_at from topics order by id')).rows;
  await db.exec(read('supabase/migrations/20261031_post_topics_phase2_pause.sql'));
  await t.test('unexpected hidden Topic aborts the entire cutover and leaves pause active', async () => {
    const extra = (await db.query(`insert into topics(title,author_id,hidden_at,hidden_by) values('unreviewed',$1,now(),$1) returning id`,[ids.admin])).rows[0].id;
    await assert.rejects(db.exec(read('supabase/migrations/20261031_post_topics_phase2.sql')), error => error.message.includes('Hidden Topic review has changed'));
    await db.exec('rollback');
    assert.equal((await db.query(`select to_regclass('public.phase2_topic_hidden_archive') value`)).rows[0].value,null);
    assert.equal((await db.query('select paused from post_topics_cutover_control')).rows[0].paused,true);
    assert.equal((await db.query(`select count(*)::int n from pg_constraint where conname='posts_topic_id_fkey'`)).rows[0].n,1);
    await db.query('delete from topics where id=$1',[extra]);
  });
  await db.exec(read('supabase/migrations/20261031_post_topics_phase2.sql'));
  await db.exec(read('supabase/checks/20261031_post_topics_phase2_verify.sql'));
  const recovery = (await db.query(read('supabase/checks/20261101_post_topics_phase2_recovery_verify.sql'))).rows[0];
  assert.equal(recovery.checks.paused, true);
  assert.equal(recovery.checks.missing_legacy_links, 0);
  assert.equal(recovery.archived_topics.length, 3);
  assert(recovery.archived_topics.every(topic => topic.topic_retained && topic.deletion_time_matches && topic.deletion_actor_matches && topic.changed_or_missing_posts === 0 && topic.missing_preserved_associations === 0));
  assert.deepEqual(recovery.legacy_dependent_functions, []);
  assert.deepEqual((await db.query('select id,last_activity_at from topics order by id')).rows, before);
  assert.equal((await db.query('select count(*)::int n from phase2_topic_hidden_archive')).rows[0].n, 3);
  await db.exec(read('supabase/migrations/20261031_post_topics_phase2_resume.sql'));
  const as = async (role, sql, args = []) => {
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [ids[role] ?? '']);
    await db.exec(`set role ${role === 'anon' ? 'anon' : 'authenticated'}`);
    try { return await db.query(sql, args); } finally { await db.exec('reset role'); }
  };
  let post;
  await t.test('create with zero/one/multiple Topics, deduplicate IDs, atomic invalid rollback', async () => {
    for (const topics of [[], [active], [active,active2,active]]) {
      const result = await as('user','select create_post($1,$2) id',['body',topics]);
      post = result.rows[0].id;
      const links = await db.query('select topic_id from post_topics where post_id=$1',[post]);
      assert.equal(links.rows.length,new Set(topics).size);
      assert.equal((await db.query('select topic_id from posts where id=$1',[post])).rows[0].topic_id,null);
    }
    const count = (await db.query('select count(*) n from posts')).rows[0].n;
    await assert.rejects(as('user','select create_post($1,$2)',['bad',[hidden[0]]]));
    assert.equal((await db.query('select count(*) n from posts')).rows[0].n,count);
  });
  await t.test('owner/member/admin associations; other user and direct writes rejected', async () => {
    await as('member','insert into topics(title,description) values($1,$2) returning id',['member-created','Topic creation remains open']);
    await assert.rejects(as('other','select set_post_topics($1,$2)',[post,[]]));
    for (const role of ['user','member','admin']) {
      await as(role,'select set_post_topics($1,$2)',[post,[active]]);
      assert.equal((await db.query('select topic_id from posts where id=$1',[post])).rows[0].topic_id,null);
    }
    await as('user','select set_post_topics($1,$2)',[oldPost,[active2]]);
    assert.equal((await db.query('select topic_id from posts where id=$1',[oldPost])).rows[0].topic_id,hidden[0]);
    await assert.rejects(db.query('update posts set topic_id=$1 where id=$2',[active,oldPost]), /legacy topic_id is frozen/);
    await as('user','select set_post_topics($1,$2)',[oldPost,[]]);
    await assert.rejects(as('user','update topics set title=$1 where id=$2',['hacked',active]));
    await assert.rejects(as('user','insert into post_topics(post_id,topic_id) values($1,$2)',[post,active2]));
    await assert.rejects(as('user','delete from post_topics where post_id=$1',[post]));
    await assert.rejects(as('member','select update_topic_content($1,$2,$3)',[active,'hacked',null]));
    await as('user','select update_topic_content($1,$2,$3)',[active,'edited',null]);
    await as('admin','select update_topic_content($1,$2,$3)',[active,'admin edit',null]);
    await assert.rejects(as('member','select update_post_with_revision($1,$2)',[post,'hacked']));
    await assert.rejects(as('member','select soft_delete_post($1)',[post]));
    await assert.rejects(as('anon','select * from get_topic_view_counts($1)',[[active]]));
  });
  await t.test('deleted Topics no longer gate content, child mutations, images, Helpful or metrics', async () => {
    const value = (await as('user','select get_post_for_display($1) value',[oldPost])).rows[0].value;
    assert.equal(value.body,'preserved'); assert.equal(value.post_topics.length,0);
    const comment = (await as('user','select create_comment_with_images($1,$2,$3) id',[oldPost,'comment',[]])).rows[0].id;
    const reply = (await as('user','select create_reply($1,$2) id',[comment,'reply'])).rows[0].id;
    await as('user','insert into post_helpful(post_id,user_id) values($1,$2)',[oldPost,ids.user]);
    await as('user','select record_post_view($1)',[oldPost]);
    await as('user','select record_post_detail_view($1)',[oldPost]);
    await as('user','select update_reply_with_revision($1,$2)',[reply,'updated reply']);
    await as('member','select set_post_hidden($1,$2)',[oldPost,'reason']);
    await as('member','select clear_post_hidden($1)',[oldPost]);
    await as('member','select set_comment_hidden($1,$2)',[comment,'reason']);
    await as('member','select clear_comment_hidden($1)',[comment]);
    await db.query(`insert into post_images(post_id,storage_path) values($1,'test.webp')`,[oldPost]);
    await db.query(`insert into comment_images(comment_id,storage_path) values($1,'comment.webp')`,[comment]);
    assert.equal((await as('user','select * from post_images where post_id=$1',[oldPost])).rows.length,1);
    assert.equal((await as('user','select * from comment_images where comment_id=$1',[comment])).rows.length,1);
    assert.equal((await as('user','select * from get_conversation_counts($1)',[[oldPost]])).rows[0].conversation_count,2);
  });
  await t.test('no-op/removal/edit/hide do not touch activity; additions and conversation do', async () => {
    await db.exec(`update topics set last_activity_at='2000-01-01' where deleted_at is null`);
    await as('user','select set_post_topics($1,$2)',[post,[active]]);
    assert.equal((await db.query('select last_activity_at::text d from topics where id=$1',[active])).rows[0].d.startsWith('2000-01-01'),true);
    await as('user','select set_post_topics($1,$2)',[post,[active,active2]]);
    assert.equal((await db.query('select last_activity_at::text d from topics where id=$1',[active2])).rows[0].d.startsWith('2000-01-01'),false);
    await db.exec(`update topics set last_activity_at='2000-01-01' where deleted_at is null`);
    const comment = (await as('user','select create_comment_with_images($1,$2,$3) id',[post,'activity',[]])).rows[0].id;
    assert.equal((await db.query(`select count(*)::int n from topics where id=any($1) and last_activity_at > '2001-01-01'`,[[active,active2]])).rows[0].n,2);
    await db.exec(`update topics set last_activity_at='2000-01-01' where deleted_at is null`);
    await as('user','select create_reply($1,$2)',[comment,'activity']);
    assert.equal((await db.query(`select count(*)::int n from topics where id=any($1) and last_activity_at > '2001-01-01'`,[[active,active2]])).rows[0].n,2);
    await db.exec(`update topics set last_activity_at='2000-01-01' where deleted_at is null`);
    await as('user','select set_post_topics($1,$2)',[post,[]]);
    await as('user','select update_post_with_revision($1,$2)',[post,'edited']);
    await as('member','select set_post_hidden($1,$2)',[post,'test']);
    await as('member','select clear_post_hidden($1)',[post]);
    assert.equal((await db.query(`select count(*)::int n from topics where deleted_at is null and last_activity_at > '2001-01-01'`)).rows[0].n,0);
  });
  await t.test('Topic delete keeps all related data; physical deletion only removes associations', async () => {
    await as('user','select set_post_topics($1,$2)',[post,[active,active2]]);
    const count = (await db.query('select count(*)::int n from posts')).rows[0].n;
    await as('admin','select soft_delete_topic($1)',[active]);
    assert.equal((await db.query('select count(*)::int n from post_topics where topic_id=$1 and post_id=$2',[active,post])).rows[0].n,1);
    await as('user','select set_post_topics($1,$2)',[post,[]]);
    assert.equal((await db.query('select count(*)::int n from post_topics where topic_id=$1 and post_id=$2',[active,post])).rows[0].n,1);
    assert.equal((await as('user','select get_post_for_display($1) p',[post])).rows[0].p.post_topics.length,0);
    await db.query('delete from topics where id=$1',[active]);
    assert.equal((await db.query('select count(*)::int n from posts')).rows[0].n,count);
    assert.equal((await db.query('select count(*)::int n from post_topics where topic_id=$1',[active])).rows[0].n,0);
    const stats = (await as('user','select * from get_public_stats()')).rows[0];
    assert.equal(stats.post_count,count);
    assert.equal((await db.query(`select count(*)::int n from posts where body ilike '%edited%'`)).rows[0].n,1);
  });
  await db.exec(read('supabase/migrations/20261101_limit_post_topics_to_three.sql'));
  await t.test('three-Topic cap applies to every create/edit role, unique IDs, and retained deleted links', async () => {
    const topics = [];
    for (let i=0;i<4;i++) topics.push((await db.query('insert into topics(title,author_id) values($1,$2) returning id',['limit '+i,ids.user])).rows[0].id);
    for (const role of ['user','member','admin']) {
      let created;
      for (let count=0;count<=3;count++) {
        created = (await as(role,'select create_post($1,$2) id',['limit',topics.slice(0,count)])).rows[0].id;
        assert.equal((await db.query('select count(*)::int n from post_topics where post_id=$1',[created])).rows[0].n,count);
      }
      const before = (await db.query('select count(*) n from posts')).rows[0].n;
      await assert.rejects(as(role,'select create_post($1,$2)',['too many',topics]), error => error.code === '23514');
      assert.equal((await db.query('select count(*) n from posts')).rows[0].n,before);
      await assert.rejects(as(role,'select set_post_topics($1,$2)',[created,topics]), error => error.code === '23514');
      // Complete-set replacement: remove first, then fill the freed slot.
      await as(role,'select set_post_topics($1,$2)',[created,topics.slice(0,2)]);
      await as(role,'select set_post_topics($1,$2)',[created,[topics[0],topics[1],topics[3]]]);
      assert.equal((await db.query('select count(*)::int n from post_topics where post_id=$1',[created])).rows[0].n,3);
      await as(role,'select set_post_topics($1,$2)',[created,[topics[0],topics[0],topics[1],topics[1]]]);
      assert.equal((await db.query('select count(*)::int n from post_topics where post_id=$1',[created])).rows[0].n,2);
      await assert.rejects(as(role,'select set_post_topics($1,$2)',[created,[topics[0],null]]));
    }
    const own = (await as('user','select create_post($1,$2) id',['own',topics.slice(0,3)])).rows[0].id;
    for (const role of ['member','admin']) await assert.rejects(as(role,'select set_post_topics($1,$2)',[own,topics]), error => error.code === '23514');
    await as('admin','select soft_delete_topic($1)',[topics[0]]);
    const editor = (await as('user','select * from get_post_topic_edit_state($1)',[own])).rows[0];
    assert.equal(editor.retained_topic_count,1);
    assert.equal(editor.topic_ids.length,2);
    await assert.rejects(as('other','select * from get_post_topic_edit_state($1)',[own]));
    await assert.rejects(as('anon','select * from get_post_topic_edit_state($1)',[own]));
    await assert.rejects(as('user','select set_post_topics($1,$2)',[own,topics.slice(1)]), error => error.code === '23514');
    assert.equal((await db.query('select count(*)::int n from post_topics where post_id=$1',[own])).rows[0].n,3);
    // Even a trusted direct INSERT is capped, while a duplicate ON CONFLICT is harmless.
    await assert.rejects(db.query('insert into post_topics(post_id,topic_id) values($1,$2)',[own,topics[3]]), error => error.code === '23514');
    await db.query('insert into post_topics(post_id,topic_id) values($1,$2) on conflict do nothing',[own,topics[1]]);
    await assert.rejects(db.query('update post_topics set topic_id=$1 where post_id=$2 and topic_id=$3',[topics[3],own,topics[1]]));
  });
});

test('fresh schema executes independently', { skip: !PGlite }, async () => {
  const db = new PGlite();
  await db.exec(managed);
  await db.exec(read('supabase/schema.sql'));
  await db.close();
});

test('limit migration reports existing excess and changes no associations', { skip: !PGlite }, async (t) => {
  const db = new PGlite(); t.after(() => db.close());
  await bootstrap(db, read('supabase/schema.sql'));
  await db.exec('drop trigger post_topics_limit on public.post_topics');
  const post=(await db.query('insert into posts(body,author_id) values($1,$2) returning id',['over-limit',ids.user])).rows[0].id;
  for (let i=0;i<4;i++) {
    const topic=(await db.query('insert into topics(title,author_id) values($1,$2) returning id',['excess '+i,ids.user])).rows[0].id;
    await db.query('insert into post_topics(post_id,topic_id) values($1,$2)',[post,topic]);
  }
  const result=(await db.query(read('supabase/checks/20261101_post_topic_limit_preflight.sql'))).rows;
  assert.equal(result.length,1); assert.equal(result[0].post_id,post); assert.equal(result[0].topic_count,4);
  await assert.rejects(db.exec(read('supabase/migrations/20261101_limit_post_topics_to_three.sql')), error => error.message.includes(post) && error.message.includes('topic_count'));
  assert.equal((await db.query('select count(*)::int n from post_topics where post_id=$1',[post])).rows[0].n,4);
  assert.equal((await db.query("select count(*)::int n from pg_trigger where tgname='post_topics_limit'")).rows[0].n,0);
});

test('write pause blocks API-login definer RPCs and direct writes', { skip: !PGlite }, async (t) => {
  const db = new PGlite(); t.after(() => db.close());
  const legacy = execFileSync('git', ['show', '9abcb6386497cfacd44555f4291a7e42a871b6e7:supabase/schema.sql'], {encoding:'utf8'});
  await bootstrap(db, legacy);
  await db.exec('create table post_topics(post_id uuid, topic_id uuid); create policy "Authenticated users edit topics" on topics for update to authenticated using(true) with check(true);');
  const topic = (await db.query(`insert into topics(title,author_id) values('pause',$1) returning id`,[ids.user])).rows[0].id;
  const post = (await db.query(`insert into posts(body,author_id) values('pause',$1) returning id`,[ids.user])).rows[0].id;
  await db.exec(read('supabase/migrations/20261031_post_topics_phase2_pause.sql'));
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`,[ids.member]);
  await db.exec('set session authorization authenticator; set role authenticated;');
  await assert.rejects(db.query('select set_post_hidden($1,$2)',[post,'pause test']), error => error.code === '55000');
  await assert.rejects(db.query('update topics set title=$1 where id=$2',['paused',topic]), error => error.code === '55000');
});

test('Post tags enforce roles, retirement and atomic creation', { skip: !PGlite }, async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await bootstrap(db, read('supabase/schema.sql').split('\n-- Post tags\n')[0]);
  await db.exec(read('supabase/migrations/20261104_add_post_tags.sql'));

  async function as(role, sql, params = []) {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids[role] ?? '']);
    await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated');
    try { return await db.query(sql, params); }
    finally { await db.exec('reset role'); }
  }

  const create = 'select create_post_with_tags($1, $2, $3) as id';
  const edit = 'select set_post_tags($1, $2)';
  const count = async (id) => (await db.query('select count(*)::int as n from post_tags where post_id = $1', [id])).rows[0].n;
  await assert.rejects(as('user', "insert into tags(name) values('denied')"), /row-level security/);
  await assert.rejects(as('member', "insert into tags(name) values('denied')"), /row-level security/);
  const tagIds = (await as('admin', "insert into tags(name) values ('One'), ('Two'), ('Three'), ('Four') returning id")).rows.map(({id}) => id);
  await assert.rejects(as('admin', "insert into tags(name) values('oNe')"), { code: '23505' });
  await assert.rejects(as('anon', create, ['anonymous', [], []]), /permission denied/);

  const topicId = (await db.query("insert into topics(title, author_id) values('tag test', $1) returning id", [ids.user])).rows[0].id;
  for (let n = 0; n <= 3; n++) {
    const { id } = (await as('user', create, ['tagged ' + n, [topicId], tagIds.slice(0,n)])).rows[0];
    assert.equal(await count(id), n);
  }
  await assert.rejects(as('user', create, ['rollback me', [topicId], tagIds]), { code: '23514' });
  assert.equal((await db.query("select id from posts where body = 'rollback me'")).rows.length, 0);

  const { id } = (await as('user', create, ['editor test', [], [tagIds[0], tagIds[0]]])).rows[0];
  assert.equal(await count(id), 1);
  await assert.rejects(as('other', edit, [id, []]), /not authorized/);
  await assert.rejects(as('user', 'delete from post_tags where post_id = $1', [id]), /permission denied/);
  await as('member', edit, [id, tagIds.slice(0,3)]);
  await assert.rejects(as('admin', edit, [id, tagIds]), { code: '23514' });
  assert.equal(await count(id), 3);
  await assert.rejects(db.query('insert into post_tags(post_id, tag_id, slot) values ($1, $2, 4)', [id, tagIds[3]]), { code: '23514' });
  await assert.rejects(db.query('insert into post_tags(post_id, tag_id, slot) values ($1, $2, 3)', [id, tagIds[3]]), { code: '23505' });

  const deniedUpdate = await as('member', 'update tags set is_active = false where id = $1 returning id', [tagIds[0]]);
  assert.equal(deniedUpdate.rows.length, 0);
  await as('admin', 'update tags set is_active = false where id = $1', [tagIds[0]]);
  assert.equal(await count(id), 3);
  await as('user', edit, [id, [tagIds[0]]]);
  await as('user', edit, [id, []]);
  await assert.rejects(as('member', edit, [id, [tagIds[0]]]), /利用できません/);
  await as('admin', edit, [id, [tagIds[3]]]);
  await db.query('delete from posts where id = $1', [id]);
  assert.equal(await count(id), 0);
  assert.equal((await db.query('select id from tags')).rows.length, 4);
  const existing = (await as('user', create, ['upgrade test', [], tagIds.slice(1, 3)])).rows[0].id;
  await db.exec(read('supabase/migrations/20261104_tag_catalog_and_five_slots.sql'));
  assert.equal(await count(existing), 2);
  const more = (await as('admin', "insert into tags(name, description) values ('Five', '説明'), ('Six', null), ('Seven', null) returning id")).rows.map(({id}) => id);
  const activeTags = [...tagIds.slice(1), ...more];
  const five = (await as('user', create, ['five tags', [], activeTags.slice(0, 5)])).rows[0].id;
  assert.equal(await count(five), 5);
  await assert.rejects(as('user', create, ['six tags', [], activeTags]), { code: '23514' });
  await as('member', edit, [existing, activeTags.slice(0, 5)]);
  await assert.rejects(as('admin', edit, [existing, activeTags]), { code: '23514' });
  await assert.rejects(as('anon', 'select * from get_tag_post_counts()'), /permission denied/);
  const getCount = async (role) => Number((await as(role, 'select post_count from get_tag_post_counts() where tag_id = $1', [more[0]])).rows[0].post_count);
  assert.equal(await getCount('user'), 2);
  await as('admin', 'select soft_delete_post($1)', [five]);
  assert.equal(await getCount('user'), 1);
  assert.equal(await getCount('admin'), 2);
  assert.equal(await count(five), 5);
});

test('Popular Posts use Helpful only, within thirty days, independent of Topics and Tags', { skip: !PGlite }, async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await bootstrap(db, read('supabase/schema.sql').split('\n-- Popular Posts by Helpful in the last 30 days\n')[0]);
  await db.exec(read('supabase/migrations/20261118_popular_posts.sql'));
  const makePost = async (body, age, flags = '') => (await db.query(
    `insert into posts(body, author_id, created_at ${flags ? ', ' + flags.split('|')[0] : ''})
      values ($1, $2, now() - $3::interval ${flags ? ', ' + flags.split('|')[1] : ''}) returning id`,
    [body, ids.user, age]
  )).rows[0].id;
  const old = await makePost('old but many votes', '31 days');
  const newer = await makePost('newer tie', '1 day');
  const older = await makePost('older tie', '2 days');
  const top = await makePost('most helpful', '29 days');
  const zero = await makePost('no votes', '1 hour');
  const deleted = await makePost('deleted', '1 hour', "deleted_at, deleted_by|now(), '" + ids.admin + "'");
  const hiddenPost = await makePost('hidden', '1 hour', "hidden_at, hidden_by|now(), '" + ids.admin + "'");
  const future = await makePost('future', '-1 day');
  const votes = async (post, users) => {
    for (const user of users) await db.query('insert into post_helpful(post_id, user_id) values ($1, $2)', [post, user]);
  };
  for (const post of [old, top, deleted, hiddenPost, future]) await votes(post, [ids.user, ids.other, ids.member]);
  for (const post of [newer, older]) await votes(post, [ids.user, ids.other]);
  const deletedTopic = (await db.query("insert into topics(title, author_id, deleted_at, deleted_by) values ('removed', $1, now(), $1) returning id", [ids.admin])).rows[0].id;
  const secondTopic = (await db.query("insert into topics(title, author_id) values ('second', $1) returning id", [ids.admin])).rows[0].id;
  await db.query('insert into post_topics(post_id, topic_id) values ($1, $2), ($1, $3)', [top, deletedTopic, secondTopic]);
  const tagIds = (await db.query("insert into tags(name) values ('popular tag A'), ('popular tag B') returning id")).rows.map(row => row.id);
  await db.query('insert into post_tags(post_id, tag_id, slot) values ($1, $2, 1), ($1, $3, 2)', [top, ...tagIds]);
  await db.exec(read('supabase/migrations/20261118_popular_topics_tags.sql'));
  const thirdTopic = (await db.query("insert into topics(title, author_id) values ('third', $1) returning id", [ids.admin])).rows[0].id;
  await db.query('insert into post_topics(post_id, topic_id) values ($1, $2), ($3, $4)', [newer, secondTopic, older, thirdTopic]);
  await db.query('insert into post_tags(post_id, tag_id, slot) values ($1, $2, 1)', [newer, tagIds[1]]);
  const thirdTag = (await db.query("insert into tags(name, created_at) values ('older equal score tag', '2000-01-01') returning id")).rows[0].id;
  await db.query('insert into post_tags(post_id, tag_id, slot) values ($1, $2, 3)', [top, thirdTag]);


  for (const role of ['user', 'member', 'admin']) {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids[role]]);
    await db.exec('set role authenticated');
    try {
      const rows = (await db.query('select * from get_popular_post_ids()')).rows;
      assert.deepEqual(rows.map(row => row.post_id), [top, newer, older]);
      assert.deepEqual(rows.map(row => Number(row.helpful_count)), [3, 2, 2]);
      assert.equal((await db.query('select * from get_popular_post_ids(2)')).rows.length, 2);
      const topicScores = (await db.query("select * from get_popular_classification_ids('topic')")).rows;
      assert.deepEqual(topicScores.map(row => [row.id, Number(row.helpful_count)]), [[secondTopic, 5], [thirdTopic, 2]]);
      const tagScores = (await db.query("select * from get_popular_classification_ids('tag')")).rows;
      assert.deepEqual(tagScores.map(row => [row.id, Number(row.helpful_count)]), [[tagIds[1], 5], [tagIds[0], 3], [thirdTag, 3]]);
      const related = (await db.query('select * from get_popular_related_post_ids($1, null, null)', [secondTopic])).rows;
      assert.deepEqual(related.map(row => row.post_id), [top, newer]);
      assert.equal((await db.query('select * from get_popular_related_post_ids(null, $1, 1)', [tagIds[1]])).rows[0].post_id, top);
      assert.equal((await db.query("select * from get_popular_classification_ids('topic', 1)")).rows.length, 1);

      await assert.rejects(db.query('select * from get_popular_post_ids(0)'), /invalid limit/);
    } finally { await db.exec('reset role'); }
  }
  await db.query('delete from post_helpful where post_id = $1', [top]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids.user]);
  await db.exec('set role authenticated');
  assert.deepEqual((await db.query('select * from get_popular_post_ids()')).rows.map(row => row.post_id), [newer, older]);
  await db.exec('reset role');
  await db.exec('set role anon');
  await assert.rejects(db.query('select * from get_popular_post_ids()'), /permission denied/);
  await assert.rejects(db.query("select * from get_popular_classification_ids('topic')"), /permission denied/);
  await assert.rejects(db.query('select * from get_popular_related_post_ids()'), /permission denied/);

  await db.exec('reset role');
  assert(zero);
});

test('Notifications are private, transactional, deduplicated and masked after moderation', { skip: !PGlite }, async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await bootstrap(db, read('supabase/schema.sql').split('-- In-app notifications')[0]);
  await db.exec(read('supabase/migrations/20261206_in_app_notifications.sql'));

  async function as(role, sql, params = []) {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids[role] ?? '']);
    await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated');
    try { return await db.query(sql, params); }
    finally { await db.exec('reset role'); }
  }
  const topicIds = (await db.query("insert into topics(title, author_id) values ('follow A', $1), ('follow B', $1) returning id", [ids.user])).rows.map(row => row.id);
  const tagIds = (await db.query("insert into tags(name) values ('notify A'), ('notify B') returning id")).rows.map(row => row.id);
  for (const role of ['user', 'member', 'admin']) {
    await as(role, 'insert into topic_subscriptions(user_id, topic_id) values ($1, $2)', [ids[role], topicIds[0]]);
    await as(role, 'insert into tag_subscriptions(user_id, tag_id) values ($1, $2)', [ids[role], tagIds[0]]);
  }
  await assert.rejects(as('other', 'insert into topic_subscriptions(user_id, topic_id) values ($1, $2)', [ids.user, topicIds[1]]), /row-level security/);
  await assert.rejects(as('other', 'insert into notification_preferences(user_id) values ($1)', [ids.user]), /row-level security/);
  assert.equal((await as('other', 'select * from topic_subscriptions')).rows.length, 0);
  assert.equal((await as('other', 'delete from tag_subscriptions where user_id = $1 returning user_id', [ids.user])).rows.length, 0);

  // Simulate a repeated generator invocation for the same source event.
  await db.exec(`create constraint trigger posts_notify_followers_retry after insert on posts
    deferrable initially deferred for each row execute function public.notify_new_post()`);
  await db.exec('begin');
  const post = (await as('user', "select create_post_with_tags('new private text', $1, $2) as id", [[topicIds[0]], [tagIds[0]]])).rows[0].id;
  assert.equal((await db.query('select id from notifications')).rows.length, 0);
  await db.exec('commit');
  await db.exec('drop trigger posts_notify_followers_retry on posts');
  assert.equal((await db.query("select id from notifications where post_id = $1 and kind = 'post'", [post])).rows.length, 2);
  assert.equal((await as('user', 'select * from notifications')).rows.length, 0);
  const memberNotification = (await as('member', 'select * from list_notifications()')).rows[0];
  assert.equal(memberNotification.excerpt, 'new private text');
  assert.equal(memberNotification.target_url, '/posts/' + post);
  assert.equal(Number((await as('member', 'select get_unread_notification_count() as n')).rows[0].n), 1);
  await as('other', 'select mark_notification_read($1)', [memberNotification.id]);
  assert.equal((await db.query('select read_at from notifications where id = $1', [memberNotification.id])).rows[0].read_at, null);
  await as('member', 'select mark_notification_read($1)', [memberNotification.id]);
  const firstRead = (await db.query('select read_at from notifications where id = $1', [memberNotification.id])).rows[0].read_at;
  await as('member', 'select mark_notification_read($1)', [memberNotification.id]);
  assert.deepEqual((await db.query('select read_at from notifications where id = $1', [memberNotification.id])).rows[0].read_at, firstRead);
  await assert.rejects(as('member', "update notifications set read_at = now() where id = $1", [memberNotification.id]), /permission denied/);
  await assert.rejects(as('member', "insert into notifications(user_id, kind, post_id) values ($1, 'post', $2)", [ids.member, post]), /permission denied/);
  await assert.rejects(as('member', 'select notify_new_post()'), /permission denied/);
  assert.equal((await as('admin', 'select * from notifications where user_id = $1', [ids.member])).rows.length, 0);

  await assert.rejects(as('user', "select create_post_with_tags('bad transaction', $1, $2)", [[topicIds[0]], ['00000000-0000-0000-0000-000000000000']]), /利用できません/);
  assert.equal((await db.query("select id from posts where body = 'bad transaction'")).rows.length, 0);

  await as('other', 'insert into topic_subscriptions(user_id, topic_id) values ($1, $2)', [ids.other, topicIds[1]]);
  await as('other', 'insert into tag_subscriptions(user_id, tag_id) values ($1, $2)', [ids.other, tagIds[1]]);
  await as('member', 'select set_post_topics($1, $2)', [post, topicIds]);
  await as('member', 'select set_post_tags($1, $2)', [post, tagIds]);
  assert.equal((await db.query("select id from notifications where kind = 'post' and post_id = $1", [post])).rows.length, 2);
  await as('other', 'delete from tag_subscriptions where user_id = $1 and tag_id = $2', [ids.other, tagIds[1]]);
  const unfollowed = (await as('user', "select create_post_with_tags('not subscribed', '{}', $1) as id", [[tagIds[1]]])).rows[0].id;
  assert.equal((await db.query('select id from notifications where post_id = $1', [unfollowed])).rows.length, 0);
  await as('other', 'insert into tag_subscriptions(user_id, tag_id) values ($1, $2)', [ids.other, tagIds[1]]);
  const tagOnly = (await as('user', "select create_post_with_tags('tag only', '{}', $1) as id", [[tagIds[1]]])).rows[0].id;
  assert.equal((await db.query('select user_id from notifications where post_id = $1', [tagOnly])).rows[0].user_id, ids.other);

  const comment = (await as('other', "select create_comment_with_images($1, 'comment text', '{}') as id", [post])).rows[0].id;
  assert.equal((await as('user', 'select * from list_notifications()')).rows[0].target_url, '/posts/' + post + '#comment-' + comment);
  const reply = (await as('member', "select create_reply($1, 'reply text') as id", [comment])).rows[0].id;
  assert((await as('other', 'select * from list_notifications()')).rows.some(row => row.target_url === '/posts/' + post + '#reply-' + reply));
  const firstPage = (await as('other', 'select * from list_notifications(null, null, 1)')).rows;
  const secondPage = (await as('other', 'select * from list_notifications($1, $2, 1)', [firstPage[0].created_at, firstPage[0].id])).rows;
  assert.equal(secondPage.length, 1);
  assert.notEqual(secondPage[0].id, firstPage[0].id);
  await as('other', "select create_reply($1, 'self reply')", [comment]);
  await as('user', "select create_comment_with_images($1, 'self comment', '{}')", [post]);
  assert.equal((await db.query("select id from notifications where kind = 'reply'")).rows.length, 1);
  assert.equal((await db.query("select id from notifications where kind = 'comment'")).rows.length, 1);
  await as('user', 'select set_notification_preferences(false, true)');
  await as('user', 'select set_notification_preferences(null, false)');
  assert.deepEqual((await as('user', 'select comments_enabled, replies_enabled from notification_preferences')).rows, [{ comments_enabled: false, replies_enabled: false }]);
  await as('user', 'select set_notification_preferences(null, true)');

  await as('other', "select create_comment_with_images($1, 'disabled comment', '{}')", [post]);
  assert.equal((await db.query("select id from notifications where kind = 'comment'")).rows.length, 1);
  await as('other', 'select set_notification_preferences(true, false)');
  await as('member', "select create_reply($1, 'disabled reply')", [comment]);
  assert.equal((await db.query("select id from notifications where kind = 'reply'")).rows.length, 1);
  assert.equal((await as('admin', 'select * from notification_preferences where user_id = $1', [ids.other])).rows.length, 0);
  assert.equal((await as('member', 'update notification_preferences set comments_enabled = false where user_id = $1 returning user_id', [ids.other])).rows.length, 0);

  await as('admin', "select set_comment_hidden($1, 'test')", [comment]);
  const replyRows = (await as('other', 'select * from list_notifications()')).rows.filter(row => row.kind === 'reply');
  assert.equal(replyRows[0].excerpt, null);
  assert.equal(replyRows[0].target_url, null);
  await as('admin', "select set_post_hidden($1, 'test')", [post]);
  const masked = (await as('member', 'select * from list_notifications()')).rows.find(row => row.id === memberNotification.id);
  assert.equal(masked.excerpt, null);
  assert.equal(masked.target_url, null);
  await as('admin', 'select clear_post_hidden($1)', [post]);
  await as('user', 'select soft_delete_post($1)', [post]);
  assert.equal((await as('member', 'select * from list_notifications()')).rows.find(row => row.id === memberNotification.id).excerpt, null);
  await assert.rejects(as('anon', 'select * from list_notifications()'), /permission denied/);
  await assert.rejects(as('anon', 'select get_unread_notification_count()'), /permission denied/);
  await assert.rejects(as('anon', 'select set_notification_preferences(true, true)'), /permission denied/);
});

test('All-classification notifications preserve individual settings and choose stable matching names', { skip: !PGlite }, async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await bootstrap(db, read('supabase/schema.sql').split('-- All Topic/Tag notifications')[0]);
  await db.query('insert into notification_preferences(user_id, comments_enabled) values ($1, false)', [ids.user]);
  await db.exec(read('supabase/migrations/20261208_notify_all_classifications.sql'));
  async function as(role, sql, params = []) {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids[role] ?? '']);
    await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated');
    try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
  }
  const topic = async (title) => (await db.query('insert into topics(title, author_id) values ($1, $2) returning id', [title, ids.user])).rows[0].id;
  const tag = async (name) => (await db.query('insert into tags(name) values ($1) returning id', [name])).rows[0].id;
  const topicA = await topic('A Topic'), topicB = await topic('B Topic');
  const tagA = await tag('A Tag'), tagB = await tag('B Tag');
  const freshId = '10000000-0000-0000-0000-000000000005';
  await db.query("insert into auth.users(id, raw_user_meta_data) values ($1, '{\"display_name\":\"fresh\"}')", [freshId]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [freshId]);
  await db.exec('set role authenticated');
  assert.equal((await db.query('select * from notification_preferences')).rows.length, 0);
  await db.query('select set_notification_preferences(true, true)');
  const fresh = (await db.query('select * from notification_preferences')).rows[0];
  assert.equal(fresh.notify_all_topics, false);
  assert.equal(fresh.notify_all_tags, false);
  await db.exec('reset role');
  for (const [role, topicId, tagId] of [['member', topicB, tagB], ['other', topicA, tagA]]) {
    await as(role, 'insert into topic_subscriptions(user_id, topic_id) values ($1, $2)', [ids[role], topicId]);
    await as(role, 'insert into tag_subscriptions(user_id, tag_id) values ($1, $2)', [ids[role], tagId]);
  }
  await as('user', 'select set_notification_preferences(false, true)');
  const defaults = (await as('user', 'select * from notification_preferences')).rows[0];
  assert.equal(defaults.notify_all_topics, false);
  assert.equal(defaults.notify_all_tags, false);
  await as('member', 'select set_notification_global_preferences(true, null)');
  await as('admin', 'select set_notification_global_preferences(null, true)');
  await as('user', 'select set_notification_global_preferences(true, true)');
  assert.equal((await as('user', 'select * from notification_preferences')).rows[0].comments_enabled, false);
  const create = async (topics, tags) => (await as('user', "select create_post_with_tags('body for notification', $1, $2) as id", [topics, tags])).rows[0].id;
  const recipients = async (postId) => (await db.query('select user_id from notifications where post_id = $1 order by user_id', [postId])).rows.map(row => row.user_id);
  const named = async (role, postId) => (await as(role, 'select * from list_notifications()')).rows.find(row => row.target_url === '/posts/' + postId);

  const existingTopic = await create([topicA], []);
  assert.deepEqual(await recipients(existingTopic), [ids.other, ids.member]);
  const topicC = await topic('C Future Topic'), tagC = await tag('C Future Tag');
  assert.deepEqual(await recipients(await create([topicC], [])), [ids.member]);
  assert.deepEqual(await recipients(await create([], [tagA])), [ids.other, ids.admin]);
  assert.deepEqual(await recipients(await create([], [tagC])), [ids.admin]);
  assert.deepEqual(await recipients(await create([], [])), []);
  await as('member', 'select set_notification_global_preferences(null, true)');
  const both = await create([topicB, topicA], [tagB, tagA]);
  assert.deepEqual(await recipients(both), [ids.other, ids.member, ids.admin]);
  assert.equal((await named('member', both)).context_name, 'A Topic');
  const dbNotificationId = (await named('member', both)).id;
  assert.equal((await named('admin', both)).context_name, 'A Tag');
  // Renaming another related Topic must not change the captured classification identity.
  await as('admin', "select update_topic_content($1, '0 renamed B', null)", [topicB]);
  assert.equal((await named('member', both)).context_name, 'A Topic');
  await as('member', 'select set_notification_global_preferences(false, false)');
  assert.equal((await as('member', 'select * from topic_subscriptions')).rows.length, 1);
  assert.equal((await as('member', 'select * from tag_subscriptions')).rows.length, 1);
  assert.equal((await recipients(await create([topicC], []))).includes(ids.member), false);
  assert((await recipients(await create([topicB], []))).includes(ids.member));
  assert((await recipients(await create([], [tagB]))).includes(ids.member));
  const beforeEdit = (await recipients(existingTopic)).length;
  await as('member', 'select set_post_topics($1, $2)', [existingTopic, [topicC]]);
  await as('member', 'select set_post_tags($1, $2)', [existingTopic, [tagC]]);
  assert.equal((await recipients(existingTopic)).length, beforeEdit);

  const countBefore = (await db.query('select count(*)::int as n from notifications')).rows[0].n;
  await as('admin', 'select soft_delete_topic($1)', [topicC]);
  await as('admin', 'update tags set is_active = false where id = $1', [tagC]);
  // Trusted fixture models unavailable classifications retained in the same creation transaction.
  await db.exec('begin');
  const unavailable = (await db.query("insert into posts(author_id, body) values ($1, 'inactive classifications') returning id", [ids.user])).rows[0].id;
  await db.query('insert into post_topics(post_id, topic_id) values ($1, $2)', [unavailable, topicC]);
  await db.query('insert into post_tags(post_id, tag_id, slot) values ($1, $2, 1)', [unavailable, tagC]);
  await db.exec('commit');
  assert.deepEqual(await recipients(unavailable), []);
  assert.equal((await db.query('select count(*)::int as n from notifications')).rows[0].n, countBefore);
  await as('admin', "select set_post_hidden($1, 'test')", [both]);
  const masked = (await as('member', 'select * from list_notifications()')).rows.find(row => row.id === (dbNotificationId));
  assert.equal(masked.context_name, null);
  assert.equal(masked.excerpt, null);
  assert.equal(masked.target_url, null);
  await as('admin', 'select clear_post_hidden($1)', [both]);
  await as('admin', 'select soft_delete_topic($1)', [topicA]);
  assert.equal((await named('member', both)).context_name, null);
  assert.equal((await named('member', both)).excerpt, 'body for notification');
  assert.equal((await as('other', 'update notification_preferences set notify_all_topics = true where user_id = $1 returning user_id', [ids.member])).rows.length, 0);
  assert.equal((await as('admin', 'select * from notification_preferences where user_id = $1', [ids.member])).rows.length, 0);
  await assert.rejects(as('anon', 'select set_notification_global_preferences(true, true)'), /permission denied/);
  assert.equal((await db.query('select count(*)::int as n from topic_subscriptions')).rows[0].n, 2);
  assert.equal((await db.query('select count(*)::int as n from tag_subscriptions')).rows[0].n, 2);
});

test('Post importance is moderator-only and sends opt-in notices once per transition', { skip: !PGlite }, async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await bootstrap(db, read('supabase/schema.sql').split('-- Post importance')[0]);
  await db.query('insert into notification_preferences(user_id, comments_enabled, replies_enabled) values ($1, false, false)', [ids.user]);
  await db.exec(read('supabase/migrations/20261208_post_importance.sql'));
  async function as(role, sql, params = []) {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids[role] ?? '']);
    await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated');
    try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
  }
  const settings = (await as('user', 'select * from notification_preferences')).rows[0];
  assert.equal(settings.important_notices_enabled, true);
  assert.equal(settings.comments_enabled, false);
  assert.equal(settings.replies_enabled, false);
  await as('other', 'select set_important_notice_preference(false)');
  const otherSettings = (await as('other', 'select * from notification_preferences')).rows[0];
  assert.equal(otherSettings.comments_enabled, true);
  assert.equal(otherSettings.replies_enabled, true);
  await as('other', 'select set_notification_global_preferences(true, true)');
  await as('other', 'select set_important_notice_preference(true)');
  assert.equal((await as('other', 'select * from notification_preferences')).rows[0].notify_all_topics, true);
  await as('other', 'select set_important_notice_preference(false)');
  assert.equal((await as('user', 'update notification_preferences set important_notices_enabled = true where user_id = $1 returning user_id', [ids.other])).rows.length, 0);
  await assert.rejects(as('anon', 'select set_important_notice_preference(true)'), /permission denied/);

  const topic = (await db.query("insert into topics(title, author_id) values ('importance topic', $1) returning id", [ids.user])).rows[0].id;
  const tag = (await db.query("insert into tags(name) values ('importance tag') returning id")).rows[0].id;
  const post = (await as('user', "select create_post_with_tags('importance body', $1, $2) as id", [[topic], [tag]])).rows[0].id;
  const before = (await db.query('select * from posts where id = $1', [post])).rows[0];
  const activity = (await db.query('select last_activity_at from topics where id = $1', [topic])).rows[0].last_activity_at;
  assert.equal(before.importance, 'normal');
  await assert.rejects(as('user', "select set_post_importance($1, 'important')", [post]), /not authorized/);
  await assert.rejects(as('anon', "select set_post_importance($1, 'important')", [post]), /permission denied/);
  await as('member', "select set_post_importance($1, 'important')", [post]);
  const after = (await db.query('select * from posts where id = $1', [post])).rows[0];
  assert.deepEqual({ ...after, importance: 'normal' }, before);
  assert.equal((await as('user', 'select get_post_for_display($1) as post', [post])).rows[0].post.importance, 'important');
  assert.equal((await as('user', 'select get_topic_posts_for_display($1) as posts', [topic])).rows[0].posts[0].importance, 'important');
  assert.deepEqual((await db.query('select topic_id from post_topics where post_id = $1', [post])).rows, [{ topic_id: topic }]);
  assert.deepEqual((await db.query('select tag_id from post_tags where post_id = $1', [post])).rows, [{ tag_id: tag }]);
  assert.deepEqual((await db.query('select last_activity_at from topics where id = $1', [topic])).rows[0].last_activity_at, activity);
  assert.equal((await db.query('select id from post_revisions where post_id = $1', [post])).rows.length, 0);
  const noticeRows = (await db.query("select user_id from notifications where post_id = $1 and kind = 'importance' order by user_id", [post])).rows;
  assert.deepEqual(noticeRows.map(row => row.user_id), [ids.user, ids.admin]);
  assert.equal((await as('user', 'select * from list_notifications()')).rows.find(row => row.kind === 'importance').target_url, '/posts/' + post);
  await assert.rejects(as('user', 'select * from post_importance_events'), /permission denied/);
  await assert.rejects(as('user', 'insert into post_importance_events(post_id, actor_id) values ($1, $2)', [post, ids.user]), /permission denied/);
  await as('member', "select set_post_importance($1, 'important')", [post]);
  assert.equal((await db.query('select id from post_importance_events')).rows.length, 1);
  await as('admin', "select set_post_importance($1, 'normal')", [post]);
  assert.equal((await db.query('select id from post_importance_events')).rows.length, 1);
  await as('admin', "select set_post_importance($1, 'important')", [post]);
  assert.equal((await db.query('select id from post_importance_events')).rows.length, 2);
  assert.equal((await db.query("select id from notifications where post_id = $1 and kind = 'post'", [post])).rows.length, 1);
  await assert.rejects(as('member', "select set_post_importance($1, 'urgent')", [post]), /invalid importance/);
  await as('admin', "select set_post_importance($1, 'normal')", [post]);
  const eventsBeforeFailure = (await db.query('select id from post_importance_events')).rows.length;
  await db.exec("alter table notifications add constraint reject_importance_fixture check (kind <> 'importance') not valid");
  await assert.rejects(as('member', "select set_post_importance($1, 'important')", [post]), { code: '23514' });
  assert.equal((await db.query('select importance from posts where id = $1', [post])).rows[0].importance, 'normal');
  assert.equal((await db.query('select id from post_importance_events')).rows.length, eventsBeforeFailure);
  await db.exec('alter table notifications drop constraint reject_importance_fixture');
  await as('member', "select set_post_importance($1, 'important')", [post]);
  // Even an accidentally broad owner UPDATE policy/grant cannot bypass the trigger.
  await db.exec('create policy importance_guard_fixture on posts for update to authenticated using (author_id = auth.uid()) with check (author_id = auth.uid()); grant update on posts to authenticated;');
  await assert.rejects(as('user', "update posts set importance = 'normal' where id = $1", [post]), /not authorized/);
  await db.exec('drop policy importance_guard_fixture on posts;');
  await db.exec('create policy importance_insert_fixture on posts for insert to authenticated with check (author_id = auth.uid());');
  await assert.rejects(as('user', "insert into posts(author_id, body, importance) values ($1, 'spoof', 'important')", [ids.user]), /not authorized/);
  await db.exec('drop policy importance_insert_fixture on posts;');
  await as('admin', "select set_post_hidden($1, 'test')", [post]);
  await assert.rejects(as('member', "select set_post_importance($1, 'normal')", [post]), /post not available/);
  const hidden = (await as('user', 'select get_post_for_display($1) as post', [post])).rows[0].post;
  assert.equal(hidden.importance, 'normal');
  const hiddenNotice = (await as('user', 'select * from list_notifications()')).rows.find(row => row.kind === 'importance');
  assert.equal(hiddenNotice.excerpt, null);
  assert.equal(hiddenNotice.target_url, null);
  await as('admin', 'select clear_post_hidden($1)', [post]);
  await as('user', 'select soft_delete_post($1)', [post]);
  await assert.rejects(as('admin', "select set_post_importance($1, 'normal')", [post]), /post not available/);
});

test('Admin broadcasts are atomic, idempotent, delivered to the send-time membership, and private', { skip: !PGlite }, async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await bootstrap(db, read('supabase/schema.sql').split('-- Admin broadcast notifications')[0]);
  await db.exec(read('supabase/migrations/20261208_admin_broadcast_notifications.sql'));
  const people = { ...ids, fresh: '10000000-0000-0000-0000-000000000005' };
  async function as(role, sql, params = []) {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [people[role] ?? '']);
    await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated');
    try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
  }
  const requestId = (await db.query('select gen_random_uuid() as id')).rows[0].id;
  const send = 'select * from send_broadcast($1, $2, $3)';
  for (const role of ['user', 'member']) await assert.rejects(as(role, send, [requestId, 'Notice', 'Body']), /not authorized/);
  await assert.rejects(as('anon', send, [requestId, 'Notice', 'Body']), /permission denied/);
  for (const role of ['user', 'other', 'member', 'admin']) {
    await as(role, 'select set_notification_preferences(false, false)');
    await as(role, 'select set_notification_global_preferences(false, false)');
    await as(role, 'select set_important_notice_preference(false)');
  }
  await assert.rejects(as('admin', send, [requestId, '   ', 'Body']), /invalid broadcast/);
  await assert.rejects(as('admin', send, [requestId, String.fromCharCode(10), 'Body']), /invalid broadcast/);
  await assert.rejects(as('admin', send, [requestId, 'x'.repeat(121), 'Body']), /invalid broadcast/);
  await assert.rejects(as('admin', send, [requestId, 'Notice', 'x'.repeat(10001)]), /invalid broadcast/);
  const sent = (await as('admin', send, [requestId, ' Notice ', 'Body with https://example.com'])).rows[0];
  assert.equal(Number(sent.recipient_count), 4);
  assert.equal((await db.query('select id from broadcast_messages')).rows.length, 1);
  assert.equal((await db.query("select id from notifications where kind = 'broadcast'")).rows.length, 4);
  for (const role of ['user', 'other', 'member', 'admin']) {
    const notice = (await as(role, 'select * from list_notifications()')).rows[0];
    assert.equal(notice.kind, 'broadcast');
    assert.equal(notice.context_name, 'Notice');
    assert.equal(notice.excerpt, 'Body with https://example.com');
    assert.equal(notice.target_url, '/notifications/broadcasts/' + sent.id);
    assert.equal((await as(role, 'select body from broadcast_messages where id = $1', [sent.id])).rows[0].body, 'Body with https://example.com');
    assert.equal(Number((await as(role, 'select get_unread_notification_count() as n')).rows[0].n), 1);
  }
  const userReceipt = (await as('user', "select id from notifications where kind = 'broadcast'")).rows[0].id;
  await as('member', 'select mark_notification_read($1)', [userReceipt]);
  assert.equal(Number((await as('user', 'select get_unread_notification_count() as n')).rows[0].n), 1);
  await as('user', 'select mark_notification_read($1)', [userReceipt]);
  assert.equal(Number((await as('user', 'select get_unread_notification_count() as n')).rows[0].n), 0);
  assert.equal(Number((await as('member', 'select get_unread_notification_count() as n')).rows[0].n), 1);
  assert.equal((await as('admin', send, [requestId, 'Notice', 'Body with https://example.com'])).rows[0].id, sent.id);
  assert.equal((await db.query("select id from notifications where kind = 'broadcast'")).rows.length, 4);
  await assert.rejects(as('admin', send, [requestId, 'Different title', 'Body']), /cannot be reused/);
  await assert.rejects(as('user', "insert into broadcast_messages(request_id, title, body) values ($1, 'x', 'y')", [requestId]), /permission denied/);
  await assert.rejects(as('member', "update broadcast_messages set body = 'changed' where id = $1", [sent.id]), /permission denied/);
  await assert.rejects(as('admin', 'delete from broadcast_messages where id = $1', [sent.id]), /permission denied/);

  await db.query("insert into auth.users(id, raw_user_meta_data) values ($1, '{\"display_name\":\"fresh\"}')", [people.fresh]);
  assert.equal((await as('fresh', 'select * from list_notifications()')).rows.length, 0);
  assert.equal((await as('fresh', 'select * from broadcast_messages where id = $1', [sent.id])).rows.length, 0);
  assert.equal(Number((await as('admin', send, [requestId, 'Notice', 'Body with https://example.com'])).rows[0].recipient_count), 4);
  assert.equal((await as('fresh', 'select * from notifications')).rows.length, 0);

  const failedId = (await db.query('select gen_random_uuid() as id')).rows[0].id;
  await db.exec("alter table notifications add constraint reject_broadcast_fixture check (kind <> 'broadcast') not valid");
  await assert.rejects(as('admin', send, [failedId, 'Rollback', 'All or nothing']), { code: '23514' });
  assert.equal((await db.query('select * from broadcast_messages where request_id = $1', [failedId])).rows.length, 0);
  assert.equal((await db.query("select id from notifications where kind = 'broadcast'")).rows.length, 4);
  await db.exec('alter table notifications drop constraint reject_broadcast_fixture');
  const second = (await as('admin', send, [failedId, 'Rollback', 'All or nothing'])).rows[0];
  assert.equal(Number(second.recipient_count), 5);
  assert.equal((await as('fresh', 'select * from broadcast_messages')).rows.length, 1);
  assert.equal((await as('admin', 'select * from broadcast_messages')).rows.length, 2);
  assert.equal((await db.query("select id from notifications where kind = 'broadcast'")).rows.length, 9);

  const post = (await as('user', "select create_post('unrelated post', '{}') as id")).rows[0].id;
  await as('member', "select set_post_importance($1, 'important')", [post]);
  assert.equal((await db.query('select id from broadcast_messages')).rows.length, 2);
  assert.equal((await db.query("select id from notifications where kind = 'broadcast'")).rows.length, 9);
});
