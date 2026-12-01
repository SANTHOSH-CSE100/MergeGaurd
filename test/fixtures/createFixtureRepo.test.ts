import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { git } from "../../src/git/run.js";
import { createFixtureRepo, type FixtureRepo } from "./createFixtureRepo.js";

describe("createFixtureRepo", () => {
  let repo: FixtureRepo | undefined;

  afterEach(async () => {
    await repo?.cleanup();
    repo = undefined;
  });

  it("builds a base commit plus two diverging branches", async () => {
    repo = await createFixtureRepo({
      base: { "src/user.ts": "export function getUser() {}\n" },
      branchA: { name: "a/change", files: { "src/user.ts": "export function getUser() { return null; }\n" } },
      branchB: { name: "b/change", files: { "src/profile.ts": "export function useUser() {}\n" } },
    });

    expect(repo.baseSha).toMatch(/^[0-9a-f]{40}$/);
    expect(repo.branchA.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(repo.branchB.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(repo.branchA.sha).not.toBe(repo.baseSha);
    expect(repo.branchB.sha).not.toBe(repo.baseSha);

    const mergeBase = await git(repo.repoPath, ["merge-base", repo.branchA.name, repo.branchB.name]);
    expect(mergeBase).toBe(repo.baseSha);
  });

  it("leaves the working tree checked out on the base branch afterward", async () => {
    repo = await createFixtureRepo({
      base: { "a.txt": "base\n" },
      branchA: { name: "a/change", files: { "a.txt": "a\n" } },
      branchB: { name: "b/change", files: { "a.txt": "b\n" } },
    });

    const currentBranch = await git(repo.repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    expect(currentBranch).toBe(repo.baseBranch);

    const content = await readFile(join(repo.repoPath, "a.txt"), "utf8");
    expect(content.replace(/\r\n/g, "\n")).toBe("base\n");
  });

  it("isolates files added on one branch from the other branch", async () => {
    repo = await createFixtureRepo({
      base: { "shared.ts": "export const x = 1;\n" },
      branchA: { name: "a/only", files: { "only-a.ts": "export const a = 1;\n" } },
      branchB: { name: "b/only", files: { "only-b.ts": "export const b = 1;\n" } },
    });

    const filesOnA = await git(repo.repoPath, ["ls-tree", "-r", "--name-only", repo.branchA.name]);
    const filesOnB = await git(repo.repoPath, ["ls-tree", "-r", "--name-only", repo.branchB.name]);

    expect(filesOnA.split("\n")).toContain("only-a.ts");
    expect(filesOnA.split("\n")).not.toContain("only-b.ts");
    expect(filesOnB.split("\n")).toContain("only-b.ts");
    expect(filesOnB.split("\n")).not.toContain("only-a.ts");
  });
});
