import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./run.js";
import { resolveMergeBase, resolveSha } from "./mergeBase.js";

export interface Snapshot {
  /** The ref as the caller passed it in ("main", "feature/x", a SHA, ...). */
  ref: string;
  /** Fully resolved commit SHA. */
  sha: string;
  /** Absolute path to the materialized, read-only checkout of this commit. */
  path: string;
}

export interface SnapshotSet {
  base: Snapshot;
  a: Snapshot;
  b: Snapshot;
  /** Removes the worktrees and the temp directory they live under. */
  cleanup(): Promise<void>;
}

/**
 * Resolves base = merge-base(refA, refB) and materializes base/A/B into three
 * detached `git worktree` checkouts under a fresh temp directory. The
 * caller's working tree and index are never touched.
 *
 * `--detach` is used for every worktree (even when two refs resolve to the
 * same SHA) so git never refuses with "branch already checked out".
 */
export async function createSnapshots(
  repoPath: string,
  refA: string,
  refB: string,
): Promise<SnapshotSet> {
  const [baseSha, aSha, bSha] = await Promise.all([
    resolveMergeBase(repoPath, refA, refB),
    resolveSha(repoPath, refA),
    resolveSha(repoPath, refB),
  ]);

  const root = await mkdtemp(join(tmpdir(), "mergeguard-"));
  const basePath = join(root, "base");
  const aPath = join(root, "a");
  const bPath = join(root, "b");

  const addedWorktrees: string[] = [];
  try {
    for (const [sha, path] of [
      [baseSha, basePath],
      [aSha, aPath],
      [bSha, bPath],
    ] as const) {
      await git(repoPath, ["worktree", "add", "--detach", path, sha]);
      addedWorktrees.push(path);
    }
  } catch (err) {
    await cleanupWorktrees(repoPath, addedWorktrees, root);
    throw err;
  }

  const cleanup = () => cleanupWorktrees(repoPath, addedWorktrees, root);

  return {
    base: { ref: baseSha, sha: baseSha, path: basePath },
    a: { ref: refA, sha: aSha, path: aPath },
    b: { ref: refB, sha: bSha, path: bPath },
    cleanup,
  };
}

async function cleanupWorktrees(
  repoPath: string,
  worktreePaths: string[],
  root: string,
): Promise<void> {
  for (const path of worktreePaths) {
    try {
      await git(repoPath, ["worktree", "remove", "--force", path]);
    } catch {
      // Worktree metadata may already be gone; fall through to rm below.
    }
  }
  await rm(root, { recursive: true, force: true });
  try {
    await git(repoPath, ["worktree", "prune"]);
  } catch {
    // Best-effort; a stale admin entry here does not affect correctness.
  }
}
