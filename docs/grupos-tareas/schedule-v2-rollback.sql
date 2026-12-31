-- Functional rollback. Keep the v1 writer aware of earlier per-date commitments.
-- The service can revert to its previous application build. Do not drop calendars,
-- edit existing schedules or replace any B6 writer with an older copy.
begin;
set local lock_timeout='2s';
revoke all on function public.crm_b6_schedule_v2(uuid,int,date,int,boolean,boolean,jsonb,jsonb),
 app_private.crm_b6_schedule_v2(uuid,int,date,int,boolean,boolean,jsonb,jsonb)
 from public,anon,authenticated,service_role;
commit;
