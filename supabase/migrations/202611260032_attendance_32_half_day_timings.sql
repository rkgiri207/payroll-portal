-- Migration 32: half-day timings. A half-day entry is an ordinary campus shift with an end date, marked here so the screens can label it
-- and leave can refuse half-day leave (morning / afternoon) on that date.
-- Apply to the TEST Supabase project first. Idempotent: safe to run twice. Nothing changes until the Director adds half-day timings.

begin;

alter table campus_shifts add column if not exists is_half_day boolean not null default false;

commit;
