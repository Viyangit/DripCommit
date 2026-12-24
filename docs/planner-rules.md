# Planner rules

`dripcommit plan` splits the project into commits with fixed rules in `packages/core/src/application/planner/heuristicPlanner.ts`. There is no AI involved (see [ADR 004](adr/004-rule-based-planner.md)). The same files always produce the same plan.

Secret files, secret-looking content, build output (`dist`, `build`, `coverage`, …) and generated files are skipped before planning.

## 1. Every file gets one category

Checked in this order; the first match wins.

| Category | Matches |
|---|---|
| scaffold | Root manifests, lockfiles and config (`package.json`, lockfiles, `tsconfig*.json`, `.gitignore`, ESLint/Prettier/Vite/Jest configs, `Dockerfile`, `pyproject.toml`, `go.mod`, `Cargo.toml`, …) and the `.github`, `.vscode`, `.cursor`, `.devcontainer`, `.husky`, `.circleci` folders |
| tests | Anything under a `test`, `tests`, `__tests__`, `spec`, `specs` or `e2e` folder, and `*.test.*`, `*.spec.*`, `*_test.*`, `test_*.py` files |
| docs | The `docs`/`doc` folders, root `README`, `CHANGELOG`, `LICENSE`, `CONTRIBUTING`, etc., and any `*.md`, `*.mdx`, `*.rst`, `*.adoc` |
| source | The `src`, `lib`, `app`, `server`, `client`, `api`, `cmd`, `internal`, `pkg`, `packages`, `apps`, `components`, `pages`, `routes`, `bin` folders, and code files in the root |
| other | Everything else |

## 2. Commits follow category order

scaffold → source → other → tests → docs.

- **scaffold**, **tests** and **docs** are each one commit.
- **source** and **other** get one commit per top-level folder.
  - Source folders go `src`, `lib`, `app`, then the rest alphabetically. Root code files join the first source folder.
  - Other folders go alphabetically; their root files come first as their own commit.

## 3. Size limits

- A commit with more than 15 files splits by subfolder. Small neighbouring subfolders are packed back together up to 15 files. A subfolder that had to be split is never packed together with its neighbours.
- A folder with more than 15 files directly inside it, and no subfolders, stays one commit.
- A plan never has more than 30 commits. Above that, the smallest neighbouring pair in the same category is merged until it fits.
- An empty project is rejected (`NOTHING_TO_PLAN`) instead of producing an empty plan.

## 4. Messages

| Category | Message |
|---|---|
| scaffold | `chore: add project tooling` |
| source | `feat: add <folder>`, e.g. `feat: add src/api` |
| other | `feat: add <folder>` if it contains code, otherwise `chore: add <folder>` |
| tests | `test: add tests`, or `test: add tests for <folder>` when they all sit under one non-test folder |
| docs | `docs: add README and docs`, `docs: add README`, or `docs: add documentation` |

If two commits end up with the same message, the second and later get ` (part 2)`, ` (part 3)`, …

## 5. Verification

Each commit gets a verification key, turned into a command using the scripts in the root `package.json`:

| Category | Key | Command |
|---|---|---|
| scaffold with root `package.json` | install | `npm install` |
| source / other with code files | build | `npm run build` only if a `build` script exists |
| tests | test | `npm test` only if a `test` script exists |
| everything else | none | none |

If the script doesn't exist, the command is `none`, so a project without a build step is never asked to run one. You can still edit any commit's `verificationCommand` in `.drip/plan.json` before `approve`.
