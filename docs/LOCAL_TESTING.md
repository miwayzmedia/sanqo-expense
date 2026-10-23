# Test Sanqo Expense on your Mac

This runs the complete app on your own computer: sign-up, email confirmation, invitations, receipts, approvals, reimbursements and the Sanqo platform console. Nothing is public and nothing touches a live system. Every email goes to a local inbox, so nobody is ever emailed.

## 1. Install three things (one-off, about 15 minutes)

1. **Docker Desktop**. Download it from <https://www.docker.com/products/docker-desktop/>, choosing "Mac with Apple chip". Open it and wait until it shows **Running**.
2. **Node.js LTS**. Download it from <https://nodejs.org> and run the installer.
3. **Terminal**. This is already on your Mac: press ⌘ + Space and type "Terminal".

The Supabase command-line tool is downloaded automatically the first time you run the script below.

## 2. Start it

In Terminal, go to the project folder and run the start script. For example, if the folder is in Documents:

```bash
cd ~/Documents/sanqo-expense
./scripts/local.sh start
```

The first run downloads the database containers and installs packages, which takes **5 to 15 minutes**. Later runs take under a minute. Leave this Terminal window open while you test, and press **Ctrl + C** when you have finished.

| What | Address |
|---|---|
| The app | <http://localhost:3000> |
| Email inbox (confirmation links, invitations, notifications) | <http://127.0.0.1:54324> |
| Database viewer (Supabase Studio) | <http://127.0.0.1:54323> |

Use `localhost:3000`, not `127.0.0.1:3000`, for the app. The cross-site protection only trusts the configured address.

## 3. Things to try

### A. Sign up as a new company (the real customer journey)

1. Open <http://localhost:3000/signup> and sign up with any email address, for example `you@example.com`.
2. Open the **email inbox**, open "Confirm your Sanqo Expense account" and click the button.
3. Create your company. As Company Admin you'll be asked to set up two-step verification. Scan the QR code with an authenticator app such as Google Authenticator, Microsoft Authenticator or 1Password.
4. Go to **Settings → People → Invite people** and invite `employee@example.com`. Open the invitation from the email inbox in a **private browser window**, create that login and join.
5. As the employee, add an expense with a receipt (any photo or PDF) and submit it. Then approve it as the admin, and add it to a reimbursement batch under **Reimbursements**.

### B. Explore with ready-made demo data

Open a **second** Terminal window and run:

```bash
cd ~/Documents/sanqo-expense
./scripts/local.sh demo      # creates two fictional companies with sample expenses
./scripts/local.sh logins    # lists the demo logins (password: Demo-Password-2026)
```

The demo admins use two-step verification. When the app asks for a code, run, for example, `./scripts/local.sh code olivia` and type the 6-digit number it prints.

| Login | What you'll see |
|---|---|
| olivia | Company Admin of Northwind Studio: settings, workflows, features, billing, audit log |
| fiona | Finance: reimbursements, budgets, reports |
| marcus | Approver who also belongs to a second company (try the company switcher) |
| ella, tom | Employees with drafts, returned, approved and reimbursed claims |
| hugo | Company Admin of a second company, Harbour Logistics (euros) |
| platform | Sanqo platform staff: open <http://localhost:3000/platform> |

### C. Spending requests and supplier subscriptions

1. Sign in as **ella** and open **Spending requests**. One request is approved and partly claimed; open it to see the usage bar, the timeline and **Create expense from request**.
2. Create a new request (for example £300 for a monitor) and submit it. Sign in as **marcus** and approve it under **Approvals → Spending requests**.
3. Sign in as **fiona** and open **Budgets**: the approved amount appears under *Pre-approved* and reduces *Available*. Claim an expense from the request as ella and check the commitment goes down rather than being counted twice.
4. As **fiona**, open **Subscriptions & renewals**: the dashboard, calendar, upcoming renewals, supplier spending and insights (two Zoom subscriptions are flagged as possible duplicates).
5. Add a subscription and try typing a card number into the notes: it is refused. Card details are never stored.

## 4. What is switched off locally

- **AI receipt reading.** Receipts still upload, but fields aren't filled in automatically. To try it, open `.env.local` in the project folder, add your own Anthropic key on the `ANTHROPIC_API_KEY=` line, then stop (Ctrl + C) and start again. Keep the key in that file only: never paste it into a chat or email.
- **Card payments (Stripe).** The billing page explains that billing isn't configured. Trials and plan limits still work.
- **Real email delivery.** Everything goes to the local inbox instead.

## 5. Useful commands

| Command | What it does |
|---|---|
| `./scripts/local.sh start` | Start everything (safe to run again) |
| `./scripts/local.sh stop` | Stop the database containers to free memory |
| `./scripts/local.sh reset` | Wipe all local data and start fresh |
| `./scripts/local.sh demo` | Add the demo companies (run after a reset) |

## 6. If something goes wrong

- **"Docker is installed but not running".** Open Docker Desktop, wait for **Running**, and try again.
- **"Port … is already allocated".** Another app is using one of the ports. Run `./scripts/local.sh stop`, quit other local servers, and start again.
- **"permission denied: ./scripts/local.sh".** Run `chmod +x scripts/local.sh` once.
- **The sign-in code isn't accepted.** Codes change every 30 seconds. Run the `code` command again and type it straight away.
- **Anything else.** Copy the last 20 lines of the Terminal output into the chat. They never contain passwords, but check before you paste.
