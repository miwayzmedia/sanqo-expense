-- =============================================================================
-- Sanqo Expense — 0008 Platform console, billing (Stripe), notification outbox,
-- distributed rate limiting, trials, retention, storage and grants.
-- Language: PostgreSQL (plpgsql/sql)
-- =============================================================================

alter table public.subscriptions
  add column trial_reminder_sent_at timestamptz,
  add column trial_expired_notified_at timestamptz;

-- -----------------------------------------------------------------------------
-- Platform Super Admin boundary. These functions return tenant METADATA only
-- (names, plan, status, counts) — never expenses, receipts or amounts.
-- -----------------------------------------------------------------------------
create or replace function app.platform_audit(p_event text, p_org uuid, p_target text, p_reason text, p_details jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.platform_audit_events (actor_id, event, organisation_id, target, reason, details)
  values (auth.uid(), p_event, p_org, p_target, p_reason, p_details);
  -- Mirror into the tenant's own audit trail so the company can see what Sanqo changed.
  if p_org is not null then
    perform set_config('sanqo.platform_actor', 'on', true);
    perform app.write_audit(p_org, 'platform.' || p_event, 'platform', p_target, p_reason, null, p_details);
    perform set_config('sanqo.platform_actor', '', true);
  end if;
end $$;

create or replace function app.require_reason(p_reason text) returns void
language plpgsql immutable as $$
begin
  if length(trim(coalesce(p_reason, ''))) < 5 then
    raise exception 'Please record a reason (at least 5 characters)' using errcode = 'P0001';
  end if;
end $$;

create or replace function public.platform_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  return jsonb_build_object(
    'organisations', (select count(*) from public.organisations),
    'active_organisations', (select count(*) from public.organisations where status = 'active'),
    'suspended_organisations', (select count(*) from public.organisations where status <> 'active'),
    'signups_30d', (select count(*) from public.organisations where created_at > now() - interval '30 days'),
    'members', (select count(*) from public.memberships where status = 'active'),
    'by_subscription_status', coalesce((select jsonb_object_agg(status, n) from (
        select status::text, count(*) n from public.subscriptions group by 1) x), '{}'),
    'by_plan', coalesce((select jsonb_object_agg(plan_code, n) from (
        select plan_code, count(*) n from public.subscriptions group by 1) x), '{}'),
    'trials_ending_7d', (select count(*) from public.subscriptions where status = 'trialing'
                          and trial_ends_at between now() and now() + interval '7 days'),
    'failed_webhooks', (select count(*) from public.stripe_events where status = 'failed'),
    'dead_deliveries', (select count(*) from public.notification_deliveries where status = 'dead'));
end $$;

create or replace function public.platform_list_organisations(p_search text default null, p_limit integer default 50,
  p_offset integer default 0) returns table (id uuid, name text, slug text, industry text, country_code char(2),
  status public.organisation_status, created_at timestamptz, plan_code text, subscription_status public.subscription_status,
  trial_ends_at timestamptz, access_state text, member_count bigint, expense_count bigint, total_count bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  return query
    select o.id, o.name, o.slug, o.industry, o.country_code, o.status, o.created_at, s.plan_code, s.status, s.trial_ends_at,
           app.org_access_state(o.id),
           (select count(*) from public.memberships m where m.organisation_id = o.id and m.status = 'active'),
           (select count(*) from public.expenses e where e.organisation_id = o.id),
           count(*) over ()
      from public.organisations o left join public.subscriptions s on s.organisation_id = o.id
     where p_search is null or o.name ilike '%' || p_search || '%' or o.slug ilike '%' || p_search || '%'
     order by o.created_at desc
     limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0);
end $$;

create or replace function public.platform_get_organisation(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  perform app.require_platform_admin();
  select jsonb_build_object(
    'organisation', jsonb_build_object('id', o.id, 'name', o.name, 'slug', o.slug, 'industry', o.industry,
       'country_code', o.country_code, 'status', o.status, 'status_reason', o.status_reason, 'created_at', o.created_at),
    'settings', jsonb_build_object('base_currency', st.base_currency, 'timezone', st.timezone),
    'subscription', to_jsonb(s) - 'last_stripe_event_at',
    'access_state', app.org_access_state(o.id),
    'member_count', (select count(*) from public.memberships m where m.organisation_id = o.id and m.status = 'active'),
    'expense_count', (select count(*) from public.expenses e where e.organisation_id = o.id),
    'admins', coalesce((select jsonb_agg(jsonb_build_object('name', p.full_name, 'email', p.email))
        from public.member_roles mr join public.roles r on r.id = mr.role_id and r.code = 'company_admin'
        join public.memberships m on m.user_id = mr.user_id and m.organisation_id = mr.organisation_id and m.status = 'active'
        join public.profiles p on p.id = mr.user_id where mr.organisation_id = o.id), '[]'),
    'features', (select jsonb_agg(jsonb_build_object('code', f.code, 'name', f.name, 'is_core', f.is_core,
        'platform_enabled', f.platform_enabled, 'entitled', app.feature_entitled(o.id, f.code),
        'override', (select jsonb_build_object('mode', e.mode, 'reason', e.reason, 'expires_at', e.expires_at)
                       from public.organisation_entitlements e where e.organisation_id = o.id and e.feature_code = f.code),
        'tenant_enabled', (select ofs.enabled from public.organisation_feature_settings ofs
                            where ofs.organisation_id = o.id and ofs.feature_code = f.code),
        'effective', app.feature_enabled(o.id, f.code)) order by f.sort_order) from public.features f),
    'usage', coalesce((select jsonb_agg(jsonb_build_object('metric', u.metric, 'period_start', u.period_start, 'used', u.used))
        from public.usage_counters u where u.organisation_id = o.id and u.period_start > now() - interval '6 months'), '[]'))
  into v
  from public.organisations o
  join public.organisation_settings st on st.organisation_id = o.id
  left join public.subscriptions s on s.organisation_id = o.id
  where o.id = p_org;
  if v is null then raise exception 'Organisation not found' using errcode = 'P0002'; end if;
  perform app.platform_audit('organisation.viewed', p_org, p_org::text, null, null);
  return v;
end $$;

create or replace function public.platform_set_organisation_status(p_org uuid, p_status public.organisation_status,
  p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  perform app.require_reason(p_reason);
  update public.organisations set status = p_status, status_reason = trim(p_reason) where id = p_org;
  if not found then raise exception 'Organisation not found' using errcode = 'P0002'; end if;
  perform app.platform_audit('organisation.status_changed', p_org, p_org::text, p_reason,
    jsonb_build_object('status', p_status));
end $$;

create or replace function public.platform_set_feature_availability(p_feature text, p_enabled boolean, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  perform app.require_reason(p_reason);
  if exists (select 1 from public.features where code = p_feature and is_core) then
    raise exception 'Core features cannot be switched off' using errcode = 'P0001';
  end if;
  update public.features set platform_enabled = p_enabled, updated_by = auth.uid() where code = p_feature;
  if not found then raise exception 'Unknown feature' using errcode = 'P0002'; end if;
  perform app.platform_audit('feature.availability_changed', null, p_feature, p_reason,
    jsonb_build_object('platform_enabled', p_enabled));
end $$;

-- p_mode null removes the override (back to the plan's entitlement).
create or replace function public.platform_set_entitlement(p_org uuid, p_feature text, p_mode public.entitlement_mode,
  p_reason text, p_expires_at timestamptz default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  perform app.require_reason(p_reason);
  if exists (select 1 from public.features where code = p_feature and is_core) then
    raise exception 'Core features are always included' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.organisations where id = p_org) then
    raise exception 'Organisation not found' using errcode = 'P0002';
  end if;
  if p_mode is null then
    delete from public.organisation_entitlements where organisation_id = p_org and feature_code = p_feature;
  else
    insert into public.organisation_entitlements (organisation_id, feature_code, mode, reason, expires_at, set_by)
    values (p_org, p_feature, p_mode, trim(p_reason), p_expires_at, auth.uid())
    on conflict (organisation_id, feature_code) do update set mode = excluded.mode, reason = excluded.reason,
      expires_at = excluded.expires_at, set_by = excluded.set_by, set_at = now();
  end if;
  perform app.platform_audit('entitlement.changed', p_org, p_feature, p_reason,
    jsonb_build_object('mode', p_mode, 'expires_at', p_expires_at));
end $$;

create or replace function public.platform_set_plan(p_org uuid, p_plan_code text, p_manual_override boolean, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  perform app.require_reason(p_reason);
  if not exists (select 1 from public.plans where code = p_plan_code) then raise exception 'Unknown plan' using errcode = 'P0002'; end if;
  update public.subscriptions set plan_code = p_plan_code, manual_override = coalesce(p_manual_override, false),
         manual_note = trim(p_reason),
         status = case when coalesce(p_manual_override, false) and status not in ('active', 'trialing') then 'active' else status end
   where organisation_id = p_org;
  if not found then raise exception 'Organisation not found' using errcode = 'P0002'; end if;
  perform app.platform_audit('plan.changed', p_org, p_plan_code, p_reason,
    jsonb_build_object('plan_code', p_plan_code, 'manual_override', p_manual_override));
end $$;

create or replace function public.platform_extend_trial(p_org uuid, p_days integer, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  perform app.require_reason(p_reason);
  if p_days not between 1 and 90 then raise exception 'Extend by 1 to 90 days' using errcode = 'P0001'; end if;
  update public.subscriptions set status = 'trialing',
         trial_ends_at = greatest(coalesce(trial_ends_at, now()), now()) + make_interval(days => p_days),
         trial_expired_notified_at = null, trial_reminder_sent_at = null
   where organisation_id = p_org and stripe_subscription_id is null;
  if not found then
    raise exception 'Only organisations without a paid subscription can have their trial extended' using errcode = 'P0001';
  end if;
  perform app.platform_audit('trial.extended', p_org, p_org::text, p_reason, jsonb_build_object('days', p_days));
end $$;

-- p: {name, description, is_public, is_active, display_price_minor, display_currency, billing_interval,
--     stripe_price_id, limits{}, features[], sort_order}
create or replace function public.platform_upsert_plan(p_code text, p jsonb, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  perform app.require_reason(p_reason);
  insert into public.plans (code, name, description, is_public, is_active, display_price_minor, display_currency,
                            billing_interval, stripe_price_id, limits, sort_order)
  values (p_code, trim(p ->> 'name'), nullif(trim(p ->> 'description'), ''), coalesce((p ->> 'is_public')::boolean, true),
          coalesce((p ->> 'is_active')::boolean, true), nullif(p ->> 'display_price_minor', '')::bigint,
          nullif(p ->> 'display_currency', '')::char(3), nullif(p ->> 'billing_interval', ''),
          nullif(trim(p ->> 'stripe_price_id'), ''), coalesce(p -> 'limits', '{}'::jsonb),
          coalesce((p ->> 'sort_order')::integer, 100))
  on conflict (code) do update set name = excluded.name, description = excluded.description, is_public = excluded.is_public,
    is_active = excluded.is_active, display_price_minor = excluded.display_price_minor,
    display_currency = excluded.display_currency, billing_interval = excluded.billing_interval,
    stripe_price_id = excluded.stripe_price_id, limits = excluded.limits, sort_order = excluded.sort_order;
  if p ? 'features' then
    delete from public.plan_features where plan_code = p_code;
    insert into public.plan_features (plan_code, feature_code)
    select p_code, f.code from public.features f
     where not f.is_core and f.code in (select jsonb_array_elements_text(p -> 'features'));
  end if;
  perform app.platform_audit('plan.upserted', null, p_code, p_reason, p);
exception when check_violation or unique_violation or foreign_key_violation then
  raise exception 'Please check the plan code, interval, currency and Stripe price ID (must be unique)' using errcode = 'P0001';
end $$;

create or replace function public.platform_update_settings(p jsonb, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  perform app.require_reason(p_reason);
  if p ? 'platform_admin_requires_mfa' and not (p ->> 'platform_admin_requires_mfa')::boolean then
    raise exception 'Two-step verification for platform administrators cannot be switched off' using errcode = 'P0001';
  end if;
  update public.platform_settings set
    trial_days = coalesce((p ->> 'trial_days')::smallint, trial_days),
    trial_plan_code = coalesce(p ->> 'trial_plan_code', trial_plan_code),
    past_due_grace_days = coalesce((p ->> 'past_due_grace_days')::smallint, past_due_grace_days),
    signups_enabled = coalesce((p ->> 'signups_enabled')::boolean, signups_enabled),
    updated_at = now();
  perform app.platform_audit('settings.updated', null, 'platform_settings', p_reason, p);
end $$;

create or replace function public.platform_list_audit(p_org uuid default null, p_limit integer default 100,
  p_offset integer default 0) returns setof public.platform_audit_events
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  return query select * from public.platform_audit_events
   where p_org is null or organisation_id = p_org
   order by id desc limit least(greatest(p_limit, 1), 500) offset greatest(p_offset, 0);
end $$;

create or replace function public.platform_list_admins() returns table (user_id uuid, email text, full_name text,
  is_active boolean, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  return query select pa.user_id, p.email, p.full_name, pa.is_active, pa.created_at
    from public.platform_admins pa join public.profiles p on p.id = pa.user_id order by pa.created_at;
end $$;

create or replace function public.platform_set_admin(p_email text, p_active boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_user uuid;
begin
  perform app.require_platform_admin();
  perform app.require_reason(p_reason);
  select id into v_user from public.profiles where lower(email) = lower(trim(p_email));
  if v_user is null then raise exception 'No Sanqo account uses that email address' using errcode = 'P0002'; end if;
  if v_user = auth.uid() and not p_active then raise exception 'You cannot remove yourself' using errcode = 'P0001'; end if;
  insert into public.platform_admins (user_id, is_active, granted_by) values (v_user, p_active, auth.uid())
  on conflict (user_id) do update set is_active = excluded.is_active;
  perform app.platform_audit(case when p_active then 'admin.granted' else 'admin.revoked' end, null, lower(trim(p_email)), p_reason, null);
end $$;

-- Service role (bootstrap script): the first platform administrator.
create or replace function public.bootstrap_platform_admin(p_email text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_user uuid;
begin
  if exists (select 1 from public.platform_admins where is_active) then
    raise exception 'A platform administrator already exists; add others from the platform console' using errcode = 'P0001';
  end if;
  select id into v_user from public.profiles where lower(email) = lower(trim(p_email));
  if v_user is null then raise exception 'Create the user account first' using errcode = 'P0002'; end if;
  insert into public.platform_admins (user_id) values (v_user);
  insert into public.platform_audit_events (actor_id, event, target, reason) values (null, 'admin.bootstrapped', lower(p_email), 'bootstrap script');
  return v_user;
end $$;

-- -----------------------------------------------------------------------------
-- Billing (Stripe). Service role only — called by verified webhook handlers.
-- -----------------------------------------------------------------------------
create or replace function public.billing_assert_admin(p_actor uuid, p_org uuid, p_aal text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.user_has_permission(p_actor, p_org, 'org.manage_billing', p_aal) then
    raise exception 'Billing permission (with two-step verification) is required' using errcode = '42501';
  end if;
  return (select jsonb_build_object('organisation_name', o.name, 'stripe_customer_id', s.stripe_customer_id,
                                    'email', (select email from public.profiles where id = p_actor))
            from public.organisations o join public.subscriptions s on s.organisation_id = o.id where o.id = p_org);
end $$;

create or replace function public.billing_set_customer(p_org uuid, p_customer_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_customer_id !~ '^cus_[A-Za-z0-9]+$' then raise exception 'Invalid customer id' using errcode = 'P0001'; end if;
  update public.subscriptions set stripe_customer_id = p_customer_id
   where organisation_id = p_org and (stripe_customer_id is null or stripe_customer_id = p_customer_id);
  if not found then raise exception 'Organisation already has a different billing customer' using errcode = 'P0001'; end if;
end $$;

-- Idempotency gate. Returns true when the event should be processed now.
create or replace function public.billing_begin_event(p_event_id text, p_type text, p_created bigint) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v public.stripe_events;
begin
  insert into public.stripe_events (id, type, created_unix) values (p_event_id, p_type, p_created)
  on conflict (id) do nothing;
  if found then return true; end if;
  select * into v from public.stripe_events where id = p_event_id for update;
  if v.status in ('processed', 'ignored') then return false; end if;
  update public.stripe_events set attempts = attempts + 1, status = 'received', error = null where id = p_event_id;
  return true;
end $$;

create or replace function public.billing_finish_event(p_event_id text, p_status text, p_org uuid, p_error text)
returns void language sql security definer set search_path = '' as $$
  update public.stripe_events set status = p_status, organisation_id = coalesce(p_org, organisation_id),
         error = left(p_error, 1000), processed_at = case when p_status in ('processed', 'ignored') then now() end
   where id = p_event_id;
$$;

-- Apply a Stripe subscription snapshot. Out-of-order events (older than the last applied) are ignored.
create or replace function public.billing_apply_subscription(p_org uuid, p_customer_id text, p_subscription_id text,
  p_status text, p_price_id text, p_current_period_end timestamptz, p_trial_end timestamptz,
  p_cancel_at_period_end boolean, p_canceled_at timestamptz, p_event_created bigint) returns text
language plpgsql security definer set search_path = '' as $$
declare v_s public.subscriptions; v_plan text; v_status public.subscription_status; v_org uuid := p_org;
begin
  if v_org is null then
    select organisation_id into v_org from public.subscriptions
     where stripe_customer_id = p_customer_id or stripe_subscription_id = p_subscription_id limit 1;
  end if;
  if v_org is null then return 'unknown_organisation'; end if;
  select * into v_s from public.subscriptions where organisation_id = v_org for update;
  if v_s.stripe_customer_id is not null and p_customer_id is not null and v_s.stripe_customer_id <> p_customer_id then
    raise exception 'Customer mismatch for organisation %', v_org using errcode = 'P0001';
  end if;
  if v_s.last_stripe_event_at is not null and p_event_created < v_s.last_stripe_event_at then
    return 'stale_event_ignored';
  end if;
  select code into v_plan from public.plans where stripe_price_id = p_price_id;
  if v_plan is null then raise exception 'No plan is configured for Stripe price %', p_price_id using errcode = 'P0001'; end if;
  v_status := p_status::public.subscription_status;
  perform app.audit_context('billing.subscription_updated');
  update public.subscriptions set
    plan_code = v_plan, status = v_status, stripe_customer_id = coalesce(p_customer_id, stripe_customer_id),
    stripe_subscription_id = p_subscription_id, current_period_end = p_current_period_end,
    trial_ends_at = case when v_status = 'trialing' then p_trial_end else trial_ends_at end,
    cancel_at_period_end = coalesce(p_cancel_at_period_end, false), canceled_at = p_canceled_at,
    past_due_since = case when v_status = 'past_due' then coalesce(past_due_since, now()) else null end,
    manual_override = false, last_stripe_event_at = p_event_created
   where organisation_id = v_org;
  if v_status in ('past_due', 'unpaid') and v_s.status is distinct from v_status then
    perform app.notify_permission_holders(v_org, 'org.manage_billing', 'billing.payment_failed', 'Payment failed',
      'We could not take payment for your Sanqo Expense subscription. Please update your payment details under Billing.',
      '/settings/billing', null, null);
  elsif v_status = 'canceled' and v_s.status is distinct from v_status then
    perform app.notify_permission_holders(v_org, 'org.manage_billing', 'billing.canceled', 'Subscription cancelled',
      'Your workspace is now read-only. Your data is kept and you can resubscribe at any time.', '/settings/billing', null, null);
  end if;
  return 'applied';
exception when invalid_text_representation then
  raise exception 'Unsupported subscription status %', p_status using errcode = 'P0001';
end $$;

-- Daily: trial reminders and expiry notices (service role cron).
create or replace function public.process_trials() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; v_reminded integer := 0; v_expired integer := 0;
begin
  for r in select * from public.subscriptions where status = 'trialing' and stripe_subscription_id is null
            and trial_ends_at between now() and now() + interval '3 days' and trial_reminder_sent_at is null for update skip locked loop
    perform app.notify_permission_holders(r.organisation_id, 'org.manage_billing', 'billing.trial_ending', 'Your trial ends soon',
      'Your Sanqo Expense trial ends on ' || to_char(r.trial_ends_at, 'DD Mon YYYY') || '. Choose a plan to keep full access.',
      '/settings/billing', null, null);
    update public.subscriptions set trial_reminder_sent_at = now() where organisation_id = r.organisation_id;
    v_reminded := v_reminded + 1;
  end loop;
  for r in select * from public.subscriptions where status = 'trialing' and stripe_subscription_id is null
            and not manual_override and trial_ends_at <= now() and trial_expired_notified_at is null for update skip locked loop
    perform app.notify_permission_holders(r.organisation_id, 'org.manage_billing', 'billing.trial_ended', 'Your trial has ended',
      'Your workspace is read-only until you choose a plan. Nothing has been deleted.', '/settings/billing', null, null);
    update public.subscriptions set trial_expired_notified_at = now() where organisation_id = r.organisation_id;
    v_expired := v_expired + 1;
  end loop;
  return jsonb_build_object('reminded', v_reminded, 'expired', v_expired);
end $$;

-- -----------------------------------------------------------------------------
-- Email outbox (service role worker)
-- -----------------------------------------------------------------------------
-- Queue the invitation email (transactional: always sent, not gated by email_notifications).
create or replace function public.queue_invitation_email(p_invitation_id uuid, p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_inv public.invitations; v_id uuid; v_org text; v_inviter text;
begin
  v_me := app.require_permission('members.invite');
  select * into v_inv from public.invitations where id = p_invitation_id and organisation_id = v_me.organisation_id
     and accepted_at is null and revoked_at is null and token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_inv.id is null then raise exception 'Invitation not found' using errcode = 'P0002'; end if;
  select name into v_org from public.organisations where id = v_inv.organisation_id;
  select full_name into v_inviter from public.profiles where id = auth.uid();
  insert into public.notification_deliveries (organisation_id, user_id, template, to_email, subject, body_text)
  values (v_inv.organisation_id, null, 'invitation', v_inv.email, 'You''re invited to ' || v_org || ' on Sanqo Expense',
          coalesce(nullif(v_inviter, ''), 'Your administrator') || ' invited you to join ' || v_org ||
          E' on Sanqo Expense.\n\nAccept the invitation (valid for 7 days):\n{{site_url}}/invite/' || p_token ||
          E'\n\nIf you were not expecting this, you can ignore this email.')
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.claim_notification_deliveries(p_limit integer default 25)
returns setof public.notification_deliveries
language plpgsql security definer set search_path = '' as $$
begin
  return query
  update public.notification_deliveries d set status = 'sending', attempts = d.attempts + 1,
         locked_until = now() + interval '5 minutes'
   where d.id in (select x.id from public.notification_deliveries x
                   where (x.status in ('queued', 'failed') and x.next_attempt_at <= now())
                      or (x.status = 'sending' and x.locked_until < now())
                   order by x.next_attempt_at limit least(greatest(p_limit, 1), 100)
                   for update skip locked)
  returning d.*;
end $$;

create or replace function public.complete_notification_delivery(p_id uuid, p_success boolean, p_provider_id text,
  p_error text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.notification_deliveries;
begin
  select * into v from public.notification_deliveries where id = p_id for update;
  if v.id is null then return; end if;
  if p_success then
    update public.notification_deliveries set status = 'sent', sent_at = now(), provider_message_id = left(p_provider_id, 200),
           last_error = null, locked_until = null,
           -- Invitation links are single-use secrets: do not keep them after sending.
           body_text = case when template = 'invitation' then regexp_replace(body_text, '/invite/[a-f0-9]{64}', '/invite/[redacted]') else body_text end
     where id = p_id;
  elsif v.attempts >= v.max_attempts then
    update public.notification_deliveries set status = 'dead', last_error = left(p_error, 1000), locked_until = null where id = p_id;
  else
    -- Exponential backoff: 2, 4, 8, 16 ... minutes.
    update public.notification_deliveries set status = 'failed', last_error = left(p_error, 1000), locked_until = null,
           next_attempt_at = now() + make_interval(mins => power(2, v.attempts)::integer)
     where id = p_id;
  end if;
end $$;

-- Company admins can see delivery status (never message bodies).
create or replace function public.list_recent_deliveries(p_limit integer default 50) returns table (
  id uuid, template text, to_email text, subject text, status public.delivery_status, attempts integer,
  last_error text, created_at timestamptz, sent_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_permission('org.manage_settings');
  return query select d.id, d.template, d.to_email, d.subject, d.status, d.attempts, d.last_error, d.created_at, d.sent_at
    from public.notification_deliveries d where d.organisation_id = v_me.organisation_id
    order by d.created_at desc limit least(greatest(p_limit, 1), 200);
end $$;

create or replace function public.retry_delivery(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_permission('org.manage_settings');
  update public.notification_deliveries set status = 'queued', next_attempt_at = now(), attempts = 0
   where id = p_id and organisation_id = v_me.organisation_id and status in ('dead', 'failed');
  if not found then raise exception 'Delivery not found or not retryable' using errcode = 'P0002'; end if;
end $$;

-- -----------------------------------------------------------------------------
-- Distributed rate limiting (service role). Fixed window, atomic upsert.
-- -----------------------------------------------------------------------------
create or replace function public.rate_limit_hit(p_key text, p_limit integer, p_window_seconds integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_window timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
        v_hits integer;
begin
  insert into app.rate_limits (key, window_start, hits) values (left(p_key, 200), v_window, 1)
  on conflict (key, window_start) do update set hits = app.rate_limits.hits + 1
  returning hits into v_hits;
  if random() < 0.01 then delete from app.rate_limits where window_start < now() - interval '1 day'; end if;
  return jsonb_build_object('allowed', v_hits <= p_limit,
    'retry_after', case when v_hits <= p_limit then 0
                        else ceil(extract(epoch from (v_window + make_interval(secs => p_window_seconds) - now())))::integer end,
    'hits', v_hits);
end $$;

-- -----------------------------------------------------------------------------
-- Retention (company decides; nothing is purged automatically)
-- -----------------------------------------------------------------------------
create or replace function app.fy_end_after(p_org uuid, p_date date) returns date
language sql stable security definer set search_path = '' as $$
  select (app.fy_start(p_org, p_date) + interval '1 year' - interval '1 day')::date
$$;

create or replace function public.retention_candidates() returns table (expense_id uuid, reference text, status public.expense_status,
  expense_date date, eligible_since date)
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.memberships; v_years smallint;
begin
  v_me := app.require_permission('org.manage_retention');
  select retain_years into v_years from public.retention_policies
   where organisation_id = v_me.organisation_id and record_type = 'expenses_and_documents';
  return query
    select e.id, e.reference, e.status, e.expense_date,
           (app.fy_end_after(e.organisation_id, coalesce(e.expense_date, e.created_at::date)) + make_interval(years => v_years))::date
      from public.expenses e
     where e.organisation_id = v_me.organisation_id
       and (e.status in ('rejected', 'archived') or (e.status = 'approved' and e.reimbursement_status in ('paid', 'not_applicable')))
       and (app.fy_end_after(e.organisation_id, coalesce(e.expense_date, e.created_at::date)) + make_interval(years => v_years))::date
           < app.org_today(e.organisation_id)
     order by e.expense_date nulls first limit 1000;
end $$;

create or replace function public.update_retention_policy(p_record_type text, p_retain_years smallint, p_notes text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_permission('org.manage_retention');
  perform app.audit_context('retention.updated');
  update public.retention_policies set retain_years = p_retain_years, notes = nullif(trim(p_notes), '')
   where organisation_id = v_me.organisation_id and record_type = p_record_type;
  if not found then raise exception 'Unknown record type' using errcode = 'P0002'; end if;
exception when check_violation then raise exception 'Retain for 1 to 30 years' using errcode = 'P0001';
end $$;

-- Permanently delete one eligible expense and its records. Returns storage paths to delete.
create or replace function public.purge_expense_records(p_expense_id uuid, p_reason text) returns text[]
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_paths text[]; v_ref text;
begin
  v_me := app.require_permission('org.manage_retention');
  perform app.require_reason(p_reason);
  if not exists (select 1 from public.retention_candidates() c where c.expense_id = p_expense_id) then
    raise exception 'This expense is not yet eligible for deletion under your retention rules' using errcode = 'P0001';
  end if;
  select reference into v_ref from public.expenses where id = p_expense_id;
  select coalesce(array_agg(storage_path), '{}') into v_paths from public.documents where expense_id = p_expense_id;
  perform set_config('sanqo.retention_purge', 'on', true);
  delete from public.reimbursement_items where expense_id = p_expense_id;
  delete from public.duplicate_flags where expense_id = p_expense_id or matched_expense_id = p_expense_id;
  delete from public.document_extractions where expense_id = p_expense_id;
  delete from public.expense_comments where expense_id = p_expense_id;
  delete from public.approval_decisions where expense_id = p_expense_id;
  delete from public.approval_steps where expense_id = p_expense_id;
  delete from public.documents where expense_id = p_expense_id;
  delete from public.mileage_details where expense_id = p_expense_id;
  update public.notifications set expense_id = null where expense_id = p_expense_id;
  delete from public.expenses where id = p_expense_id;
  perform set_config('sanqo.retention_purge', '', true);
  perform app.write_audit(v_me.organisation_id, 'retention.expense_purged', 'expenses', p_expense_id::text, p_reason, null,
    jsonb_build_object('reference', v_ref, 'documents', cardinality(v_paths)));
  return v_paths;
end $$;

create or replace function public.verify_audit_chain() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.memberships; v_broken bigint;
begin
  v_me := app.require_permission('org.view_audit');
  v_broken := app.verify_audit_chain(v_me.organisation_id);
  return jsonb_build_object('intact', v_broken is null, 'first_broken_id', v_broken,
    'entries', (select count(*) from public.audit_logs where organisation_id = v_me.organisation_id));
end $$;

-- Lightweight permission probe for route handlers (uses the caller's own session).
create or replace function public.i_have_permission(p_code text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.has_permission(p_code)
$$;

create or replace function public.feature_is_enabled(p_feature text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.current_org() is not null and app.feature_enabled(app.current_org(), p_feature)
$$;

-- -----------------------------------------------------------------------------
-- Storage: private bucket. No direct access for users — the application issues
-- short-lived signed URLs only after authorising each request.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 52428800,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'])
on conflict (id) do update set public = false;

-- -----------------------------------------------------------------------------
-- Grants. Supabase grants broad default privileges to anon/authenticated; revoke
-- everything and grant back the minimum. RE-RUN THIS PATTERN IN EVERY FUTURE MIGRATION.
-- -----------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
revoke all on all tables in schema app from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;
revoke execute on all functions in schema app from public, anon, authenticated;

grant usage on schema public to anon, authenticated, service_role;
grant usage on schema app to authenticated, service_role;
grant select on all tables in schema public to authenticated;
revoke select on public.platform_admins, public.platform_audit_events, public.stripe_events,
  public.notification_deliveries from authenticated;
grant all on all tables in schema public to service_role;
grant all on all tables in schema app to service_role;
grant all on all sequences in schema public to service_role;

-- Helpers referenced from RLS policies and security-invoker views/functions.
grant execute on function app.current_org(), app.has_permission(text), app.is_platform_admin(), app.my_reports(),
  app.my_delegators(), app.expenses_i_approve(), app.budget_spend(public.budgets), app.jwt_aal()
  to authenticated;

-- Functions callable by signed-in users (each authorises the caller itself).
grant execute on function
  public.my_context(), public.touch_last_login(), public.update_own_profile(text),
  public.register_organisation(text, text, text, text, text), public.switch_organisation(uuid),
  public.create_invitation(text, text, text[], uuid, uuid), public.revoke_invitation(uuid), public.resend_invitation(uuid),
  public.accept_invitation(text), public.queue_invitation_email(uuid, text),
  public.update_member(uuid, jsonb), public.set_member_roles(uuid, text[]),
  public.set_member_status(uuid, public.membership_status, text), public.leave_organisation(),
  public.upsert_custom_role(uuid, text, text, text, text[]), public.delete_custom_role(uuid),
  public.update_organisation_settings(jsonb), public.set_feature_enabled(text, boolean),
  public.upsert_department(uuid, text, boolean), public.upsert_cost_centre(uuid, text, text, uuid, boolean),
  public.upsert_project(uuid, jsonb), public.upsert_category(uuid, text, text, text, integer, boolean),
  public.create_delegation(uuid, timestamptz, timestamptz, text, uuid), public.revoke_delegation(uuid),
  public.mark_notifications_read(uuid), public.update_notification_preferences(boolean, text[]),
  public.save_expense_draft(uuid, jsonb), public.archive_draft(uuid), public.assert_can_attach_document(uuid),
  public.delete_draft_document(uuid), public.mark_extraction_applied(uuid), public.check_expense_duplicates(uuid),
  public.review_duplicate(uuid, public.duplicate_review_status, text), public.submit_expense(uuid, boolean),
  public.withdraw_expense(uuid), public.decide_expense(uuid, public.approval_decision, text),
  public.reopen_expense(uuid, text), public.add_expense_comment(uuid, text),
  public.create_reimbursement_batch(uuid[], text), public.remove_batch_item(uuid, uuid), public.mark_batch_exported(uuid),
  public.mark_batch_paid(uuid, date, text, text), public.cancel_batch(uuid, text),
  public.upsert_budget(uuid, jsonb), public.budget_status(), public.upsert_policy(uuid, jsonb),
  public.upsert_workflow(uuid, jsonb), public.upsert_mileage_rate(uuid, jsonb),
  public.add_exchange_rate(text, text, numeric, date), public.filtered_expense_ids(jsonb), public.dashboard_summary(jsonb),
  public.log_export(text, jsonb), public.list_recent_deliveries(integer), public.retry_delivery(uuid),
  public.retention_candidates(), public.update_retention_policy(text, smallint, text), public.purge_expense_records(uuid, text),
  public.verify_audit_chain(), public.i_have_permission(text), public.feature_is_enabled(text),
  public.platform_overview(), public.platform_list_organisations(text, integer, integer), public.platform_get_organisation(uuid),
  public.platform_set_organisation_status(uuid, public.organisation_status, text),
  public.platform_set_feature_availability(text, boolean, text),
  public.platform_set_entitlement(uuid, text, public.entitlement_mode, text, timestamptz),
  public.platform_set_plan(uuid, text, boolean, text), public.platform_extend_trial(uuid, integer, text),
  public.platform_upsert_plan(text, jsonb, text), public.platform_update_settings(jsonb, text),
  public.platform_list_audit(uuid, integer, integer), public.platform_list_admins(), public.platform_set_admin(text, boolean, text)
to authenticated;

-- The invitation landing page can be opened before signing in.
grant execute on function public.get_invitation(text) to anon, authenticated;

-- Service role only (trusted server code after its own checks, webhooks and cron jobs).
grant execute on function
  public.register_document(uuid, uuid, uuid, text, text, text, bigint, text, integer, public.document_kind),
  public.record_extraction(uuid, uuid, uuid, public.extraction_status, text, text, jsonb, text),
  public.consume_ai_quota(uuid, uuid), public.import_reference_rates(text, date, text, jsonb),
  public.billing_assert_admin(uuid, uuid, text), public.billing_set_customer(uuid, text),
  public.billing_begin_event(text, text, bigint), public.billing_finish_event(text, text, uuid, text),
  public.billing_apply_subscription(uuid, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz, bigint),
  public.process_trials(), public.claim_notification_deliveries(integer),
  public.complete_notification_delivery(uuid, boolean, text, text), public.rate_limit_hit(text, integer, integer),
  public.bootstrap_platform_admin(text)
to service_role;
grant execute on all functions in schema app to service_role;

-- -----------------------------------------------------------------------------
-- Feature matrix for the company's Features page (single source of truth).
-- -----------------------------------------------------------------------------
create or replace function public.my_feature_matrix() returns table (code text, name text, description text, is_core boolean,
  platform_enabled boolean, entitled boolean, override_mode public.entitlement_mode, tenant_enabled boolean, effective boolean)
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_member();
  return query
    select f.code, f.name, f.description, f.is_core, f.platform_enabled, app.feature_entitled(v_me.organisation_id, f.code),
           (select e.mode from public.organisation_entitlements e where e.organisation_id = v_me.organisation_id
              and e.feature_code = f.code and (e.expires_at is null or e.expires_at > now())),
           (select s.enabled from public.organisation_feature_settings s where s.organisation_id = v_me.organisation_id and s.feature_code = f.code),
           app.feature_enabled(v_me.organisation_id, f.code)
      from public.features f order by f.sort_order;
end $$;
revoke execute on function public.my_feature_matrix() from public, anon;
grant execute on function public.my_feature_matrix() to authenticated;
