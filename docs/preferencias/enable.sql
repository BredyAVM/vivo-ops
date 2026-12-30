-- Separate step after all selectors, contact guards and consumers have been verified.
insert into app_private.crm_preference_switch_v1(singleton,enabled,activated_at)
 values(true,true,clock_timestamp()) on conflict(singleton) do update set enabled=true;
