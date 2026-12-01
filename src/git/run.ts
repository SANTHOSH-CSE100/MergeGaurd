import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Runs `git <args>` in `cwd` and returns trimmed stdout.
 * Always invoked with an argv array (never a shell string) so paths
 * with spaces or special characters never need manual quoting.
 */
export async function git(
  cwd: string,
  args: string[],
  env?: Record<string, string>,
): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    maxBuffer: 1024 * 1024 * 64,
    env: env ? { ...process.env, ...env } : process.env,
  });
  return stdout.trim();
}
