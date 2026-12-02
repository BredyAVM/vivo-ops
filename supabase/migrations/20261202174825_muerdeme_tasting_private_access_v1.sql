-- All reads use the bounded, role-aware balance RPC. No direct table access is
-- needed, including GraphQL schema discovery. Keep RLS as defense in depth.
revoke select on app_private.muerdeme_tasting_uses from authenticated;
