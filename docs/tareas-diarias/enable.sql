-- Separate authorized operation only. Never run as part of the install.
begin;
set local lock_timeout = '2s';
insert into app_private.daily_tasks_enabled_v1(enabled) values(true) on conflict do nothing;
commit;
