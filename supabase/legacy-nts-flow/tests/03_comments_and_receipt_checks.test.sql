-- =============================================================================
-- NTS Flow database tests — expense comments, receipt-amount checks, isolation.
-- Language: PostgreSQL. Runs after 01 and 02 (reuses their fixtures and helpers).
-- =============================================================================
\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- Record an AI reading the way the server does (service role, on behalf of the owner)
create or replace function tests.record_reading(p_actor uuid, p_doc uuid, p_gross bigint) returns uuid
language plpgsql security definer as $$
declare v_claims text := current_setting('request.jwt.claims', true); v uuid;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  v := public.record_extraction(p_actor, p_doc, 'succeeded', 'anthropic', 'test-model',
         jsonb_build_object('gross_minor', p_gross), null);
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), false);
  return v;
end $$;
grant execute on function tests.record_reading(uuid, uuid, bigint) to authenticated;

-- A second active employee in the same organisation (Employee 2 was suspended in 01)
do $$
declare u uuid;
begin
  insert into auth.users (email) values ('emp3@nts.test') returning id into u;
  insert into tests.ids values ('emp3', u);
  insert into public.user_profiles (id, organisation_id, full_name, email, status)
  values (u, tests.id('orgA'), 'Erin Employee', 'emp3@nts.test', 'active');
  insert into public.user_roles (user_id, organisation_id, role_id)
  select u, tests.id('orgA'), id from public.roles where code = 'employee' and organisation_id is null;
  insert into public.user_assignments (organisation_id, user_id, site_id, scope)
  values (tests.id('orgA'), u, tests.id('s1'), 'member');
end $$;

-- -----------------------------------------------------------------------------
-- Receipt-amount check: entered £25.00, receipt reads £20.00 -> flagged
-- -----------------------------------------------------------------------------
do $$
declare v uuid; d uuid; w uuid; dw uuid;
begin
  perform tests.login(tests.id('emp1'), 'aal1');
  v := public.save_expense_draft(null, jsonb_build_object('description', 'Gloves for site team', 'category_id', tests.id('cat_other'),
        'purchase_date', '2026-10-15', 'amount_minor', 2500, 'paid_by', 'employee', 'site_id', tests.id('s1')));
  insert into tests.ids values ('mm', v);
  insert into storage.objects (bucket_id, name) values ('documents', tests.id('orgA') || '/' || v || '/mm.jpg');
  d := tests.register_doc(tests.id('emp1'), v, tests.id('orgA') || '/' || v || '/mm.jpg', 'mm.jpg', 'image/jpeg', 100, repeat('ab', 32), null, 'receipt');
  perform tests.record_reading(tests.id('emp1'), d, 2000);
  perform public.submit_expense(v, true);

  -- Same flow with matching amounts -> not flagged
  w := public.save_expense_draft(null, jsonb_build_object('description', 'Matching receipt', 'category_id', tests.id('cat_other'),
        'purchase_date', '2026-10-15', 'amount_minor', 1234, 'paid_by', 'employee', 'site_id', tests.id('s1')));
  insert into tests.ids values ('ok', w);
  insert into storage.objects (bucket_id, name) values ('documents', tests.id('orgA') || '/' || w || '/ok.jpg');
  dw := tests.register_doc(tests.id('emp1'), w, tests.id('orgA') || '/' || w || '/ok.jpg', 'ok.jpg', 'image/jpeg', 100, repeat('ac', 32), null, 'receipt');
  perform tests.record_reading(tests.id('emp1'), dw, 1234);
  perform public.submit_expense(w, true);
end $$;

select tests.eq((select receipt_amount_minor from public.expenses where id = tests.id('mm')), 2000::bigint, 'receipt total stored on submission');
select tests.eq((select amount_mismatch from public.expenses where id = tests.id('mm')), true, 'mismatched receipt amount flagged');
select tests.eq((select amount_mismatch from public.expenses where id = tests.id('ok')), false, 'matching receipt amount not flagged');

-- A controlled correction to the receipt amount clears the flag
set role authenticated;
select tests.login(tests.id('ho'), 'aal2');
select public.correct_expense(tests.id('mm'), '{"amount_minor": 2000}', 'Corrected to the receipt total');
reset role;
select tests.eq((select amount_mismatch from public.expenses where id = tests.id('mm')), false, 'correction to receipt total clears the flag');
select tests.eq((select amount_mismatch from public.expense_register where id = tests.id('mm')), false, 'register view exposes the check');

-- -----------------------------------------------------------------------------
-- Comments: visible exactly to people who can see the expense
-- -----------------------------------------------------------------------------
set role authenticated;
select tests.login(tests.id('emp1'), 'aal1');
insert into tests.ids select 'c1', public.add_expense_comment(tests.id('mm'), 'The shop charged me £25 at the till');
select tests.throws(format($q$select public.add_expense_comment(%L, '   ')$q$, tests.id('mm')), 'Write a comment first');
select tests.throws(format($q$select public.add_expense_comment(%L, %L)$q$, tests.id('mm'), repeat('x', 2001)), 'under 2,000');

select tests.login(tests.id('ho'), 'aal2');
select public.add_expense_comment(tests.id('mm'), 'Thanks — I have corrected it to the receipt total');
select tests.eq((select count(*)::int from public.expense_comments where expense_id = tests.id('mm')), 2, 'Head Office sees both comments');
select tests.eq((select comment_count from public.expense_register where id = tests.id('mm')), 2::bigint, 'register counts comments');

-- Area manager for the region can see and join the conversation
select tests.login(tests.id('am'), 'aal2');
select tests.eq((select count(*)::int from public.expense_comments where expense_id = tests.id('mm')), 2, 'area manager sees comments in their region');

-- Another employee (same site) can neither read nor add comments on Employee 1's expense
select tests.login(tests.id('emp3'), 'aal1');
select tests.eq((select count(*)::int from public.expense_comments where expense_id = tests.id('mm')), 0, 'another employee sees no comments');
select tests.eq((select count(*)::int from public.expense_comments), 0, 'another employee sees no comments at all');
select tests.throws(format($q$select public.add_expense_comment(%L, 'Let me in')$q$, tests.id('mm')), 'Expense not found');
select tests.eq((select count(*)::int from public.expenses where id = tests.id('mm')), 0, 'another employee cannot see the expense');
select tests.eq((select count(*)::int from public.documents where expense_id = tests.id('mm')), 0, 'another employee cannot see its documents');
select tests.eq((select count(*)::int from storage.objects where name like tests.id('orgA') || '/' || tests.id('mm') || '/%'), 0,
  'another employee cannot read its stored files');

-- Other organisation is blocked
select tests.login(tests.id('finB'), 'aal2');
select tests.eq((select count(*)::int from public.expense_comments where expense_id = tests.id('mm')), 0, 'other organisation sees no comments');
select tests.throws(format($q$select public.add_expense_comment(%L, 'Cross-org')$q$, tests.id('mm')), 'Expense not found');

-- Comments are append-only and cannot be written directly
select tests.login(tests.id('emp1'), 'aal1');
select tests.throws(format($q$insert into public.expense_comments (organisation_id, expense_id, author_id, body) values (%L, %L, %L, 'direct')$q$,
  tests.id('orgA'), tests.id('mm'), tests.id('emp1')), 'permission denied');
select tests.throws(format($q$update public.expense_comments set body = 'changed' where id = %L$q$, tests.id('c1')), 'permission denied');
reset role;
select tests.throws(format($q$update public.expense_comments set body = 'changed' where id = %L$q$, tests.id('c1')), 'cannot be changed|immutable|not allowed|append');
select tests.throws(format($q$delete from public.expense_comments where id = %L$q$, tests.id('c1')), 'cannot be changed|immutable|not allowed|append');

-- Notifications and audit
select tests.eq((select count(*)::int from public.notifications where user_id = tests.id('emp1') and type = 'expense.comment'
  and expense_id = tests.id('mm')), 1, 'employee notified of Head Office comment');
select tests.eq((select count(*)::int from public.notifications where user_id = tests.id('emp1') and type = 'expense.comment'
  and title like 'New comment%' and body like 'The shop%'), 0, 'employee not notified of their own comment');
select tests.eq((select count(*)::int from public.notifications where user_id = tests.id('ho') and type = 'expense.comment'
  and expense_id = tests.id('mm')), 1, 'approvers notified of an employee question on an unassigned expense');
select tests.eq((select count(*)::int from public.audit_logs where entity_type = 'expense_comments' and event = 'expense.comment_added'), 2,
  'comments are audited');

-- -----------------------------------------------------------------------------
-- Retention purge still works when an expense has comments
-- -----------------------------------------------------------------------------
do $$
declare v uuid;
begin
  perform tests.login(tests.id('emp1'), 'aal1');
  v := public.save_expense_draft(null, jsonb_build_object('description', 'Old 2014 expense', 'category_id', tests.id('cat_other'),
        'purchase_date', '2014-06-01', 'amount_minor', 900, 'paid_by', 'employee'));
  insert into tests.ids values ('old2', v);
  insert into storage.objects (bucket_id, name) values ('documents', tests.id('orgA') || '/' || v || '/old2.jpg');
  perform tests.register_doc(tests.id('emp1'), v, tests.id('orgA') || '/' || v || '/old2.jpg', 'old2.jpg', 'image/jpeg', 100, repeat('8e', 32), null, 'receipt');
  perform public.submit_expense(v, true);
  perform public.add_expense_comment(v, 'Old question');
  perform tests.login(tests.id('ho'), 'aal2');
  perform public.decide_expense(v, 'rejected', 'Out of policy');
end $$;
set role authenticated;
-- Harry became the Super Admin in 02
select tests.login(tests.id('ho'), 'aal2');
select public.purge_expense_records(tests.id('old2'), 'Retention period ended — approved by directors');
reset role;
select tests.eq((select count(*)::int from public.expense_comments where expense_id = tests.id('old2')), 0, 'purge removes comments with the expense');

-- Employees may export (and are audited exporting) only their own history
set role authenticated;
select tests.login(tests.id('emp3'), 'aal1');
select public.log_own_export('report_csv', '{"type":"register"}');
reset role;
select tests.eq((select count(*)::int from public.audit_logs where event = 'export.own_report_csv' and actor_id = tests.id('emp3')
  and after_data ->> 'scope' = 'own'), 1, 'own export audited');

\echo 'All comment and receipt-check assertions passed.'
