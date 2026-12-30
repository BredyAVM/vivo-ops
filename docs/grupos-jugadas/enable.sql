-- Owner only, after reviewing preflight, grants and the version of the Next server.
-- Enabling the designer cannot publish a play.
begin;
set local lock_timeout='2s';
insert into app_private.crm_group_switch_v1(enabled) values(true) on conflict do nothing;
commit;
