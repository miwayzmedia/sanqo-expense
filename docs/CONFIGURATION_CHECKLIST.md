# Sanqo Expense — Configuration checklist for a new company

Each company (tenant) makes these decisions in its own workspace. Defaults are shown; nothing is
hard-coded for a particular customer.

| # | Decision | Default | Where | Owner |
|---|---|---|---|---|
| 1 | Approval workflows, thresholds, number of steps | Default workflow created at sign-up — review before go-live | Settings → Approval workflows | Finance / Directors |
| 2 | Expense policies (limits, receipt rules) | Review before go-live | Settings → Policies | Finance |
| 3 | Base currency and financial year | Chosen at sign-up; 1 April | Settings → Company | Finance |
| 4 | Categories, departments, cost centres, projects | Default categories | Settings → Categories; Settings → Departments, cost centres & projects | Admin |
| 5 | Budgets and alert thresholds | None | Budgets | Finance |
| 6 | **Spending requests**: switch on, validity days, tolerance %, over-spend action (warn/block), finance threshold, reference prefix | On for Trial/Growth/Business plans; 30 days; 0 % tolerance; warn; prefix `SR-` | Settings → Features, Settings → Spending requests & renewals | Finance |
| 7 | **Subscriptions & renewals**: switch on, default reminder days | On for Trial/Growth/Business plans; 60/30/14/7/0 days | Settings → Features, Settings → Spending requests & renewals | Finance |
| 8 | Who can manage supplier subscriptions | Company Admin and Finance Admin (Auditor can view) | Settings → Roles & permissions | Admin |
| 9 | MFA for privileged roles | Required | Cannot be switched off | — |
| 10 | Upload size limit | 15 MB | Settings → Company | Admin |
| 11 | AI receipt reading | On when the platform has a key | Settings → Features | Admin |
| 12 | Retention periods | Placeholders | Settings → Data, privacy & email | Accountant / Legal |
| 13 | Email notifications | On (in-app always on) | Profile | Each user |
| 14 | Privacy notice for employees | — | HR / DPO | HR / Legal |

**Important:** Sanqo Expense records expenses, requests and supplier subscriptions. It does not
decide tax treatment, does not cancel contracts with suppliers and does not make payments.
Confirm accounting and contractual matters with your accountant and legal adviser.
