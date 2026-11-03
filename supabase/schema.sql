-- ═══════════════ ORBIT 클라우드 (Supabase) ═══════════════
-- 대시보드 SQL Editor 에 통째로 붙여 실행하면 된다(여러 번 실행해도 안전).
-- 앱(js/cloud.js)은 기기에 먼저 저장하고, 로그인돼 있으면 바뀐 행성·할 일만 이 표들에 올린다.
-- 각 줄은 「누가 마지막에 바꿨나」(updated_at, 기기 시각 ms)로 합치고, 지운 것은 deleted = true 로 남겨 다른 기기에도 지운다.

-- ── 행성 · 할 일 ──
create table if not exists public.planets (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id         text not null,
  data       jsonb not null default '{}'::jsonb,
  deleted    boolean not null default false,
  updated_at bigint not null,
  server_at  timestamptz not null default now(),
  primary key (user_id, id)
);
create table if not exists public.tasks (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id         text not null,
  data       jsonb not null default '{}'::jsonb,
  deleted    boolean not null default false,
  updated_at bigint not null,
  server_at  timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists planets_pull on public.planets (user_id, server_at);
create index if not exists tasks_pull on public.tasks (user_id, server_at);

-- 받은 시각을 서버가 찍고(기기는 이 시각 뒤로 바뀐 것만 내려받음), 더 오래된 수정이 새 수정을 덮지 않게 한다
create or replace function public.orbit_stamp() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then return null; end if;
  new.server_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists planets_stamp on public.planets;
create trigger planets_stamp before insert or update on public.planets for each row execute function public.orbit_stamp();
drop trigger if exists tasks_stamp on public.tasks;
create trigger tasks_stamp before insert or update on public.tasks for each row execute function public.orbit_stamp();

-- ── 프로필: 가입하면 자동으로 한 줄. 마지막 접속 · 기기 종류 ──
create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  email        text,
  provider     text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz,
  platform     text
);
create or replace function public.orbit_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, provider, created_at)
  values (new.id, new.email, coalesce(new.raw_app_meta_data ->> 'provider', 'email'), new.created_at)
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists orbit_on_signup on auth.users;
create trigger orbit_on_signup after insert on auth.users for each row execute function public.orbit_new_user();

-- ── 하루 이용 기록: 앱 열기 · 추가 · 완료 · 집중 시작 · 집중 시간 (할 일 내용은 담지 않음) ──
create table if not exists public.daily_activity (
  user_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  day       date not null,
  opens     int not null default 0,
  added     int not null default 0,
  done      int not null default 0,
  started   int not null default 0,
  focus_sec int not null default 0,
  platform  text,
  primary key (user_id, day)
);
create or replace function public.orbit_track(p_day date, p_opens int, p_added int, p_done int, p_started int, p_focus int, p_platform text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  insert into public.daily_activity (user_id, day, opens, added, done, started, focus_sec, platform)
  values (auth.uid(), p_day, greatest(p_opens, 0), greatest(p_added, 0), greatest(p_done, 0), greatest(p_started, 0), greatest(p_focus, 0), p_platform)
  on conflict (user_id, day) do update set
    opens = daily_activity.opens + excluded.opens, added = daily_activity.added + excluded.added,
    done = daily_activity.done + excluded.done, started = daily_activity.started + excluded.started,
    focus_sec = greatest(daily_activity.focus_sec, excluded.focus_sec), platform = coalesce(excluded.platform, daily_activity.platform);
  update public.profiles set last_seen_at = now(), platform = coalesce(p_platform, platform) where id = auth.uid();
end $$;

-- ── 계정 삭제(앱 안에서). 행성 · 할 일 · 기록은 연쇄로 함께 지워진다 ──
create or replace function public.orbit_delete_account() returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from auth.users where id = auth.uid();
end $$;

-- ── 행 단위 보안: 자기 것만 읽고 쓴다 ──
alter table public.planets enable row level security;
alter table public.tasks enable row level security;
alter table public.profiles enable row level security;
alter table public.daily_activity enable row level security;
drop policy if exists "own planets" on public.planets;
create policy "own planets" on public.planets for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "own tasks" on public.tasks;
create policy "own tasks" on public.tasks for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles for select to authenticated using (id = (select auth.uid()));
drop policy if exists "own activity" on public.daily_activity;
create policy "own activity" on public.daily_activity for select to authenticated using (user_id = (select auth.uid()));

revoke all on function public.orbit_track(date, int, int, int, int, int, text) from public, anon;
grant execute on function public.orbit_track(date, int, int, int, int, int, text) to authenticated;
revoke all on function public.orbit_delete_account() from public, anon;
grant execute on function public.orbit_delete_account() to authenticated;
revoke all on function public.orbit_new_user() from public, anon, authenticated;

-- 다른 기기에서 바꾸면 바로 알 수 있게(실시간)
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'tasks') then
    alter publication supabase_realtime add table public.tasks;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'planets') then
    alter publication supabase_realtime add table public.planets;
  end if;
end $$;

-- ═══════════════ 운영자용 통계 (analytics 스키마: 앱에서는 못 보고 대시보드에서만) ═══════════════
-- 대시보드 → Table Editor 에서 스키마를 analytics 로 바꾸거나, SQL Editor 에서 select * from analytics.users; 처럼 본다.
create schema if not exists analytics;
revoke all on schema analytics from public, anon, authenticated;

-- 가입자 한 명당 한 줄: 가입일 · 가입 방법 · 마지막 접속 · 할 일 수 · 상태(활성 / 뜸함 / 이탈)
create or replace view analytics.users as
select u.id, u.email, coalesce(u.raw_app_meta_data ->> 'provider', 'email') as provider,
       u.created_at as signed_up, greatest(u.last_sign_in_at, p.last_seen_at) as last_seen, p.platform,
       (select count(*) from public.tasks t where t.user_id = u.id and not t.deleted) as tasks,
       (select count(*) from public.tasks t where t.user_id = u.id and not t.deleted and t.data ->> 'status' = 'done') as done,
       (select count(distinct a.day) from public.daily_activity a where a.user_id = u.id) as active_days,
       case when greatest(u.last_sign_in_at, p.last_seen_at) >= now() - interval '7 days' then '활성'
            when greatest(u.last_sign_in_at, p.last_seen_at) >= now() - interval '30 days' then '뜸함'
            else '이탈' end as status
from auth.users u left join public.profiles p on p.id = u.id
order by u.created_at desc;

-- 날짜별 가입자 수
create or replace view analytics.signups_daily as
select (created_at at time zone 'Asia/Seoul')::date as day, count(*) as signups,
       count(*) filter (where coalesce(raw_app_meta_data ->> 'provider', 'email') = 'email') as email,
       count(*) filter (where raw_app_meta_data ->> 'provider' = 'google') as google,
       count(*) filter (where raw_app_meta_data ->> 'provider' = 'kakao') as kakao,
       count(*) filter (where raw_app_meta_data ->> 'provider' = 'apple') as apple
from auth.users group by 1 order by 1 desc;

-- 날짜별 사용: 쓴 사람(DAU) · 추가 · 완료 · 집중 시간
create or replace view analytics.daily as
select day, count(distinct user_id) as active_users, sum(opens) as opens, sum(added) as added, sum(done) as done,
       sum(started) as focus_started, round(sum(focus_sec) / 3600.0, 1) as focus_hours
from public.daily_activity group by day order by day desc;

-- 주별 잔존율: 가입한 주(코호트)마다, N주 뒤에도 쓴 사람 비율
create or replace view analytics.retention_weekly as
with c as (select id, date_trunc('week', created_at at time zone 'Asia/Seoul')::date as cohort from auth.users),
     a as (select distinct user_id, date_trunc('week', day)::date as wk from public.daily_activity)
select c.cohort, count(distinct c.id) as users,
       round(100.0 * count(distinct a.user_id) filter (where a.wk = c.cohort + 7) / nullif(count(distinct c.id), 0), 1) as week1_pct,
       round(100.0 * count(distinct a.user_id) filter (where a.wk = c.cohort + 14) / nullif(count(distinct c.id), 0), 1) as week2_pct,
       round(100.0 * count(distinct a.user_id) filter (where a.wk = c.cohort + 28) / nullif(count(distinct c.id), 0), 1) as week4_pct
from c left join a on a.user_id = c.id
group by c.cohort order by c.cohort desc;

-- 한눈에: 전체 가입자 · 최근 7일 활성 · 이탈(30일 넘게 안 옴)
create or replace view analytics.summary as
select (select count(*) from auth.users) as users,
       (select count(*) from analytics.users where status = '활성') as active_7d,
       (select count(*) from analytics.users where status = '뜸함') as idle_7_30d,
       (select count(*) from analytics.users where status = '이탈') as churned_30d,
       (select count(*) from auth.users where created_at >= now() - interval '7 days') as new_7d;
