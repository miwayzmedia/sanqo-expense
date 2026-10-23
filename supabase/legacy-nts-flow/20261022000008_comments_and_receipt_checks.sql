-- =============================================================================
-- NTS Flow — 0008 Expense comments and receipt-amount checks
-- Language: PostgreSQL (plpgsql)
--
-- 1. Comments on individual expenses: a simple conversation between the
--    employee and Head Office. Visible exactly to the people who can see the
--    expense (same RLS as the expense), append-only and audited.
-- 2. Receipt-amount check: when an expense is submitted, the total the employee
--    entered is compared with the total read from the attached receipt(s).
--    A difference is stored on the expense and shown as a warning to Head Office.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Comments
-- ---------------------------------------------------------------------------
create table public.expense_comments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null,
  author_id uuid not null references public.user_profiles(id),
  body text not null check (length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id) on delete cascade
);
create index expense_comments_expense_idx on public.expense_comments (expense_id, created_at);

alter table public.expense_comments enable row level security;
create policy expense_comments_read on public.expense_comments for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));

create trigger trg_expense_comments_immutable before update or delete on public.expense_comments
  for each row execute function app.block_mutation();
create trigger trg_audit_expense_comments after insert on public.expense_comments
  for each row execute function app.audit_row();

revoke all on public.expense_comments from anon, authenticated;
grant select on public.expense_comments to authenticated;
grant all on public.expense_comments to service_role;

-- Add a comment to an expense the caller can see. Notifies the other people
-- involved (the employee, and Head Office reviewers on the expense).
create or replace function public.add_expense_comment(p_expense_id uuid, p_body text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses; v_id uuid; v_body text := trim(coalesce(p_body, ''));
  v_notified integer := 0;
begin
  v_me := app.require_active();
  select * into v_exp from public.expenses where id = p_expense_id and organisation_id = v_me.organisation_id;
  if v_exp.id is null or not app.can_view_expense(v_exp.organisation_id, v_exp.employee_id, v_exp.region_id, v_exp.site_id) then
    raise exception 'Expense not found' using errcode = 'P0002';
  end if;
  if length(v_body) = 0 then
    raise exception 'Write a comment first' using errcode = 'P0001';
  end if;
  if length(v_body) > 2000 then
    raise exception 'Keep comments under 2,000 characters' using errcode = 'P0001';
  end if;
  perform app.audit_context('expense.comment_added');
  insert into public.expense_comments (organisation_id, expense_id, author_id, body)
  values (v_exp.organisation_id, v_exp.id, v_me.id, v_body)
  returning id into v_id;

  -- Notify the employee when someone else comments
  if v_me.id <> v_exp.employee_id then
    perform app.notify(v_exp.organisation_id, v_exp.employee_id, 'expense.comment',
      'New comment on ' || v_exp.reference, left(v_body, 200), v_exp.id);
  end if;
  -- Notify Head Office people already involved (reviewers, assignees, earlier commenters)
  insert into public.notifications (organisation_id, user_id, type, title, body, expense_id)
  select distinct v_exp.organisation_id, p.uid, 'expense.comment', 'New comment on ' || v_exp.reference, left(v_body, 200), v_exp.id
    from (
      select decided_by as uid from public.approval_decisions where expense_id = v_exp.id
      union select assigned_to from public.approval_requests where expense_id = v_exp.id and assigned_to is not null
      union select author_id from public.expense_comments where expense_id = v_exp.id
    ) p
    join public.user_profiles up on up.id = p.uid and up.status = 'active'
   where p.uid <> v_me.id and p.uid <> v_exp.employee_id;
  get diagnostics v_notified = row_count;
  -- An employee's question on an expense nobody has picked up yet goes to the approvers
  if v_me.id = v_exp.employee_id and v_notified = 0 and v_exp.status in ('submitted', 'under_review') then
    perform app.notify_permission_holders(v_exp.organisation_id, 'expenses.approve', 'expense.comment',
      'New comment on ' || v_exp.reference, left(v_body, 200), v_exp.id, v_me.id);
  end if;
  return v_id;
end $$;

revoke execute on function public.add_expense_comment(uuid, text) from public, anon;
grant execute on function public.add_expense_comment(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Receipt-amount check on submission
-- ---------------------------------------------------------------------------
alter table public.expenses
  add column receipt_amount_minor bigint check (receipt_amount_minor is null or receipt_amount_minor >= 0),
  add column amount_mismatch boolean not null default false;

-- Total read from the attached documents: the latest successful reading of each
-- document, summed. Null unless every attached document has a readable total.
create or replace function app.receipt_total(p_expense uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  with docs as (
    select d.id,
           (select (x.result ->> 'gross_minor')::bigint
              from public.document_extractions x
             where x.document_id = d.id and x.status = 'succeeded'
             order by x.created_at desc limit 1) as gross
      from public.documents d where d.expense_id = p_expense
  )
  select case when count(*) > 0 and count(gross) = count(*) then sum(gross)::bigint else null end from docs
$$;

create or replace function app.expenses_receipt_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'submitted' and old.status is distinct from 'submitted' then
    new.receipt_amount_minor := app.receipt_total(new.id);
    new.amount_mismatch := new.receipt_amount_minor is not null and new.receipt_amount_minor <> coalesce(new.amount_minor, 0);
  end if;
  -- A controlled correction re-checks against the receipt total
  if new.amount_minor is distinct from old.amount_minor and new.receipt_amount_minor is not null then
    new.amount_mismatch := new.receipt_amount_minor <> coalesce(new.amount_minor, 0);
  end if;
  return new;
end $$;

create trigger trg_expenses_receipt_check before update on public.expenses
  for each row execute function app.expenses_receipt_check();

-- Expose the check (and the number of comments) in the register view.
create or replace view public.expense_register with (security_invoker = true) as
select
  e.id, e.organisation_id, e.reference, e.reference_number,
  e.employee_id, up.full_name as employee_name, up.email as employee_email, up.status as employee_status,
  e.description, e.category_id, c.name as category_name, c.is_other as category_is_other,
  e.supplier_id, coalesce(s.name, e.supplier_name) as supplier_name, s.vat_number as supplier_vat_number,
  e.purchase_date, e.currency, e.amount_minor, e.net_minor, e.vat_minor, e.vat_rate,
  e.payment_method, e.paid_by,
  e.department_id, d.name as department_name, e.region_id, r.name as region_name, e.site_id, st.name as site_name,
  e.status, e.payment_status, e.amount_paid_minor,
  greatest(coalesce(e.amount_minor, 0) - e.amount_paid_minor, 0) as amount_outstanding_minor,
  e.accounting_classification_id, ac.code as classification_code, ac.name as classification_name,
  e.vat_reclaim_status, e.has_open_duplicate_flag,
  i.invoice_number, i.issue_date as invoice_issue_date, i.due_date as invoice_due_date,
  (i.id is not null) as is_invoice,
  (e.status = 'archived' and e.approved_at is null and e.rejected_at is null) as is_discarded,
  e.submitted_at, e.decided_at, e.approved_at, e.rejected_at, e.reconciled_at, e.archived_at,
  e.created_at, e.updated_at,
  (select count(*) from public.documents doc where doc.expense_id = e.id) as document_count,
  e.receipt_amount_minor, e.amount_mismatch,
  (select count(*) from public.expense_comments cm where cm.expense_id = e.id) as comment_count
from public.expenses e
join public.user_profiles up on up.id = e.employee_id
left join public.expense_categories c on c.id = e.category_id
left join public.suppliers s on s.id = e.supplier_id
left join public.departments d on d.id = e.department_id
left join public.regions r on r.id = e.region_id
left join public.sites st on st.id = e.site_id
left join public.accounting_classifications ac on ac.id = e.accounting_classification_id
left join public.invoices i on i.expense_id = e.id;

grant select on public.expense_register to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Employees export their own expense history
-- ---------------------------------------------------------------------------
-- Employees without reports.export may download a report of their OWN expenses
-- (the server forces the employee filter; RLS limits the rows regardless).
-- Each download is audited like any other export.
create or replace function public.log_own_export(p_kind text, p_details jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles;
begin
  v_me := app.require_permission('expenses.view_own');
  insert into public.audit_logs (organisation_id, actor_id, event, entity_type, entity_id, after_data)
  values (v_me.organisation_id, v_me.id, 'export.own_' || left(regexp_replace(coalesce(p_kind, 'unknown'), '[^a-z_]', '', 'g'), 40),
          'exports', v_me.id::text, coalesce(p_details, '{}'::jsonb) || jsonb_build_object('scope', 'own'));
end $$;

revoke execute on function public.log_own_export(text, jsonb) from public, anon;
grant execute on function public.log_own_export(text, jsonb) to authenticated;


-- ---------------------------------------------------------------------------
-- 4. Notification wording matches the three statuses (Approved / Not Approved /
--    Pending with a correction requested). Logic is unchanged from 0003.
-- ---------------------------------------------------------------------------
create or replace function public.decide_expense(p_expense_id uuid, p_decision public.approval_decision_type, p_comment text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.user_profiles; v_exp public.expenses; v_req public.approval_requests;
  v_approvals integer; v_status public.approval_status;
begin
  v_me := app.require_permission('expenses.approve');
  v_exp := app.lock_expense(p_expense_id);
  if v_exp.status not in ('submitted', 'under_review') then
    raise exception 'This expense is not awaiting a decision (status: %)', v_exp.status using errcode = 'P0001';
  end if;
  v_req := app.assert_can_review(v_me, v_exp);
  if p_decision = 'under_review' then
    raise exception 'Use start_review to move an expense to review' using errcode = 'P0001';
  end if;
  if p_decision in ('rejected', 'changes_requested') and length(trim(coalesce(p_comment, ''))) = 0 then
    raise exception 'Please give a reason' using errcode = 'P0001';
  end if;
  if p_decision = 'approved' and exists (select 1 from public.approval_decisions
      where approval_request_id = v_req.id and decided_by = v_me.id and decision = 'approved') then
    raise exception 'You have already approved this expense' using errcode = 'P0001';
  end if;

  perform app.audit_context('expense.' || p_decision::text, nullif(trim(p_comment), ''));
  insert into public.approval_decisions (organisation_id, approval_request_id, expense_id, decided_by, decision, comment)
  values (v_exp.organisation_id, v_req.id, v_exp.id, v_me.id, p_decision, nullif(trim(p_comment), ''));

  if p_decision = 'approved' then
    select count(distinct decided_by) into v_approvals from public.approval_decisions
     where approval_request_id = v_req.id and decision = 'approved';
    if v_approvals >= v_req.required_approvals then
      v_status := 'approved';
    else
      v_status := 'under_review';
    end if;
  else
    v_status := p_decision::text::public.approval_status;
  end if;

  update public.expenses set status = v_status,
         decided_at = case when v_status in ('approved', 'rejected', 'changes_requested') then now() else decided_at end,
         approved_at = case when v_status = 'approved' then now() else approved_at end,
         rejected_at = case when v_status = 'rejected' then now() else rejected_at end
   where id = v_exp.id;
  if v_status in ('approved', 'rejected', 'changes_requested') then
    update public.approval_requests set is_open = false, closed_at = now() where id = v_req.id;
    perform app.notify(v_exp.organisation_id, v_exp.employee_id, 'expense.' || v_status::text,
      case v_status when 'approved' then 'Expense ' || v_exp.reference || ' approved'
                    when 'rejected' then 'Expense ' || v_exp.reference || ' not approved'
                    else 'Correction requested on ' || v_exp.reference end,
      nullif(trim(p_comment), ''), v_exp.id);
  end if;
  return jsonb_build_object('status', v_status, 'approvals', coalesce(v_approvals, 0),
                            'required', v_req.required_approvals);
end $$;
