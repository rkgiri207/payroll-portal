-- ROLLBACK for 202611260011_leave_11_year_end.sql
-- Drops the closure records table. The ledger entries a closing posted (encashments, lapses, carry
-- forwards) are ordinary ledger rows and are NOT removed here: the ledger is append-only. If a closing
-- was a mistake, correct it with new ADJUSTMENT entries instead.
-- Do not run without explicit approval.

begin;

drop table if exists leave_year_closures;

commit;
