-- Stop new writes only. Preserve activation marker, audit trail and all existing objections.
update app_private.crm_preference_switch_v1 set enabled=false where enabled;
