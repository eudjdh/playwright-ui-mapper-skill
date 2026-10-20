# Security And Data Boundaries

## Modes

### Read-only

Allowed:

- Navigate routes and safe links.
- Open and close informational dialogs, drawers, accordions, and tabs.
- Scroll, resize, and inspect accessibility state.
- Read console and network metadata.

Forbidden:

- Submit forms.
- Upload files.
- Trigger AI, payment, email, export, deployment, or long-running jobs.
- Change preferences or feature flags.
- Create, update, archive, or delete business data.

### Isolated-write

Allowed only with explicit approval and a dedicated test environment or test
tenant. Every created resource needs a unique run marker, immediate cleanup
registration, `finally` cleanup, and a read-back proving deletion or restoration.

### Full-flow

Use only when the user explicitly accepts external effects and costs. Document
all irreversible or resource-intensive operations before execution.

## Authentication

- Prefer environment variables, API login, or a dedicated setup project for CI.
- Manual login may bootstrap discovery in a headed browser.
- `ui-mapper auth` stores state only in the ignored `e2e/.auth/` directory and
  keeps at most five timestamped backups. Backups contain paths and timestamps,
  never credentials.
- Treat storage state as a credential because it may contain cookies and tokens.
- Do not print secrets or include them in CLI arguments when a safer environment
  or prompt mechanism exists.
- `form-env` reads credentials from the environment variables named by the flow.
  `requiredEnv` fails loudly when a variable is missing; it never skips a test.

## Evidence

Screenshots, traces, videos, accessibility snapshots, and network logs may
contain names, contracts, tokens, internal URLs, and customer data. Keep them
ignored by default and apply the target organization's retention policy.

The ignore list covers `**/evidence/`, `**/.auth/`, `**/reports/`,
`**/*.draft.yaml`, `**/*.observed.page.yaml`, `**/profiles/`, `**/videos/`, and
trace archives. Being ignored by git does not make evidence safe to retain.

## Generated Files

- `*.spec.ts` and `*.auth.setup.ts` are generated and safe to commit; they carry
  content hashes, not secrets.
- `e2e/support/ui-mapper-runtime.ts` is vendored once and may be extended. It
  must not contain credentials or target-specific URLs.
- Draft and observed maps are derived from a live page and are ignored.

## External Targets

Explore only systems the user is authorized to test. Use a descriptive target
alias in committed assets; inject the actual base URL at runtime. Never publish
private hostnames, IP addresses, credentials, or production records in this
Skill repository.
