-- Roll back migration 21. Removes the record of ended and rejoined service; employees stay as they are.
begin;
drop table if exists service_history;
drop table if exists service_end_runs;
commit;
