-- Functional rollback. Stop both reads and writes; leave history intact.
begin;
set local lock_timeout = '2s';
delete from app_private.daily_tasks_enabled_v1 where enabled;
commit;
