-- Migration 27: each campus can say when the afternoon half of the day starts.
-- Used for people on approved morning half-day leave: they are on time if they arrive by this time (plus the usual grace).
-- Empty = the middle of the shift. Apply to the TEST Supabase project first. Idempotent: safe to run twice.

begin;

alter table campuses add column if not exists afternoon_start time;

commit;
