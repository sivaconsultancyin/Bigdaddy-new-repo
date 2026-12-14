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
