# MergeGuard: Project Spec and Handoff

> Working name: **MergeGuard** (alternative: Semantra). Check that the name is free on GitHub and npm before publishing.
> Purpose: resume/portfolio project. Priorities are depth, correctness, measurable results and a clean repo, not a flashy demo.

## 1. One-line description
A local, AST-aware static-analysis CLI that inspects two git branches before they are merged and flags **behavioral (semantic) conflicts** that a textual merge does not catch, such as changed function contracts, mismatched schema assumptions, altered side effects and bypassed invariants.

## 2. Problem
`git merge` compares text line by line. Two branches can merge with zero textual conflicts and still break the program:
- Branch A changes `getUser(id)` to return `null` instead of throwing; Branch B adds new callers that assume it throws.
- Branch A renames or retypes a DB/API field; Branch B adds a query or serializer using the old field.
- Branch A makes a pure function write to a cache; Branch B calls it in a context that assumes no side effects.
- Branch A adds a validation check; Branch B adds a new code path that skips it.

These are usually found only after CI fails, or in production. MergeGuard finds them before CI.

## 3. Goals
1. Given `base`, `A` (target, e.g. `main`) and `B` (feature branch), report likely semantic conflicts with file, line, an explanation and a confidence level.
2. High precision: few false positives. A noisy tool is useless.
3. Deterministic and explainable: every finding shows *why* (the change in A, the dependent usage in B).
4. Fully local. No network, no paid services. Must run on an 8 GB RAM laptop.
5. Measurable: ship a benchmark with precision/recall numbers.

## 4. Non-goals (do not build these)
- No automatic conflict *resolution* or patch generation (maybe later).
- No multi-language support. One language only.
- No LLM dependency in the core detector. (Optional later: local LLM to explain findings, never to detect them.)
- No web UI, no database, no accounts, no hosted service.
- No attempt to prove program equivalence (undecidable). We detect specific, well-defined conflict classes.

## 5. Language and tech choices
- **Tool written in TypeScript (Node 20+).**
- **Analyzed language: TypeScript/JavaScript** (v1). Python is a possible v2.
- Parsing and type info: `ts-morph` (wraps the TypeScript compiler API). Gives ASTs, symbols, types and a project-wide call graph.
- Git access: shell out to `git` (`git merge-base`, `git show`, `git worktree`) via `simple-git` or `child_process`.
- CLI: `commander`. Tests: `vitest`. Lint/format: `eslint` + `prettier`.
- Output: terminal text plus `--json` and optional SARIF later.
- Open-source only, free tools only.

## 6. Architecture (pipeline)
```
CLI
 └─ GitLayer        resolve base = merge-base(A, B); materialize 3 snapshots (base, A, B) into temp worktrees
     └─ Parser      build a ts-morph Project per snapshot
         └─ Indexer  extract per-snapshot "facts" (see 7)
             └─ Differ    compute semantic diff base→A and base→B (facts that changed)
                 └─ Detectors   cross-check A's changes against B's changes/usages; emit Findings
                     └─ Reporter   text / JSON output, exit code
```
Key idea: compute **what A changed semantically** and **what B depends on or newly relies on**, then check whether B's assumptions are invalidated by A (and symmetrically B's changes vs A's usages).

## 7. Fact model (extracted per snapshot)
- **Symbol table:** exported/internal functions, methods, classes, types, interfaces, constants, keyed by a stable ID (file path + qualified name; track renames via signature/body similarity).
- **Signature:** parameter names, types, optionality, return type, thrown exception types (from `throw` and documented/inferred), async/sync.
- **Return behavior:** can return null/undefined? returns different shape?
- **Call graph:** caller → callee edges, resolved through the type checker (statically resolvable calls only).
- **Effect summary per function:** reads/writes of module-level state, globals, `process.env`, filesystem, network calls, DB/ORM calls, console/logging, mutation of parameters. Propagated transitively up the call graph.
- **Schema facts:** field names and types of interfaces/types/Zod schemas/ORM models/OpenAPI-like definitions, plus every read/write site of those fields.
- **Guards/invariants:** validation checks (`if (!x) throw`, `assert`, Zod `.parse`, schema validation calls) that dominate a use of a value or an entry to a sensitive function.

## 8. Conflict classes (v1 scope)
Implement in this order. Each detector has a precise rule, severity and tests.

### C1. Contract drift
- **Rule:** A changed a function's contract (params added/removed/reordered/retyped, return type or nullability changed, throws changed, sync→async); B added or modified call sites of that function written against the *base* contract.
- **Evidence shown:** A's signature diff + B's call site.
- **Edge cases:** renamed functions, overloads, default params, optional → required.

### C2. Schema mismatch
- **Rule:** A renamed/removed/retyped a field on a shared type/model/schema; B reads or writes that field (new code in B referencing the old shape).
- **Also:** B changes a schema that A's new code reads.

### C3. Side-effect change
- **Rule:** A changed a function's effect summary (e.g. pure→writes cache, now does I/O, now mutates argument); B has code that relies on the old effect profile (e.g. calls it in a hot path, in a "pure" context, or relies on no mutation).
- **Detect "relies on" conservatively:** B's new/changed callers exist, and the callee's effect set grew.

### C4. Broken invariant
- **Rule:** A added a guard/validation on a value or function entry; B adds a new path that reaches the same sink/function without passing the guard. (Or: B adds a guard that A's new code contradicts.)
- Hardest class. Do last and keep rules narrow.

## 9. Finding format
```json
{
  "id": "C1-0007",
  "class": "contract-drift",
  "severity": "high|medium|low",
  "confidence": 0.0-1.0,
  "summary": "getUser now returns null instead of throwing",
  "changedIn": { "branch": "A", "file": "src/user.ts", "line": 42 },
  "affectedIn": { "branch": "B", "file": "src/profile.ts", "line": 17 },
  "explanation": "...",
  "evidence": ["base signature: ...", "A signature: ...", "B call site: ..."]
}
```
Exit codes: `0` no findings, `1` findings, `2` tool error.

## 10. CLI
```
mergeguard check <branchA> <branchB> [--base <ref>] [--repo <path>] [--json] [--min-severity low|medium|high]
mergeguard check main feature/payments
```
Behavior: default base = `git merge-base A B`. Never modifies the user's working tree (use `git worktree` or `git archive` into a temp dir and clean up).

## 11. Repo structure
```
mergeguard/
  src/
    cli.ts
    git/            snapshots.ts, mergeBase.ts
    analysis/       project.ts, symbols.ts, callGraph.ts, effects.ts, schema.ts, guards.ts
    diff/           semanticDiff.ts, renameTracking.ts
    detectors/      contractDrift.ts, schemaMismatch.ts, sideEffect.ts, invariant.ts
    report/         text.ts, json.ts
    types.ts
  test/
    fixtures/       small git repos built by scripts: base + branchA + branchB per scenario
    detectors/*.test.ts
  bench/
    scenarios/      hand-written clean-merge-but-broken cases
    mined/          scripts + results from real repos
    run.ts          computes precision/recall
  docs/             architecture.md, limitations.md
  README.md
  package.json  tsconfig.json
```

## 12. Testing strategy
- **Fixture generator:** a script creates a throwaway git repo for each scenario (base commit, branch A commit, branch B commit), so tests are reproducible.
- Each detector needs: true-positive cases, true-negative cases (look similar but are safe), and tricky cases (renames, overloads, re-exports).
- Test that the tool never modifies the working tree and cleans temp dirs.

## 13. Benchmark (the part that makes it resume-worthy)
1. **Synthetic suite:** 30–50 hand-written scenarios, labeled positive/negative per conflict class.
2. **Mined suite:** from 5–10 open-source TS repos, find merge commits with no textual conflict that were followed within N commits by a "fix" commit touching both sides' files. Manually label a sample (aim for 50–100 merges).
3. **Metrics:** precision, recall, false-positive rate per class; analysis time and peak memory per repo.
4. **Baseline comparison:** plain `git merge` + `tsc --noEmit` (what a type-check alone would catch) vs MergeGuard. Show cases MergeGuard catches that `tsc` does not.
5. Report results in the README with a table.

## 14. Milestones (about 3–5 weeks part-time)
| Week | Deliverable |
|------|-------------|
| 1 | Repo setup, git layer (merge-base, 3 snapshots), ts-morph project loading, symbol table, signature diff base→A, base→B |
| 2 | Call graph, effect summaries (transitive), rename tracking, **C1 contract drift** detector + tests |
| 3 | **C2 schema mismatch** + **C3 side-effect** detectors, text/JSON reporter |
| 4 | **C4 invariant** (narrow), synthetic benchmark, fixture tests, fix false positives |
| 5 | Mined benchmark, baseline comparison, README with architecture diagram, limitations doc, demo GIF, optional GitHub Action |

## 15. Known limitations (document honestly in README)
- Dynamic features (reflection, `any`, `eval`, dynamic dispatch, monkey-patching) are not analyzed.
- Call graph covers statically resolvable calls inside the repo only.
- Effect summaries are approximations (over-approximate for safety, so confidence is lowered when unsure).
- Cross-service/API contracts are only detected when schemas live in the same repo.
- Findings are *likely* conflicts, not proofs.

## 16. Constraints
- Developer machine: 8 GB RAM, Ryzen 5 laptop, no GPU. Keep analysis memory-light (load one snapshot at a time where possible; skip `node_modules`, tests, generated files by default).
- Free/open-source tools only. Fully offline.

## 17. Optional extensions (only after v1 is complete and benchmarked)
- Local LLM (e.g. Qwen-coder 1.5–3B via Ollama) to rewrite findings into plain-English explanations or filter low-confidence ones.
- Python support (`libcst`).
- SARIF output + GitHub Action for PR checks.
- Suggested-fix hints.

## 18. Resume bullets (fill in real numbers)
- Built **MergeGuard**, an AST-based semantic merge-conflict detector in TypeScript (ts-morph) that flags behavioral breakage in textually clean git merges: contract drift, schema mismatch, side-effect and invariant violations.
- Evaluated on N real merge commits and M synthetic scenarios: X% precision, Y% recall; caught Z conflicts that `tsc` and the test suite missed.

## 19. Instructions for the coding agent
- Read this whole file first. Follow the milestones in order. Do not add features outside sections 3 and 8.
- Start by scaffolding the repo (section 11), then implement the git layer and fixture generator before any detector.
- Write tests alongside each detector; run them before moving on.
- Prefer precision over recall. When unsure, lower confidence or skip rather than emit noise.
- Keep code small and readable; add short comments explaining *why* for non-obvious analysis rules.
- Keep `docs/limitations.md` updated as you discover gaps.
- After each milestone, summarize what works, what doesn't, and the next step.

## 20. First task to give the agent
> Scaffold the `mergeguard` TypeScript project per section 11. Implement `git/snapshots.ts` (resolve merge-base, export base/A/B into temp dirs without touching the working tree) and a fixture generator script that builds a throwaway repo with a base commit and two branches. Add vitest tests for both. Then stop and report.
