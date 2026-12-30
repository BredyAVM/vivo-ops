-- Owner-only functional rollback. Keep all cuts, revisions, exclusions and audit data.
begin;
set local lock_timeout='2s';
delete from app_private.crm_group_switch_v1 where enabled;
commit;
