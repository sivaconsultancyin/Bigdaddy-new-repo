-- App user IDs are application-generated strings, not necessarily Supabase auth UUIDs.
-- Keep the audit columns nullable and let the football API store NULL for non-UUID actors.
alter table public.football_matches
  alter column created_by drop not null,
  alter column updated_by drop not null;
