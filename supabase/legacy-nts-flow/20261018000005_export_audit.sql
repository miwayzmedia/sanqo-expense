-- =============================================================================
-- NTS Flow — 0005 Export auditing
-- Language: PostgreSQL
-- Every report export and evidence package is recorded in the audit trail.
-- =============================================================================
create or replace function public.log_export(p_kind text, p_details jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles;
begin
  v_me := app.require_permission('reports.export');
  insert into public.audit_logs (organisation_id, actor_id, event, entity_type, entity_id, after_data)
  values (v_me.organisation_id, v_me.id, 'export.' || left(regexp_replace(coalesce(p_kind, 'unknown'), '[^a-z_]', '', 'g'), 40),
          'exports', null, p_details);
end $$;

revoke execute on function public.log_export(text, jsonb) from public, anon;
grant execute on function public.log_export(text, jsonb) to authenticated;
