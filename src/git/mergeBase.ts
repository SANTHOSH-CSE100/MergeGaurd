import { git } from "./run.js";

/** Resolves the merge-base commit SHA between two refs. */
export async function resolveMergeBase(
  repoPath: string,
  refA: string,
  refB: string,
): Promise<string> {
  return git(repoPath, ["merge-base", refA, refB]);
}

/** Resolves a ref (branch, tag, SHA, HEAD, etc.) to its full commit SHA. */
export async function resolveSha(repoPath: string, ref: string): Promise<string> {
  return git(repoPath, ["rev-parse", ref]);
}
