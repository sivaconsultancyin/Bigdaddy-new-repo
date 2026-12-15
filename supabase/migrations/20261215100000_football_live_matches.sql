-- Football live score module. Separate from cricket tables and wallet.
create table if not exists public.football_matches (
  id uuid primary key,
  team_a text not null check (char_length(team_a) between 1 and 80),
  team_b text not null check (char_length(team_b) between 1 and 80),
  match_date date not null,
  start_time time not null,
  duration_minutes integer not null check (duration_minutes in (45,60,90,120)),
  status text not null default 'UPCOMING' check (status in ('UPCOMING','LIVE','COMPLETED')),
  team_a_score integer not null default 0 check (team_a_score >= 0),
  team_b_score integer not null default 0 check (team_b_score >= 0),
  result text,
  created_by uuid not null,
  updated_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (lower(team_a) <> lower(team_b))
);
create index if not exists football_matches_schedule_idx on public.football_matches(match_date,start_time);
create index if not exists football_matches_status_idx on public.football_matches(status,updated_at desc);
alter table public.football_matches enable row level security;
drop policy if exists football_matches_service_role_only on public.football_matches;
create policy football_matches_service_role_only on public.football_matches
  for all to service_role using (true) with check (true);

-- Atomic score increment prevents simultaneous goal updates from overwriting one another.
create or replace function public.football_record_goal(p_match_id uuid,p_team text,p_actor_id uuid)
returns setof public.football_matches
language plpgsql
security definer
set search_path=public
as $$
begin
  if upper(p_team) not in ('A','B') then raise exception 'INVALID_GOAL_TEAM'; end if;
  return query
    update public.football_matches
       set team_a_score=case when upper(p_team)='A' then team_a_score+1 else team_a_score end,
           team_b_score=case when upper(p_team)='B' then team_b_score+1 else team_b_score end,
           status='LIVE',updated_by=p_actor_id,updated_at=now()
     where id=p_match_id and status in ('UPCOMING','LIVE')
     returning *;
  if not found then raise exception 'FOOTBALL_MATCH_NOT_FOUND_OR_INACTIVE'; end if;
end;
$$;
revoke all on function public.football_record_goal(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.football_record_goal(uuid,text,uuid) to service_role;
