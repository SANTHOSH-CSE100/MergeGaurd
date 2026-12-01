# MergeGuard

A local, AST-aware static-analysis CLI that inspects two git branches before they are merged
and flags behavioral (semantic) conflicts that a textual merge does not catch.

See `CLAUDE.md` for the full project spec, architecture, and milestone plan.

## Status

Milestone 1 in progress: git layer (merge-base resolution, three-way snapshot materialization
via `git worktree`) and the test fixture generator are implemented and tested.

## Development

```
npm install
npm test
```
