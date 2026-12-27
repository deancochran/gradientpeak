# GradientPeak

GradientPeak is a product monorepo for the web app, mobile app, shared UI, backend APIs, and core training logic.

## What lives here

- `apps/web` contains the active web product.
- `apps/mobile` contains the mobile product.
- `packages/api` contains backend procedures and server-side application logic.
- `packages/core` contains shared domain logic and calculations.
- `packages/ui` contains reusable UI components.
- `packages/db` contains database-related code and local data tooling.

## Getting started

Install dependencies:

```bash
mise trust
mise install
pnpm install
```

Start local development:

```bash
pnpm dev
pnpm dev:web:scan
```

Use package-specific entrypoints when you only need one surface:

```bash
pnpm --filter web dev
pnpm --filter mobile dev
pnpm self-host:up
```

Run the main validation commands before opening a PR:

```bash
pnpm knip
pnpm knip:full
pnpm check-types
pnpm lint
pnpm test
```

## Development workflow

1. Create a focused branch for one change.
2. Make the smallest change that solves the problem.
3. Run the relevant checks locally.
4. Open a PR with a short summary of the user-facing outcome.

### Native-first testing: fast feedback, unchanged gates

Use the existing package runners, not a second test planner. Run commands below
from the repository root; test/source paths are relative to the selected package.
Start at the lowest layer that proves the behavior, then widen for consumers and
runtime boundaries. A passing selection is not feature or release acceptance.

| Tier | Required evidence |
| --- | --- |
| Iteration | Explicit test file or related-source tests in the owning runner; inspect the selected files and counts. |
| Feature integration | Owner tests/types plus affected consumers, shared-contract checks, and relevant browser/native journeys. Review omissions before running an affected task graph. |
| Broad regression | Existing `pnpm quality:agent` (`check`, `check-types`, `test`, `knip`), plus required build, mobile Jest, parity and runtime suites for the change. |
| Release | Exact candidate's complete required CI and independent runtime/review evidence. Focused runs never replace required gates or approval. |

#### 1. First useful result

```bash
# Pure logic: one file, then source-related tests (one-shot, not watch mode).
pnpm --filter @repo/core exec vitest run duration/__tests__/duration.test.ts
pnpm --filter @repo/core exec vitest related duration/format.ts --run

# Native component orchestration under Node; no device/build needed.
pnpm --filter mobile test:jest --runTestsByPath 'app/(external)/__tests__/auth-error.jest.test.tsx'
pnpm --filter mobile test:jest --findRelatedTests 'app/(external)/auth-error.tsx'
```

For other Vitest owners use `pnpm --filter <owner> exec vitest run <test-file>`.
Mobile `test` is Vitest; `test:jest` is separate. Shared UI has `test:web` and
`test:native`; its `test` runs both. Keep their existing configs and environments.
Do not pass Vitest flags through a mixed runner script such as UI `test`.

Keep the first failure, exit code and full diagnostics visible. Do not add
`--passWithNoTests`, suppress failures with `|| true`, update snapshots, or use
retries to turn iteration failures into acceptance. With `tee`, use
`set -o pipefail` so a log writer cannot hide a failed test.

#### 2. Select packages and consumers before widening

Choose the comparison SHA for the actual feature, not a moving/default branch.
The following is an example baseline, not a permanent project default:

```bash
BASE=296029a44451bc1be7afd0493a73e0b79b666da5
git cat-file -e "$BASE^{commit}" &&
  git merge-base --is-ancestor "$BASE" HEAD &&
  git diff --name-only "$BASE"
git status --short

# PLAN ONLY: changed packages plus transitive dependents.
pnpm --filter "...[$BASE]" --fail-if-no-match list --depth -1

# PLAN ONLY: includes task prerequisites; inspect packages, commands and tasks.
TURBO_SCM_BASE="$BASE" pnpm exec turbo run test check-types --affected --dry=json
```

Stop if the base/history checks fail; obtain the correct history or explicitly
select the owner and all known consumers. Inspect untracked files separately:
Git-based selection is not evidence that new, untracked files are covered.
Do not continue from a failed preflight into execution. For a committed
candidate, also pin `TURBO_SCM_HEAD` to its exact SHA; for working-tree iteration,
leave it unset and inspect the diff and selection.

The `...` prefix includes dependents, not just the changed package. For example,
`pnpm --filter '...@repo/core' --fail-if-no-match list --depth -1` includes core,
API, UI, web and mobile. A mobile-only source change selects mobile, not web.
Inspect manifests and imports too: undeclared dependencies, dynamic loading,
generated contracts and root configuration can defeat a package graph.

After reviewing the plan and prerequisites, run existing tasks, for example
`CI=1 pnpm --filter "...[$BASE]" --fail-if-no-match test`, or
`CI=1 TURBO_SCM_BASE="$BASE" pnpm exec turbo run test check-types --affected`.
These are **integration commands**, not promises of offline safety or a quick
loop. Turbo `test` depends on `^build` here: even a mobile-only plan includes the
DB package's `tsc` build. Do not remove prerequisites to make timings look better.
Mobile Jest still needs its own command; root `pnpm test` does not run it.

**Empty is not green.** pnpm's `--fail-if-no-match` rejects zero packages, but
Turbo can successfully produce zero tasks. Inspect nonempty expected packages
and runnable commands before execution, and nonzero expected test counts after
execution. Test-name filters can also select files but no cases. A docs-only
change may legitimately need no runtime tests; record that reason explicitly.
For a code change, zero or surprising selection means explicit file targeting
or broader owner/consumer suites, not a no-tests success override.

Related-source selection is an iteration aid, not coverage proof. Vitest follows
static imports, including literal `import('./file')`, but not computed
`import(variable)`; Jest also relies on a discoverable dependency graph. Widen
for shared exports/schema changes, dynamic imports, missing Git history, root
tooling/configuration, or consumers absent from the plan. Run appropriate
consumer tests/types and affected journeys, not just the changed library's tests.

#### 3. Focus runtime proof only when its prerequisites are authorized

```bash
# Collection only: no browser journey has executed.
pnpm --filter web test:e2e e2e/specs/smoke.spec.ts --project='Desktop Chrome' --list
# Actual browser journey; requires approved app, browser and disposable actors/DB.
pnpm --filter web test:e2e e2e/specs/smoke.spec.ts --project='Desktop Chrome' --retries=0
# Actual named native journey; requires an approved built client/device/fixtures.
pnpm --filter mobile test:e2e:flow .maestro/flows/main/auth_navigation.yaml
```

Read the owning app's setup first. Web setup can seed data, and smoke specs can
skip without credentials; collection or a skipped suite is not runtime proof.
The Maestro wrapper prepares device forwarding and launches the app: it is not
a harmless syntax checker. Do not build, launch, seed, or change services merely
to satisfy a selector. Missing authority/prerequisites blocks that layer only.
Preserve first-attempt failures and report retry/flaky results separately.

#### Measurement and limits

At base `296029a4`, Linux/Node 24.18.0, pnpm 10.33.0, Turbo 2.6.3,
Vitest 4.0.18, Jest 29.7.0 and Playwright 1.58.2 were inspected. One local
offline sample measured the core file above at **0.761 s wall / 3 passed** versus
**9.351 s / 126 files, 775 passed, 1 existing skip** for
`pnpm --filter @repo/core exec vitest run --maxWorkers=2`.
The related core command with the same two-worker limit took **3.764 s /
26 files, 120 passed**. Mobile Jest file/related runs took **0.880 / 0.856 s**,
each with two passing tests. These are single sequential samples, not a
benchmark guarantee or equivalent coverage; no cache settings were changed.

The core file gave a useful answer about 12 times sooner than the whole owner
suite. CI run [47650318411](https://github.com/deancochran/gradientpeak/actions/runs/47650318411)
and Validate run [47650318462](https://github.com/deancochran/gradientpeak/actions/runs/47650318462)
passed at the same base in 126/125 seconds overall; different hardware and scope
make those context, not a local speedup comparison. Both executed `check:ci`,
`check-types`, and `test`. Validate additionally ran build and mobile Jest;
its DB/API runtime jobs were skipped for unchanged paths. CI also has dev,
merge-group and manual triggers; Validate covers all PRs and main pushes.
Pre-push repeats types/tests but also runs `check` and `knip`; pre-commit fixes
staged files with Biome. Repeated commands do not imply interchangeable gates.
No hooks, CI, runner configuration, tests or release requirements are changed.

Native syntax references: [pnpm filtering](https://pnpm.io/10.x/filtering),
[Turbo affected](https://turborepo.com/docs/reference/run#--affected),
[Vitest CLI](https://vitest.dev/guide/cli),
[Jest 29.7 CLI](https://jestjs.io/docs/29.7/cli),
[Playwright CLI](https://playwright.dev/docs/test-cli),
[Maestro CLI](https://docs.maestro.dev/maestro-cli/maestro-cli-commands-and-options).
Confirm the installed version's help before adopting newer documented options.

## Multi-Agent Workflow

- Keep orchestration and review in the root checkout.
- For medium and large efforts, use one Worktrunk worktree per bounded lane under `~/GradientPeak/.worktrees/<branch>`.
- Keep all GradientPeak worktrees inside the repo-local `.worktrees/` directory.
- Use branch names shaped like `spec/<spec-slug>/<lane>` for multi-lane efforts.
- Require merge packets and a fan-in owner before integrating parallel lane outputs.

## Where to go next

- `apps/web/README.md` covers web-specific setup and commands.
- `apps/mobile/README.md` covers mobile-specific setup, testing, and E2E entrypoints.
- `packages/db/README.md` covers database ownership and local DB tooling.
- `provider-onboarding.md` documents the recommended flow for onboarding a new third-party provider starting from the current Wahoo-first setup.

Environment files should live with the owning app or package, not at the repo root.

Git hooks are managed with `lefthook` and install automatically from `pnpm install`.

## Important notes

- Keep shared business logic in `packages/core` when it should work across apps.
- Keep backend and data access changes aligned with `packages/api` and `packages/db`.
- Prefer small, reviewable changes over broad refactors.
- Treat the README as a high-level guide, not a full internal handbook.
- Production web deployment now targets the TanStack Start app in `apps/web`.
