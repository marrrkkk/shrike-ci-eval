# Shrike CI — real-developer evaluation report

**Date:** 2026-12-16 · **Tester account:** marrrkkk (GitHub) · **Product under test:** Shrike 1.9.0 (`getshrike` npm, `getshrike/shrike` GitHub Action, `shrike ci install`)
**Test repo:** https://github.com/marrrkkk/shrike-ci-eval (private scratch fixture, created for this eval)
**Method:** used it exactly like a new developer would — `shrike ci install`, copy the generated workflow into a repo, open PRs — then fixed one problem at a time like a user debugging config would. Every claim below is backed by a live GitHub Actions run or a local reproduction; run IDs are cited.

## TL;DR verdict

- **Core engine/CLI is genuinely good.** Locally and in CI, whole-graph PR delta correctly identifies `src/greet.ts#greet` as newly dead (trigger `removed-import`, certainty `certain`) when its only caller is removed, returns 0 newly-dead for a clean PR, and correctly ignores pre-existing dead code (`farewell`, `legacyHelper`) that plain `scan` reports. That distinction — *what this PR orphaned* — is the product's wedge and it works.
- **The GitHub Action / CI install path is broken out of the box in three independent ways**, each of which stops a new user before any value is seen:
  1. Generated workflow pins `@v1`, a tag that does not exist → the job cannot even start.
  2. Generated workflow never installs the CLI the Action requires → "shrike was not found".
  3. `fail-on` and `max-items` inputs are silently ignored on real runners (env-var spelling mismatch) → **gate mode never gates**. This is the worst kind: silent, and the user believes they are protected.
- **Fix those three (small diffs) and delta mode works well** in ~10–20 s on a small repo (most of it `npm install`), with a readable step summary.
- **Prune mode** works end-to-end (verified cleanup draft PR + receipt comment) only after fixing three undocumented things: `GH_TOKEN` env, the repo "Allow Actions to create PRs" toggle, and a check command whose binary exists on a stock runner (`init` scaffolds `pnpm …`, which isn't installed there).
- **Scales beautifully, installs badly:** on React (fork, clean PR) delta analysis itself took ~1 s with correct base/head and no false positives; the 80 s wall was `fetch-depth: 0` checkout (69 s). But the documented root `npm install` recipe ERESOLVEs on Yarn monorepos — an isolated `--prefix` install + `SHRIKE_CLI` works and should become the standard recipe.
- **One engine false-positive class found:** every `#private` class member is reported unused by `scan` (reads via `this.#field` never credited). Advisory-only, but noisy on idiomatic TS.
- **Fix order for setup ease:** (1) make `ci install` emit a workflow that runs verbatim (existing ref + bundled/install step), (2) fix hyphenated input env names, (3) upload the delta JSON as a real artifact + post/optionally comment on the PR, (4) dogfood it in this repo's own CI.

---

## What was tested and results (evidence)

### Local CLI (`shrike ci install` generator UX) — good
- `ci install --dry-run`, real install, re-run idempotency (`unchanged`), `--gate` variant: all behaved well, exit codes correct, help text clear. The generator UX itself is not the problem; the emitted YAML is.

### Test A — generated workflow verbatim (the copy-paste path) — FAILS IMMEDIATELY
- PR #1 on the eval repo with the byte-for-byte generated `.github/workflows/shrike.yml`, clean code change.
- Run **49715722498**: `##[error]Unable to resolve action getshrike/shrike@v1, unable to find version v1`
- `gh api repos/getshrike/shrike/git/ref/tags/v1` → HTTP 404. Tags present are `v1.9.0`, `v1.8.0`, … — there is no major-version `v1` tag (release process apparently never creates one).
- Zero analysis ran. A new user's first experience is a red X they cannot fix without reading source.

### Test B1 — ref fixed to `@v1.9.0`, still no install step — FAILS
- PR #2, run **49715816498**: `shrike: shrike was not found. Run npm install -D getshrike before this action, or set SHRIKE_CLI to the launcher path.`
- The Action (`packages/action/src/cli.ts`) requires a project-local `getshrike` install, `SHRIKE_CLI`, or `shrike` on PATH. The generated workflow does none of these. The docs' manual example *does* include `npm install --no-save getshrike`, but the generator — the advertised one-command path — omits it. The error message is at least actionable.

### Test B2 — fully fixed workflow, advisory, orphaning PR — WORKS
- PR #3, run **49715876903**: success. Workflow: checkout (fetch-depth 0) → setup-node 24 → `npm install --no-save getshrike@1.9.0` → `getshrike/shrike/packages/action@v1.9.0`, `fail-on: never`.
- Local replica of the same run (v1.9.0 action bundle + local CLI) produced the step summary:
  ```
  ## Shrike orphan delta
  **2** newly dead item(s).
  | `src/greet.ts#greet` | `src/greet.ts` | 3 |
  | (file) | `src/greet.ts` | — |
  ```
- Notes: (a) `npm install` added only 3 packages in ~2 s — the platform binary resolves via optional deps correctly on `ubuntu-latest`. (b) **Count double-counts:** one orphaned symbol in one orphaned file reports `count=2` (symbol + file counted separately in `delta.ts`). `max-items: 5` therefore does not mean 5 symbols.

### Test C — gate mode (`fail-on: newly-dead`), orphaning PR — SILENTLY PASSES (BUG)
- PR #4, run **49715881147**: **success** (should be failure). Action step took ~0.1 s, no findings echoed.
- Root cause found and proven three ways:
  1. `packages/action/src/inputs.ts`: `input(name)` reads `INPUT_${name.toUpperCase().replace(/-/g, "_")}` → `INPUT_FAIL_ON`, `INPUT_MAX_ITEMS`.
  2. Real runner probe (PR #6, run **49716133577**, a local JS action printing its env) shows the runner sets **`INPUT_FAIL-ON=newly-dead`** and **`INPUT_MAX-ITEMS=5`** — hyphens preserved. This matches `@actions/core` (`getInput` replaces only spaces).
  3. Local simulation with the exact v1.9.0 action bundle: underscore env → exit 1, count=2; hyphen env (what the runner sends) → **exit 0**, count=2. Gate silently off.
- Consequence: `fail-on: newly-dead` **and** `max-items` never work through the Action. Gate mode is a no-op that looks configured. Also invalid `fail-on` values are never validated in CI (fallback `"never"` masks them).
- Why tests missed it: `packages/action/test/action.test.mjs` sets `INPUT_FAIL_ON` / `INPUT_MAX_ITEMS` (underscore) in its harness — the tests encode the same wrong assumption (lines 97, 117, 128). No test ever ran against a real runner's env spelling.

### Test D — gate mode, clean PR — passes (but vacuously, given Test C)
- PR #5, run **49715896636**: success, 0 newly dead — correct outcome (pre-existing dead code ignored), though in gate mode this run cannot distinguish "clean" from "gate broken". After the inputs fix, this PR is the regression check that must stay green.

### Own-repo CI (`getshrike/shrike/.github/workflows/ci.yml`) — healthy runs, no dogfooding
- Recent runs all green. Run **49712201124** (main, post-#181): wall 2m34s; jobs: node 2m30s, package 2m12s, fixtures 2m08s, rust 1m26s, differential 53s, macOS check 33s, Windows 67s. A PR run the same day took 5m51s (cache variance).
- 6 jobs each repeat checkout + toolchain + cache + pnpm install; fine at this scale, but the heaviest cost is duplicated setup. Bigger gap: **this repo's CI never runs the Shrike Action or `shrike ci install` workflow on itself** (`grep` over `.github/workflows/` finds no Action usage) — the CI product is not dogfooded, which is exactly how the `@v1`/env bugs shipped unnoticed. There is no workflow that exercises `packages/action` against a fixture PR.

### Prune mode — works only after fixing THREE undocumented things (Tests E/F/G)
- **Test E** (docs example + ref/install fixes, init config, no token env), PR #7, run **49716233909 — failure**: `gh pr create failed: gh: To use GitHub CLI in a GitHub Actions workflow, set the GH_TOKEN environment variable`. The Action has no `token` input and the docs example sets no env, so prune mode *as documented* cannot create its PR. (It did push `shrike/cleanup-07ffadce9b18` first — but see below, that branch contained no deletion.)
- **Test F** (+ `GH_TOKEN` env), PR #8, run **49716468913 — failure**: `GitHub Actions is not permitted to create or approve pull requests (createPullRequest)`. The repo-level Settings → Actions → Workflow permissions toggle "Allow GitHub Actions to create and approve pull requests" is off by default and the docs never mention it. (Flipped it via API `PUT .../actions/permissions/workflow` with `can_approve_pull_request_reviews: true`.)
- **Underneath both:** the pushed cleanup branch was just the PR merge commit — **no deletion commit**. Cause: `shrike init` scaffolded the check as `pnpm run typecheck` (pnpm exists on the dev machine), but **pnpm does not exist on a stock `ubuntu-latest` runner** (probe PR #9, run **49716851050**: `pnpm_path=MISSING`). Check can't spawn → batch unverified/rejected → no commit. Yet `prune --pr` calls `openPullRequest()` unconditionally (prune.ts:946) even when all batches were rejected, pushing an empty cleanup branch and attempting a PR. If the token had worked, users would get a cleanup PR containing *the parent PR's own changes and no cleanup*.
- **Test G** (+ token env + npm-based check + repo permission toggle), PR #10, run **49716970885 — SUCCESS**: draft PR **#11** by `github-actions[bot]` "Shrike: remove 1 dead symbols", verified commit `bfb90a387`, receipt comment with check table (`typecheck pass/pass`), body with plan/batch/receipt hash. The end state is genuinely good — it just takes three undocumented fixes to reach. Warts: `Could not add label shrike/cleanup` warnings (labels don't exist; `gh pr edit --add-label` fails — CLI should create-or-tolerate), grammar "1 dead symbols", and the cleanup PR diff vs `main` includes the parent PR's changes (branch is built on the PR merge commit) without saying so.
- Local prune (same fixture, pnpm present) verified cleanly first try: outcome `verified`, receipt `rcpt_39c4f181…`. The engine loop is sound; the CI packaging around it is where the friction lives.

### Real repos (small → medium, so far)
- **Small — marrrkkk/temporal** (TS library, ~1.3k LOC src): PR #27, run **49717502685 — green in 11 s**, count=0. Change removed the only call of `clearOpenOperations()` (public class member) — correctly not flagged (public API membership protection). Fast, no false positives on a clean-ish PR.
- **Medium — marrrkkk/next-portfolio** (Next.js 16 app, 69 TS/TSX files, already has `getshrike ^1.8.0` devDep): PR #3, run **49717682391 — green advisory in 24 s, count=1**. PR inlined the only `revealDelay()` call site with identical `Math.min(index*0.06, 0.36)`; delta correctly reported `motion.ts#revealDelay` (local calibration: `removed-import`, `certain`, files=0 → no double-count here). Notable setup ease: **delta needed no repo `node_modules`** — workflow only installs `getshrike`; analysis runs on sources. Version-skew trap spotted: had we used `npm ci`, the Action would have driven the lockfile's older `getshrike@1.8.x` CLI under a `@v1.9.0` wrapper.
- **False positives in `scan` on temporal (verified on fresh HEAD engine):** 12 × `unused_class_member` for `BudgetCoordinator` `#private` fields that *are* read (`this.#clock.nowMonoMs()` at coordinator.ts:126/182/202, `#parentRunId` read at :216…). Root cause in code: `SelfReads` visitor (crates/shrike-syntax/src/parse/classes.rs) handles static/computed member expressions but has **no `visit_private_field_expression`**, so `this.#field` reads are never credited, while declarations *are* recorded (`#name`). Every `#private` member therefore looks unread. Diagnostics only (`removable: false`, delta unaffected), but a first `scan` on a codebase using `#private` fields (increasingly idiomatic TS) opens with a dozen bogus warnings — trust damage out of proportion to severity. Fix is small: mirror the static-member handling for private fields + regression case.

---

### External real repos (forks, small → large)
Tested on forks of public projects (PRs inside the forks; upstream untouched). Workflow = fixed advisory delta (`@v1.9.0` + CLI install) unless noted. Clean PRs must report count=0.

| Repo (fork) | Size | Result | Wall | Delta analysis |
|---|---|---|---|---|
| marrrkkk/chalk (JS lib) | ~10 source files | ✅ green, count=0 (run 49717881517) | 22 s | ≪1 s |
| marrrkkk/axios (JS lib) | 233 JS files | ⚠️ green but **vacuous** (run 49718020119) | 18 s | incomparable (see below) |
| marrrkkk/react (huge monorepo, 1.17 GB) | thousands of files | ✅ green, count=0, `incomparable: null` (run 49721525290) | 80 s | **~1 s** (artifact-verified: correct base/head commits) |

- **Axios base-ref trap (important):** axios's default branch is `v1.x`; it also has a stale `main`. The fixed workflow copied the generator's `base: origin/main`, so delta compared against the wrong lineage → `incomparable: "resolver configuration changed between base and head"` → newlyDead=0 → **green check**. Reproduced locally (same incomparable reason). Two compounding bugs: (a) the generator hardcodes `origin/main` and never detects the repo's default branch — worse, it *overrides* the Action's own smart fallback (`baseRef()` in inputs.ts falls back to `GITHUB_BASE_REF`, the actual PR base); the docs' manual example (`base: origin/${{ github.base_ref }}`) is better than the generator. (b) **Incomparable fails open:** count stays 0, so even a working gate would pass. "No deletion claim made" must not render as a green check in gate mode — fail closed (exit 1/4) or at minimum a `::warning::` annotation.
- **React install trap:** the docs recipe `npm install --no-save getshrike` at repo root dies with `ERESOLVE` on React (Yarn-managed root package.json with conflicting eslint peers) — run 49720922677 failed before analysis. Fix that worked: **isolated install** `npm install --prefix /tmp/shrike-cli getshrike@1.9.0` + `SHRIKE_CLI=/tmp/shrike-cli/node_modules/getshrike/bin/shrike.mjs` on the Action step (run 49721525290, success). The Action's `SHRIKE_CLI` escape hatch exists but is mentioned only in docs prose, never in the generator or examples. This isolated-install recipe should become *the* generated/docs recipe: it never touches the repo's dependency tree, works on yarn/pnpm/npm/monorepos, and versions the CLI independently of the lockfile (also removing the 1.8-vs-1.9 skew trap seen on next-portfolio).
- **React timing breakdown:** total 80 s = checkout `fetch-depth: 0` **69 s** (fetches every branch) + setup-node 4 s + install 2 s + **delta analysis ~1 s** + overhead. The engine is not the bottleneck — `fetch-depth: 0` is. Fetching only the base+head refs would cut large-repo CI by an order of magnitude. Engine speed at React scale with correct commits and `incomparable: null` is a genuine standout strength.
- **SARIF exists but the Action can't use it:** `shrike report --format sarif` works locally (valid SARIF 2.1.0, tool driver "Shrike", exit 1 with findings). The Action exposes only delta/prune — no report mode, no `upload-sarif` integration, so findings never reach the Security tab or PR annotations. Adding `mode: report` + SARIF upload is the highest-leverage "meet developers where they look" improvement after the gate fix.

## Bugs found, ranked

| # | Severity | Bug | Evidence |
|---|----------|-----|----------|
| 1 | **Critical** | `fail-on` / `max-items` Action inputs silently ignored (hyphen vs underscore env names) → gate mode never gates | Run 49715881147 success on orphan PR; runner probe 49716133577; local sim exit 0 vs 1 |
| 2 | **Critical** | `shrike ci install` emits `@v1` which 404s; no such tag exists | Run 49715722498; `git/ref/tags/v1` → 404 |
| 3 | **High** | Generated workflow has no CLI install step; Action requires project-local `getshrike`/`SHRIKE_CLI`/PATH | Run 49715816498 |
| 4 | Medium | Delta `count` double-counts symbol+file (1 orphan = 2 items); `max-items` semantics unclear | Local sim `count=2`; `delta.ts` sums both arrays |
| 5 | Medium | Gate mode requests `pull-requests: write` "for the PR comment" but delta mode never comments on the PR (step summary only) — permission without function; users following least-privilege reviews will ask why | `ci.ts` generator comment; no comment code in `delta.ts` |
| 6 | Medium | No artifact upload: docs say delta "uploads the JSON artifact"; `delta.ts` only writes `.shrike/action-delta.json` inside the ephemeral workspace. `delta-path` output points at a file that vanishes with the runner | `grep upload-artifact` = none in action/docs |
| 7 | Medium | Prune mode needs `GH_TOKEN`/`GITHUB_TOKEN` env for `gh pr create` (CLI spawns `gh` inheriting env); Action has no `token` input and docs example sets no env → prune PR creation fails in CI even when everything else works | `prune.ts` spawn("gh"); docs example has no env — live test E pending |
| 8 | **High** | `init`-generated check (`pnpm run typecheck`) cannot run on stock `ubuntu-latest` (pnpm MISSING) → prune batches never verify in CI, silently (Action swallows CLI stdout) | Probe run 49716851050; Tests E/F branches contained no deletion commit |
| 9 | **High** | Prune mode undocumented prerequisites stack: no `GH_TOKEN` env/`token` input in Action or docs; repo "Allow Actions to create PRs" toggle off by default; `prune --pr` opens a PR even when all batches were rejected (empty cleanup PR containing parent PR's diff) | Runs 49716233909, 49716468913; prune.ts:946 unconditional `openPullRequest` |
| 10 | Medium | `scan` false-positives every `#private` class member as unused (`this.#field` reads never credited — missing `visit_private_field_expression` in SelfReads) | temporal `scan`: 12 bogus warnings; reads at coordinator.ts:126/182/202/216; classes.rs SelfReads |
| 11 | Low | Action pins to full semver tags in docs (`@v1.9.0`) with no major-tag policy; users must hand-bump. Infra fix: publish moving `v1` tag on release, or generator pins current release tag | Tags list; release.yml (check) |
| 12 | Low | Prune PR polish: missing-label warnings (`shrike`, `cleanup` labels not auto-created), "remove 1 dead symbols" grammar, cleanup PR diff silently includes parent PR changes | Test G run 49716970885 stderr; PR #11 body |
| 13 | **High** | Generator hardcodes `base: origin/main` (defeats Action's `GITHUB_BASE_REF` fallback); wrong-base repos (axios default `v1.x`) silently compare wrong lineage → incomparable → count 0 → green | Axios run 49718020119 + local repro (incomparable: resolver configuration changed) |
| 14 | **High** | Incomparable snapshots fail open in the Action: count=0 even in gate mode; a green check claims "clean" when the truth is "unknown" | delta.ts count logic; axios repro |
| 15 | Medium | Docs/generator install recipe `npm install --no-save getshrike` at repo root breaks on Yarn/pnpm monorepos (ERESOLVE on repo's own tree) and skews CLI version to lockfile; isolated `--prefix` + `SHRIKE_CLI` recipe proven on React but undocumented in generator/examples | React run 49720922677 (fail) → 49721525290 (success) |
| 16 | Medium | Generated `fetch-depth: 0` dominates large-repo CI (69 s of 80 s on React) though delta needs only base+head refs | React run 49721525290 step timings |
| 17 | Medium | No SARIF/report mode in Action despite working `report --format sarif` in CLI — findings invisible in Security tab/PR annotations | Local sarif run OK; action.yml modes delta/prune only |

## What is actually useful (keep / invest)

1. **PR orphan delta semantics.** "Code that became dead *because of this PR*, anywhere in the graph" with trigger kind + certainty is differentiated value no linter gives. Local + CI both correct on the fixture, including the negative controls (clean PR = 0, pre-existing dead ≠ newly dead).
2. **Read-only advisory default.** `contents: read`, step-summary report, no mutation — the right default trust posture for a third-party action on PRs (fork-safe).
3. **Fork refusal in prune mode** and fail-closed event handling — correct security instinct.
4. **Deterministic engine + portable receipt story** can't be judged from delta alone, but delta output (content-addressed commits, triggers) is exactly the data a receipt needs; prune test below will show if the loop closes.
5. **Generator ergonomics** (dry-run, idempotent, refuse-to-clobber, `--gate`/`--path`/`--max-items`, next-step message) are genuinely nice — the UX shell is right, the emitted YAML payload is wrong.

## Recommendations — make setup foolproof (priority order)

### The one-minute happy path (must-fix)
1. **Fix the input env spelling.** Read both `INPUT_FAIL-ON` and `INPUT_FAIL_ON` (hyphen first — that's what the runner sets; underscore fallback keeps tests/back-compat). Same for `max-items`. Add one test that sets the *runner's* spelling. This is a ~5-line fix in `inputs.ts` and un-breaks gate mode. Effort: trivial. Value: turns a silent no-op into a working gate.
2. **Make `ci install` emit a workflow that runs verbatim.** Either:
   - publish/maintain a moving `v1` tag (standard practice; release workflow bumps it), and keep `@v1`; **and**
   - add the install steps to the generated YAML: `actions/setup-node` (or rely on runner node — but explicit is better for the CLI's `process.execPath` launcher resolution) + `npm install --no-save getshrike@<version>` pinned to the CLI version that generated the file (or `latest` with a comment). Ideally the Action could bundle/resolve the CLI itself — but until it does, the generator must include the install it knows is required.
   - Validation: a CI job in *this* repo that runs `ci install` into a fixture repo and executes the generated workflow on a PR (the missing dogfood test). This one test would have caught bugs #1–#3.
3. **Dogfood:** add the fixed workflow to this repo's own CI (advisory delta on PRs against `main`). The product that sells "CI delta" should have its own PRs report orphans. Also add an `actionlint`-style validation of the generated YAML in `ci install` tests (parse + assert the Action ref resolves? at least assert ref matches the generator's own version pattern).

### Make gate mode real and legible
4. **Post a PR comment in gate mode** (the permission is already requested and the generator comment already promises it) — sticky comment, updated per push: count, table, link to run. Alternatively drop `pull-requests: write` from the gate template until the comment exists. Don't request a permission for a feature that isn't wired.
5. **Fix counting semantics:** report `count` as newly-dead *symbols* (with files as a separate output), or document that files count too. `max-items` must mean what a user thinks it means.
6. **Upload the delta JSON as an artifact** (`actions/upload-artifact`) so `delta-path` is useful after the run, and so users can pipe it to their roadmap/burndown tooling. Docs already claim this — make it true.
7. **Add a `token` input** to the Action (defaults to `github.token` context value passed via env in examples) and set `GH_TOKEN` for the CLI spawn in prune mode. Update the prune docs example to include `env: GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}` (or better, the Action sets it internally from the input).

### Make the generated workflow correct on any repo shape (from axios/React tests)
13. **Default `base` to empty in the generator** (or `origin/${{ github.base_ref }}`): let the Action's existing `GITHUB_BASE_REF` fallback do the right thing on `v1.x`-default and `main`-default repos alike. Hardcoding `origin/main` is strictly worse than the docs' manual example.
14. **Fail closed on incomparable in gate mode:** when `delta.incomparable` is set, exit non-zero (or 4) rather than reporting count=0. Advisory mode can stay green but should emit `::warning::` so the PR check itself carries the caveat, not just the run summary nobody opens.
15. **Generate the isolated-install recipe** (`npm install --prefix …` + `SHRIKE_CLI` env, proven on React): avoids ERESOLVE on Yarn/pnpm monorepos, never mutates the user's tree, and pins CLI version independent of their lockfile. Keep the project-local resolution path as a documented alternative.
16. **Stop paying `fetch-depth: 0` on large repos:** checkout depth-1 + explicit fetch of the base ref (the Action already knows the base; it can fetch it itself). React: 69 s → ~5 s.
17. **Add a SARIF report mode to the Action** (`mode: report` + `github/codeql-action/upload-sarif`): the CLI already emits SARIF; surfacing findings in the Security tab and as PR annotations is where developers actually look. This also fixes the "gate gives no PR-visible reason" gap (recommendation 4) more cheaply than a custom sticky comment — or do both.

### Reduce prune-mode setup friction
8. **Generate CI-ready check commands:** `init` should scaffold checks using the package manager declared in `packageManager`/lockfile *and* the CI template should install that manager (corepack/pnpm setup step) — or scaffold `npm run`/`npx tsc` forms that exist on stock runners. At minimum, print a warning when the scaffolded command's binary won't exist in the generated CI workflow.
9. **Prune dry-run in CI:** a `mode: prune` + `dry-run` input that reports what *would* be removed without pushing — lets teams pilot prune before granting write permissions.
10. **Setup checklist in the Action summary on failure:** when CLI resolution fails, the summary currently gets nothing (error goes to stderr only). Write the remediation (exact install command) into the step summary and, by default, annotate the PR check with `::error::` so the failure reason survives in the PR UI without opening logs.

### Docs/consistency (small)
11. Docs delta example says "uploads the JSON artifact" (no upload exists) and shows `fail-on: newly-dead` as if it works — after fix #1 it will; until then it's a trap. The `--gate` help text promises a PR comment that doesn't exist.
12. Pinning guidance: tell users whether to pin `@v1.9.0`, `@v1`, or a SHA, and who moves the major tag. Right now the generator and docs disagree with reality.

## Setup-ease: the ideal 60-second flow (what "fixed" looks like)
```bash
npx shrike ci install          # writes workflow
git add .github/workflows/shrike.yml && git commit -m "ci: shrike delta" && git push
# open any PR → shrike check appears, summary shows newly-dead or "No newly dead code."
# when ready: regenerate with --gate (or flip fail-on) → orphaning PRs go red
```
That is: one command, zero hand-edits, green on clean PRs, red (with an explanation in the PR) on orphaning PRs, artifact attached. Everything above is in service of that paragraph being true.

---
*Evidence appendix: eval repo (now public) PRs #1–#11, runs 49715722498, 49715816498, 49715876903, 49715881147, 49715896636, 49716133577, 49716233909, 49716468913, 49716851050, 49716970885; temporal PR #27 / run 49717502685; next-portfolio PR #3 / run 49717682391; chalk fork PR #1 / run 49717881517; axios fork PR #1 / run 49718020119; react fork PR #1 / runs 49720922677 (ERESOLVE fail), 49721525290 (isolated-install success, incomparable null). Local artifacts in `/tmp/opencode/shrike-ci-eval/logs/`.*

*Findings filed as issues on getshrike/shrike: #184 (input env hyphen/gate), #185 (generator workflow), #186 (prune prerequisites), #187 (#private false positives), #188 (reporting/SARIF/artifact/PR comment).*

*Cleanup: eval PRs in temporal/next-portfolio closed and branches deleted (repos back to original branches only); fork PRs in marrrkkk/chalk, marrrkkk/axios, marrrkkk/react closed (forks kept as evidence — delete anytime); marrrkkk/shrike-ci-eval left public as the evidence archive (delete anytime).*

---

## Retest after fixes (2026-12-16, later)

All findings fixed in getshrike/shrike **PR #189** (squash `6b55eae`), release-trigger follow-up **#190** (`2501029`), regression-row **#191**. Issues #184–#188 closed. Main CI green after #191.

| # | Original bug | Fix | Live retest |
|---|---|---|---|
| 1 | `fail-on`/`max-items` ignored (hyphen env) | Read `INPUT_FAIL-ON` first, underscore fallback | R1 gate orphan **fails** + sticky comment (runs 49728089786, 49729210269 update-in-place ✓); R2 gate clean passes with "No newly dead code." comment |
| 2 | Generated workflow `@v1` 404 + no install + hardcoded base | Pinned `@v<version>`, isolated `--prefix` install + `SHRIKE_CLI`, PR-base default, shallow fetch, artifact upload; releases maintain moving `v1` tag (created at merge commit) | R7 generated-verbatim-shape **green + `shrike-delta` artifact** (49728217991); R8 `@v1` **green** (49731718448) |
| 3 | Incomparable fails open | Gate mode fails closed + `::warning::` annotation | R4 vs `origin/incomp`: `##[warning]resolver configuration changed…`, count=0 but **red** (49728171754) |
| 4 | Count double-counts symbol+file | `count`=symbols, new `files` output | R1 log: `count=1 files=1` for one symbol in one file |
| 5 | No artifact / no SARIF / phantom PR-comment permission | Artifact step in generated workflow; `mode: report` SARIF + code-scanning upload with token; gate sticky comment wired to the requested permission | R5 SARIF **uploaded** (`Shrike … results=3` in code-scanning analyses, 49728743134); artifacts on R1/R7 runs |
| 6 | Prune: token, create-PR toggle, pnpm check, empty PR on rejection, labels | `token` input → `GH_TOKEN` env; docs prerequisites; `init` direct-tsc for declared typescript; `prune --pr` opens nothing at zero verified; labels auto-created | R6 prune with token **success** → draft cleanup PR #18 by bot (49728754160); local fixed-CLI prune → PR #19 with labels `shrike,cleanup` auto-created+applied |
| 7 | `#private` members always flagged unused | `visit_private_field_expression` in SelfReads; ANALYSIS_VERSION 129 | Temporal rescan: 12 → **0** memberDiagnostics |
| 8 | `report --format --base` rejected (found during retest) | `analyzePair` extraFlags += format/baseline | Unit test + local SARIF-with-base works; published 1.9.0 CLI still rejects until next release |
| 9 | "1 dead symbols" grammar | Singularized in CLI prune, engine cleanloop, surface/flags/members/deps/branches/css commit messages | Contracts test asserts `shrike: remove 1 dead symbol (batch_…)` |

**Known remaining step (release, not code):** action-side fixes are live now via the `@v1` tag (pointing at `6b55eae`) and any branch ref. The npm-published CLI is still 1.9.0, so (a) freshly generated workflows pin `@v1.9.0` (old action) until 1.9.1 is released, and (b) CLI-side fixes (prune zero-verified guard, label creation, report `--base`+`--format`, grammar) take effect on release. Cut 1.9.1 to close that gap; the release workflow's `major-tag` job will move `v1` forward automatically (and `v*.*.*` trigger keeps `v1` from starting release runs).
