import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { git } from "../../src/git/run.js";
import { createSnapshots, type SnapshotSet } from "../../src/git/snapshots.js";
import { createFixtureRepo, type FixtureRepo } from "../fixtures/createFixtureRepo.js";

describe("createSnapshots", () => {
  let repo: FixtureRepo | undefined;
  let snapshots: SnapshotSet | undefined;

  afterEach(async () => {
    await snapshots?.cleanup();
    await repo?.cleanup();
    snapshots = undefined;
    repo = undefined;
  });

  async function buildRepo(): Promise<FixtureRepo> {
    return createFixtureRepo({
      base: { "src/user.ts": "export function getUser() { throw new Error('missing'); }\n" },
      branchA: {
        name: "a/nullable",
        files: { "src/user.ts": "export function getUser() { return null; }\n" },
      },
      branchB: {
        name: "b/new-caller",
        files: { "src/profile.ts": "import { getUser } from './user';\nexport const user = getUser();\n" },
      },
    });
  }

  it("resolves base to the true merge-base and materializes three independent checkouts", async () => {
    repo = await buildRepo();
    snapshots = await createSnapshots(repo.repoPath, repo.branchA.name, repo.branchB.name);

    expect(snapshots.base.sha).toBe(repo.baseSha);
    expect(snapshots.a.sha).toBe(repo.branchA.sha);
    expect(snapshots.b.sha).toBe(repo.branchB.sha);

    const baseContent = await readFile(join(snapshots.base.path, "src/user.ts"), "utf8");
    const aContent = await readFile(join(snapshots.a.path, "src/user.ts"), "utf8");
    const bContent = await readFile(join(snapshots.b.path, "src/profile.ts"), "utf8");

    expect(baseContent).toContain("throw new Error");
    expect(aContent).toContain("return null");
    expect(bContent).toContain("getUser()");
  });

  it("does not modify the caller's working tree or index", async () => {
    repo = await buildRepo();

    const branchBefore = await git(repo.repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const statusBefore = await git(repo.repoPath, ["status", "--porcelain"]);

    snapshots = await createSnapshots(repo.repoPath, repo.branchA.name, repo.branchB.name);

    const branchDuring = await git(repo.repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const statusDuring = await git(repo.repoPath, ["status", "--porcelain"]);

    expect(branchDuring).toBe(branchBefore);
    expect(statusDuring).toBe(statusBefore);
  });

  it("cleans up worktrees and temp directories", async () => {
    repo = await buildRepo();
    snapshots = await createSnapshots(repo.repoPath, repo.branchA.name, repo.branchB.name);

    const paths = [snapshots.base.path, snapshots.a.path, snapshots.b.path];
    await snapshots.cleanup();
    snapshots = undefined;

    for (const path of paths) {
      await expect(readFile(join(path, "whatever"), "utf8")).rejects.toThrow();
    }

    const worktreeList = await git(repo.repoPath, ["worktree", "list"]);
    for (const path of paths) {
      expect(worktreeList).not.toContain(path);
    }
  });

  it("works even when A and B resolve to the same commit", async () => {
    repo = await createFixtureRepo({
      base: { "a.txt": "base\n" },
      branchA: { name: "a/same", files: {}, message: "no-op" },
      branchB: { name: "b/same", files: {}, message: "no-op" },
    });

    snapshots = await createSnapshots(repo.repoPath, repo.branchA.name, repo.branchB.name);

    expect(snapshots.a.sha).toBe(snapshots.b.sha);
    expect(snapshots.base.sha).toBe(snapshots.a.sha);
    expect(snapshots.a.path).not.toBe(snapshots.b.path);
  });
});
