import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git } from "../../src/git/run.js";

/** Fixed author/committer date so identical trees+messages hash to identical SHAs. */
const FIXTURE_DATE = "2024-01-01T00:00:00Z";
const COMMIT_ENV = { GIT_AUTHOR_DATE: FIXTURE_DATE, GIT_COMMITTER_DATE: FIXTURE_DATE };

export interface BranchSpec {
  /** Branch name, e.g. "feature/payments". */
  name: string;
  /** Relative path -> file content. Written/overwritten on top of base, then committed. */
  files: Record<string, string>;
  /** Commit message for this branch's commit. */
  message?: string;
}

export interface FixtureSpec {
  /** Relative path -> file content for the initial commit on main. */
  base: Record<string, string>;
  branchA: BranchSpec;
  branchB: BranchSpec;
  /** Name of the base branch. Defaults to "main". */
  baseBranch?: string;
}

export interface FixtureRepo {
  repoPath: string;
  baseBranch: string;
  baseSha: string;
  branchA: { name: string; sha: string };
  branchB: { name: string; sha: string };
  cleanup(): Promise<void>;
}

/**
 * Builds a throwaway git repo on disk: one base commit on `baseBranch`,
 * then two branches (A and B) each with their own commit layered on top of
 * base. Used to give detector/git-layer tests a reproducible, real repo
 * instead of mocking git.
 */
export async function createFixtureRepo(spec: FixtureSpec): Promise<FixtureRepo> {
  const baseBranch = spec.baseBranch ?? "main";
  const repoPath = await mkdtemp(join(tmpdir(), "mergeguard-fixture-"));

  await git(repoPath, ["init", "-b", baseBranch]);
  await git(repoPath, ["config", "user.email", "fixture@mergeguard.local"]);
  await git(repoPath, ["config", "user.name", "MergeGuard Fixtures"]);
  await git(repoPath, ["config", "commit.gpgsign", "false"]);
  await git(repoPath, ["config", "core.autocrlf", "false"]);

  await writeFiles(repoPath, spec.base);
  await git(repoPath, ["add", "-A"]);
  await git(repoPath, ["commit", "-m", "base"], COMMIT_ENV);
  const baseSha = await git(repoPath, ["rev-parse", "HEAD"]);

  const branchA = await commitBranch(repoPath, baseBranch, spec.branchA);
  const branchB = await commitBranch(repoPath, baseBranch, spec.branchB);

  await git(repoPath, ["checkout", baseBranch]);

  return {
    repoPath,
    baseBranch,
    baseSha,
    branchA,
    branchB,
    cleanup: () => rm(repoPath, { recursive: true, force: true }),
  };
}

async function commitBranch(
  repoPath: string,
  baseBranch: string,
  branch: BranchSpec,
): Promise<{ name: string; sha: string }> {
  await git(repoPath, ["checkout", baseBranch]);
  await git(repoPath, ["checkout", "-b", branch.name]);
  await writeFiles(repoPath, branch.files);
  await git(repoPath, ["add", "-A"]);
  await git(
    repoPath,
    ["commit", "--allow-empty", "-m", branch.message ?? branch.name],
    COMMIT_ENV,
  );
  const sha = await git(repoPath, ["rev-parse", "HEAD"]);
  return { name: branch.name, sha };
}

async function writeFiles(repoPath: string, files: Record<string, string>): Promise<void> {
  for (const [relativePath, content] of Object.entries(files)) {
    const absolutePath = join(repoPath, relativePath);
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, content, "utf8");
  }
}
