<p align="center">
  <img src="screenshots/dashboard.png" alt="Lasagna Dashboard" width="900" />
</p>

<h1 align="center">Lasagna</h1>

<p align="center">
  <a href="#how-it-works">How it works</a> ·
  <a href="#features">Features</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#tech-stack">Tech Stack</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#self-hosting">Self-Hosting</a>
</p>

---

You want to manage your finances and get help. You don't want companies to sell your data or use it to train AIs. Enter LasagnaFi, a tool to help you keep your finances private while sharing anonymized data to get tailored financial insights. The AI sees numbers and patterns, never your name, account numbers, or any other personally identifiable details.

LasagnaFi is not a budgeting app, in fact if you're just looking for budgeting this is the wrong app. Lasagna is meant to give you extremely personalized insights across Debt Payoff, Retirement, Taxes and Portfolio Composition.

---

## How it works

**1. Connect your data sources**
Connect bank accounts via Plaid or enter balances manually. All accounts, holdings, and transactions live in a private database. Never shared with AI providers.

**2. The dashboard shows you personalized info**
The dashboard show you a comprehensive financial snapshot, not just spending like most budgeting apps, but debt payoff, taxes, retirement and portfolio composition. See [Features](#Features) below for a full list of all functionality.

**2. You ask a question**
Ask anything in plain English: "Am I saving enough for retirement?" or "Should I pay down debt or invest?" Lasagna pulls the relevant numbers from your database and assembles context for the AI.

**3. The AI gets anonymous context**
Before anything reaches the AI, identifying information is stripped. It sees balances, allocations, and spending patterns, never your name, which bank you use, or account numbers.

**4. You get a real answer**
AI responds with personalized, actionable advice based on your actual numbers. You can drill down, follow up, and ask anything.

---

## Features

### Dashboard
Your complete financial picture at a glance. Net worth over time, cash, investments and savings balances, monthly income and spending, goals progress, and action items.

### Actions
Action items generated across every area of your finances, prioritized by urgency. Covers spending patterns, debt, tax opportunities, portfolio imbalances, and behavioral insights. Grouped by urgency with one-tap navigation to the relevant page.

### Financial Priorities (Your Lasagna Layers)
The financial journey everyone goes through, from stabilizing your finances to financial independence. The system figures out where you are and tells you what to focus on next.

### Retirement Planning
Interactive retirement modeling with age and spending sliders, FIRE number calculation, portfolio projection charts, and a retirement readiness meter. Pulls directly from your live account balances.

### Monte Carlo Simulations
 Stochastic simulations modeling your probability of success across retirement. Fan charts (p5–p95), spaghetti charts, final value histograms, and historical backtesting against every market period since 1928, including 2008, the Great Depression, and stagflation.

### Portfolio Analysis
Aggregate all holdings across accounts. Drill down by asset class, sub-category, or individual ticker. Interactive donut, bar, and treemap charts. Blended historical return calculations with 175+ tickers mapped to asset categories.

### Spending Tracker
Monthly expense breakdown by category with 6-month trend charts and full transaction history (searchable, filterable, paginated). Synced automatically via Plaid or entered manually.

### Debt Management
Complete debt overview with APRs, avalanche vs. snowball payoff comparison, days-to-debt-free timeline, and total interest savings calculation. Syncs payoff dates and interest rates directly from Plaid where available.

### Tax Strategy
Tax optimization recommendations based on your specific situation: Roth conversion opportunities, 0% LTCG bracket harvesting, HSA optimization, asset location, and 401k contribution gap analysis. Upload tax documents for AI-assisted extraction and analysis, zero data retention.

### Goals
Track financial goals with progress bars, preset templates, inline editing, and completion tracking.

### AI Chat
Ask anything about your finances in plain English. 12 specialized financial tools let the AI read your accounts, run projections, and give personalized recommendations. All using anonymous data. Your conversation history stays in your database, not the AI provider's.

---

## Screenshots

<table>
  <tr>
    <td align="center"><strong>Dashboard</strong></td>
    <td align="center"><strong>Actions</strong></td>
  </tr>
  <tr>
    <td><img src="screenshots/dashboard.png" alt="Dashboard" /></td>
    <td><img src="screenshots/actions.png" alt="Actions" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Your Layers</strong></td>
    <td align="center"><strong>Retirement Plan</strong></td>
  </tr>
  <tr>
    <td><img src="screenshots/priorities.png" alt="Your Layers" /></td>
    <td><img src="screenshots/retirement.png" alt="Retirement" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Retirement (Advanced)</strong></td>
    <td></td>
  </tr>
  <tr>
    <td><img src="screenshots/retirement-advanced.png" alt="Retirement Advanced" /></td>
    <td></td>
  </tr>
  <tr>
    <td align="center"><strong>Portfolio Analysis</strong></td>
    <td align="center"><strong>Spending Tracker</strong></td>
  </tr>
  <tr>
    <td><img src="screenshots/portfolio.png" alt="Portfolio" /></td>
    <td><img src="screenshots/spending.png" alt="Spending" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Debt Management</strong></td>
    <td align="center"><strong>Tax Strategy</strong></td>
  </tr>
  <tr>
    <td><img src="screenshots/debt.png" alt="Debt" /></td>
    <td><img src="screenshots/tax.png" alt="Tax Strategy" /></td>
  </tr>
</table>

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite, Tailwind CSS, Recharts, Vega-Lite, Framer Motion |
| Backend | Hono (Node.js), TypeScript |
| Database | PostgreSQL 16, Drizzle ORM |
| Auth | Custom JWT (bcrypt + sessions) |
| AI | OpenRouter (model-agnostic) |
| Banking | Plaid API |
| Deployment | Docker |

---

## Quick Start

### Prerequisites

- Node.js >= 20
- pnpm >= 9
- PostgreSQL (or Docker)

### With Docker (recommended)

```bash
git clone https://github.com/dmanjunath/lasagna.git
cd lasagna

cp .env.example .env
# Fill in: ENCRYPTION_KEY, and optional Plaid/OpenRouter credentials
# (see .env.example for all variables)
#
# Note: this defaults to MULTI_TENANT=false, which makes every account that
# signs up an admin. That suits a personal install. Change it before anyone
# else can reach your instance. See "Admin access" below.

docker compose up
```

The app will be available at `http://localhost:5173`.

### Without Docker

```bash
pnpm install

# Start a local PostgreSQL instance, then:
pnpm db:push      # apply schema
pnpm db:seed      # load sample data (optional)

pnpm dev          # API on :3000
pnpm dev:web      # Web on :5173 (separate terminal)
```

### Seed Sample Data

```bash
pnpm db:seed --preset=negative   # debt climber, $-60k net worth
pnpm db:seed --preset=100k       # early builder, $100k
pnpm db:seed --preset=750k       # accumulator, $750k
pnpm db:seed --preset=1.8M       # pre-retiree, $1.8M
pnpm db:seed --preset=4M         # high net worth, $4M
```

---

## Self-Hosting

### Environment Variables

| Variable | Description | Required |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection string | Yes |
| `ENCRYPTION_KEY` | 32-byte hex key for encrypting Plaid tokens (`openssl rand -hex 32`) | Yes |
| `PLAID_CLIENT_ID` | Plaid API client ID | Optional |
| `PLAID_SECRET` | Plaid API secret | Optional |
| `PLAID_ENV` | `sandbox`, `development`, or `production` | Optional |
| `OPENROUTER_API_KEY` | OpenRouter key for AI chat | Optional |
| `MULTI_TENANT` | Tenancy mode. Set to `false` for a personal install where every account is an admin. See [Admin access](#admin-access). | Optional |

Plaid is required only if you want live bank account syncing. Without it, you can still use the app by entering balances manually. The AI chat feature requires an OpenRouter API key.

### Admin access

The admin console (`/admin`) shows every user on the deployment, their plan, their
spend, and controls to pause, comp, or delete them. Who gets it is decided by
`MULTI_TENANT`, and by nothing else:

| `MULTI_TENANT` | Mode | Who becomes an admin |
|---|---|---|
| `false` | Single tenant | **Every account created.** Meant for a personal install where you are the only user. |
| Anything else, including unset | Multi tenant (default) | Nobody. Signing up never grants admin. |

Only the exact string `false` opts in. `FALSE`, `0`, an empty value, or a typo all
read as multi tenant, so a misconfigured deployment fails toward no access rather
than handing the console to whoever signs up next.

`.env.example` ships `MULTI_TENANT=false`, because the common case for a cloned
repo is one person running it for themselves. **Change it before you let anyone
else sign up.** The API prints the resolved mode on every boot, so you can check
which one you are in:

```
Tenancy: SINGLE-TENANT (MULTI_TENANT=false). Every new signup becomes an admin.
```

On a multi-tenant deployment, promote an operator from the admin console
(**Administrator → Make admin** on a user), or by setting `users.is_admin = true`
in the database for the first one. The console re-reads `users.is_admin` from the
database on every request, so granting or revoking access takes effect immediately
rather than at the user's next login.

### Deployment

```bash
pnpm build           # builds all packages
pnpm typecheck       # type-check everything
pnpm lint            # lint
pnpm --filter @lasagna/core test   # unit tests
```

### Yearly rules refresh

Contribution limits, Roth IRA income limits and tax figures change each year.
They live in one version-controlled file, `packages/core/src/rules/financial-rules.json`,
described by `financial-rules.schema.json` beside it. A change to a figure is a
change to that file, reviewed in a PR like any other. The file is grouped by
year, then rule id (`years["2026"]["401k.elective_deferral"]`), with timeless
planning rules under `planning` and each rule naming a key under `sources`.

The refresh is a GitHub Actions workflow in this repo,
`.github/workflows/rules-refresh.yml`. It runs on the 1st of each month from
February to October and daily from November to January, when the IRS publishes
next year's figures. Each run reads the IRS newsroom releases and the SSA wage
base page for the year, has a model read the figures, and checks each rule
against its latest earlier year (same shape, within 25%, tables in order).
Rules that pass are added under the new year. Earlier years are never edited.
When the file changed, the workflow opens a PR here with a summary of every
rule: added, changed, unchanged, failed (with the problems) or not published
yet, each with its source. Nothing reaches the app until that PR is merged. The
HSA limits are published only in a PDF, so they are added by hand.

The workflow pushes its branch and opens the PR with the built-in GitHub token.
To set it up:

1. Add one repository secret, `OPENROUTER_API_KEY`: the OpenRouter key the figures are read with.
2. Turn on "Allow GitHub Actions to create and approve pull requests" in Settings > Actions > General.
3. Push the workflow file yourself. The local `gh` token lacks the `workflow` scope, so a push from a tool using it is refused.

A PR opened with the built-in token does not run CI. Rerun the Tests workflow
by hand, or push an empty commit to the PR branch, before merging.

No Cloud Scheduler job and no database are involved.

Locally, `pnpm -F @lasagna/api rules:refresh [--year 2027] [--extractor claude-cli|openrouter] [--dry-run] [--summary-out summary.md]`
runs the same refresh and edits the file in your working tree. The year defaults
to next year and the extractor to your Claude Code CLI. `--dry-run` prints the
summary and writes nothing.

---

## Contributing

Issues and PRs are welcome. Please open an issue first for significant changes.

---

> **Disclaimer:** Lasagna is a personal finance tool, not licensed financial advice. All projections and recommendations are for informational purposes only.
