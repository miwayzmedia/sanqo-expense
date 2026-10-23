-- =============================================================================
-- Sanqo Expense — 0013 Attachments for spending requests (quotes) and subscriptions (contracts)
-- Language: PostgreSQL (plpgsql/sql)
-- Same model as expense receipts: the server issues a one-time signed upload URL for a
-- server-chosen path in the private bucket, validates the bytes, then registers the file
-- through a service-role-only function that re-checks the actor, MFA level and record.
-- =============================================================================

create table public.record_attachments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  spend_request_id uuid,
  vendor_subscription_id uuid,
  uploaded_by uuid not null references public.profiles(id),
  storage_bucket text not null default 'receipts',
  storage_path text not null unique,
  original_filename text not null check (length(original_filename) between 1 and 255),
  mime_type text not null check (mime_type in
    ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf')),
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  page_count integer check (page_count is null or page_count > 0),
  kind text not null default 'supporting' check (kind in ('quote', 'supporting', 'contract', 'invoice', 'other')),
  created_at timestamptz not null default now(),
  unique (id, organisation_id),
  check (num_nonnulls(spend_request_id, vendor_subscription_id) = 1),
  foreign key (spend_request_id, organisation_id) references public.spend_requests(id, organisation_id),
  foreign key (vendor_subscription_id, organisation_id) references public.vendor_subscriptions(id, organisation_id),
  check ((spend_request_id is not null and storage_path like organisation_id::text || '/sr/' || spend_request_id::text || '/%')
      or (vendor_subscription_id is not null and storage_path like organisation_id::text || '/vs/' || vendor_subscription_id::text || '/%'))
);
create index record_attachments_request_idx on public.record_attachments (spend_request_id) where spend_request_id is not null;
create index record_attachments_subscription_idx on public.record_attachments (vendor_subscription_id) where vendor_subscription_id is not null;
create trigger trg_audit_record_attachments after insert or update or delete on public.record_attachments
  for each row execute function app.audit_row();

create or replace function app.record_attachments_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('sanqo.retention_purge', true), '') = 'on' then return old; end if;
  raise exception 'Attachments are permanent once registered' using errcode = 'P0001';
end $$;
create trigger trg_record_attachments_guard before update or delete on public.record_attachments
  for each row execute function app.record_attachments_guard();

-- Can the actor attach to this record right now? Returns the organisation, size limit and path prefix.
create or replace function app.attachment_target(p_actor uuid, p_org uuid, p_aal text, p_type text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_r public.spend_requests; v_s public.vendor_subscriptions; v_max smallint; v_count integer;
begin
  if app.org_access_state(p_org) <> 'full' then
    raise exception 'This workspace is read-only' using errcode = 'P0001';
  end if;
  if p_type = 'spend_request' then
    select * into v_r from public.spend_requests where id = p_id and organisation_id = p_org;
    if v_r.id is null or v_r.requester_id <> p_actor then raise exception 'Spending request not found' using errcode = 'P0002'; end if;
    if not app.user_has_permission(p_actor, p_org, 'spend_requests.create_own', p_aal) then
      raise exception 'Permission denied' using errcode = '42501';
    end if;
    if not app.feature_enabled(p_org, 'spend_requests') then raise exception 'The spend_requests feature is not enabled' using errcode = 'P0001'; end if;
    if v_r.status not in ('draft', 'changes_requested') then
      raise exception 'Files can only be added while the request is being edited' using errcode = 'P0001';
    end if;
    select count(*) into v_count from public.record_attachments where spend_request_id = p_id;
    if v_count >= 10 then raise exception 'A maximum of 10 files can be attached' using errcode = 'P0001'; end if;
  elsif p_type = 'vendor_subscription' then
    select * into v_s from public.vendor_subscriptions where id = p_id and organisation_id = p_org;
    if v_s.id is null then raise exception 'Subscription not found' using errcode = 'P0002'; end if;
    if not app.user_has_permission(p_actor, p_org, 'subscriptions.manage', p_aal) then
      raise exception 'Permission denied (subscriptions.manage). Administrator roles require two-step verification.' using errcode = '42501';
    end if;
    if not app.feature_enabled(p_org, 'subscriptions') then raise exception 'The subscriptions feature is not enabled' using errcode = 'P0001'; end if;
    select count(*) into v_count from public.record_attachments where vendor_subscription_id = p_id;
    if v_count >= 25 then raise exception 'A maximum of 25 files can be attached' using errcode = 'P0001'; end if;
  else
    raise exception 'Unknown record type' using errcode = 'P0001';
  end if;
  select max_upload_mb into v_max from public.organisation_settings where organisation_id = p_org;
  return jsonb_build_object('organisation_id', p_org, 'max_upload_mb', v_max,
    'prefix', p_org::text || '/' || case p_type when 'spend_request' then 'sr' else 'vs' end || '/' || p_id::text || '/');
end $$;

-- Pre-upload check as the signed-in user.
create or replace function public.assert_can_attach(p_type text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_member();
  return app.attachment_target(auth.uid(), v_me.organisation_id, app.jwt_aal(), p_type, p_id);
end $$;

-- Service role only, after the server validated the bytes.
create or replace function public.register_attachment(p_actor uuid, p_aal text, p_org uuid, p_type text, p_id uuid,
  p_storage_path text, p_filename text, p_mime text, p_size bigint, p_sha256 text, p_page_count integer, p_kind text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_t jsonb; v_id uuid;
begin
  v_t := app.attachment_target(p_actor, p_org, coalesce(p_aal, 'aal1'), p_type, p_id);
  if p_storage_path not like (v_t ->> 'prefix') || '%' or p_storage_path like '%..%' then
    raise exception 'Invalid storage path' using errcode = '42501';
  end if;
  if p_size > (v_t ->> 'max_upload_mb')::bigint * 1024 * 1024 then
    raise exception 'File is larger than the % MB limit', v_t ->> 'max_upload_mb' using errcode = 'P0001';
  end if;
  perform set_config('sanqo.actor', p_actor::text, true);
  perform app.audit_context('attachment.uploaded');
  insert into public.record_attachments (organisation_id, spend_request_id, vendor_subscription_id, uploaded_by, storage_path,
    original_filename, mime_type, size_bytes, sha256, page_count, kind)
  values (p_org, case when p_type = 'spend_request' then p_id end, case when p_type = 'vendor_subscription' then p_id end,
          p_actor, p_storage_path, left(p_filename, 255), p_mime, p_size, lower(p_sha256), p_page_count,
          coalesce(nullif(p_kind, ''), case when p_type = 'spend_request' then 'quote' else 'contract' end))
  returning id into v_id;
  if p_type = 'vendor_subscription' then
    perform app.vs_event((select s from public.vendor_subscriptions s where s.id = p_id), 'document_added',
      jsonb_build_object('attachment_id', v_id, 'filename', left(p_filename, 255)));
  end if;
  return v_id;
end $$;

-- Remove a file: request quotes while the request is editable (by the requester); contracts by managers.
-- Returns the storage path so the server can delete the object.
create or replace function public.remove_attachment(p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_a public.record_attachments; v_r public.spend_requests;
begin
  v_me := app.require_member();
  perform app.require_writable(v_me.organisation_id);
  select * into v_a from public.record_attachments where id = p_id and organisation_id = v_me.organisation_id;
  if v_a.id is null then raise exception 'File not found' using errcode = 'P0002'; end if;
  if v_a.spend_request_id is not null then
    select * into v_r from public.spend_requests where id = v_a.spend_request_id for update;
    if v_r.requester_id <> auth.uid() then raise exception 'File not found' using errcode = 'P0002'; end if;
    -- Once a request has been submitted, approvers may have relied on its quotes: they are kept.
    if v_r.status <> 'draft' or v_r.current_round > 0 then
      raise exception 'Files on a request that has been submitted are kept' using errcode = 'P0001';
    end if;
  else
    if not app.has_permission('subscriptions.manage') then raise exception 'File not found' using errcode = 'P0002'; end if;
    perform app.require_feature(v_me.organisation_id, 'subscriptions');
    perform app.vs_event((select s from public.vendor_subscriptions s where s.id = v_a.vendor_subscription_id), 'document_removed',
      jsonb_build_object('filename', v_a.original_filename));
  end if;
  perform app.audit_context('attachment.removed');
  perform set_config('sanqo.retention_purge', 'on', true);
  delete from public.record_attachments where id = v_a.id;
  perform set_config('sanqo.retention_purge', '', true);
  return v_a.storage_path;
end $$;

alter table public.record_attachments enable row level security;
create policy record_attachments_read on public.record_attachments for select to authenticated
  using (organisation_id = (select app.current_org()) and (
           (spend_request_id is not null and exists (select 1 from public.spend_requests r where r.id = spend_request_id))
        or (vendor_subscription_id is not null and exists (select 1 from public.vendor_subscriptions s where s.id = vendor_subscription_id))));

revoke all on public.record_attachments from anon, authenticated;
grant select on public.record_attachments to authenticated;
grant all on public.record_attachments to service_role;
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon, authenticated;
grant execute on function app.current_org(), app.has_permission(text), app.is_platform_admin(), app.my_reports(),
  app.my_delegators(), app.expenses_i_approve(), app.budget_spend(public.budgets), app.jwt_aal(),
  app.requests_i_approve(), app.requests_linked_to_my_approvals(), app.request_usage(uuid),
  app.vs_interval(public.interval_unit, integer), app.vs_per_year(public.interval_unit, integer),
  app.vs_approx_days(public.interval_unit, integer), app.vs_annual_minor(bigint, public.interval_unit, integer),
  app.to_base_now(bigint, text) to authenticated;
grant execute on function public.assert_can_attach(text, uuid), public.remove_attachment(uuid) to authenticated;
revoke execute on function public.register_attachment(uuid, text, uuid, text, uuid, text, text, text, bigint, text, integer, text) from authenticated;
grant execute on function public.register_attachment(uuid, text, uuid, text, uuid, text, text, text, bigint, text, integer, text) to service_role;
grant execute on function public.get_invitation(text) to anon;
grant execute on all functions in schema app to service_role;
