# Browser (e2e) tests

Install Chromium once with `npx playwright install chromium`.

## Critical flows (CI)

`critical-flows.spec.ts` covers sign-in, creating a document, typing +
autosave in the editor, sharing with another user, and uploading a file to
Drive. It runs in CI (`.github/workflows/e2e.yml`) and locally with:

```sh
npm run build
npm run test:e2e:critical
```

By default Playwright starts the production build itself
(`scripts/e2e-server.mjs`, port 3100, override with `E2E_PORT`) against a
throwaway SQLite data dir (`test-results/e2e-data`, wiped on every run) and
refuses to reuse an already-running server, so the run always starts from a
fresh install and never touches real data. The spec seeds through the public
API only: first admin via the setup flow (`EP_SETUP_TOKEN=e2e-setup-token`),
Docs module enabled, second account created as admin. On failure, trace,
screenshot and video land in `test-results/e2e-artifacts/` and the HTML
report in `playwright-report/` (both uploaded as CI artifacts).

To run against an instance you started yourself instead:

```sh
PLAYWRIGHT_BASE_URL=http://localhost:3100 npm run test:e2e:critical
```

That instance must either be fresh (the spec creates the first admin with
`E2E_SETUP_TOKEN`, default `e2e-setup-token`) or already contain the seeded
`e2e-admin@e2e.test` / `e2e-peer@e2e.test` accounts. Never point it at an
installation with data you want to keep.

## Passkey / message-undo tests (dev instance only)

`passkeys.spec.ts` and `message-undo.spec.ts` seed through `/api/seed`, which
is disabled in production, so they need a dev instance selected explicitly:

```sh
MAILFLARE_TEST_STATE_PATH="$(mktemp -d)" npx vp dev . --port 3002 --strictPort
PLAYWRIGHT_BASE_URL=http://localhost:3002 npm run test:e2e -- tests/e2e/passkeys.spec.ts
```

On a clean instance the suite calls `POST /api/setup/prepare` once before the
first test, so the schema exists before the demo account is reset. The route
applies the bundled migrations and must answer 200, or 403 when an admin
already exists. A 503 means the server's setup checks are not met, for example
a missing `CF_TOKEN` in `.dev.vars`; the run fails instead of continuing
without a seeded account.

Use a disposable local instance: the tests reset `admin@example.com` before and
after each scenario, deleting its passkeys, sessions, and other account data.
They leave the demo password `demo-password-change-me` usable afterward. Do not
point them at an installation containing data you want to keep. Avoid concurrent
runs against the same instance or test-output directory.

The passkey tests use Chromium's virtual authenticator; no physical security
key is needed. They cover desktop and mobile web, not native mobile
applications.
