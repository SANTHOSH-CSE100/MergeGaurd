import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface TempDir {
  dir: string;
  cleanup(): Promise<void>;
}

/**
 * Writes a plain (non-git) temp directory of files. Used by analysis tests
 * that only need files on disk — project loading and symbol extraction
 * don't depend on git, unlike the snapshot-layer tests.
 */
export async function writeTempFiles(files: Record<string, string>): Promise<TempDir> {
  const dir = await mkdtemp(join(tmpdir(), "mergeguard-analysis-"));
  for (const [relativePath, content] of Object.entries(files)) {
    const absolutePath = join(dir, relativePath);
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, content, "utf8");
  }
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
