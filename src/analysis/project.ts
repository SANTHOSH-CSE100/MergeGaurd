import { existsSync } from "node:fs";
import { join } from "node:path";
import { Project, ScriptTarget, ModuleKind, ModuleResolutionKind, type ProjectOptions } from "ts-morph";

/**
 * Directories/files skipped by default, per the project's memory constraint
 * (analysis must stay light on an 8GB laptop) and its stated scope (source
 * behavior, not tests or generated output).
 */
const DEFAULT_EXCLUDE_GLOBS = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/out/**",
  "**/*.d.ts",
  "**/*.test.ts",
  "**/*.test.tsx",
  "**/*.spec.ts",
  "**/*.spec.tsx",
  "**/__tests__/**",
  "**/__generated__/**",
  "**/*.generated.ts",
];

const DEFAULT_INCLUDE_GLOBS = ["**/*.ts", "**/*.tsx"];

export interface LoadProjectOptions {
  /** Glob patterns (relative to rootDir) to include. Defaults to all .ts/.tsx files. */
  includeGlobs?: string[];
  /** Extra exclude globs, added on top of the always-applied defaults above. */
  excludeGlobs?: string[];
}

/**
 * Loads a ts-morph Project rooted at `rootDir` — one of the base/A/B
 * directories produced by `createSnapshots`.
 *
 * Two design choices keep this cheap and robust across arbitrary snapshots:
 *
 * - `skipFileDependencyResolution: true` stops ts-morph from following
 *   imports to pull in every transitive dependency (including whatever
 *   happens to be in node_modules, which a bare `git worktree` checkout
 *   won't even have installed). The project only ever contains the files we
 *   explicitly add.
 * - If the snapshot has a tsconfig.json we use it (so path aliases and
 *   compiler flags match what the real build would see), but still add
 *   source files ourselves via explicit globs rather than trusting the
 *   tsconfig's own `include`/`exclude`, so our exclusion defaults
 *   (node_modules, tests, generated files) always apply. If there's no
 *   tsconfig — common for a throwaway worktree snapshot — we fall back to
 *   permissive default compiler options so parsing doesn't fail outright.
 */
export function loadProject(rootDir: string, options: LoadProjectOptions = {}): Project {
  const tsConfigFilePath = join(rootDir, "tsconfig.json");
  const hasTsConfig = existsSync(tsConfigFilePath);

  const projectOptions: ProjectOptions = hasTsConfig
    ? {
        tsConfigFilePath,
        skipAddingFilesFromTsConfig: true,
        skipFileDependencyResolution: true,
      }
    : {
        skipFileDependencyResolution: true,
        compilerOptions: {
          target: ScriptTarget.ES2022,
          module: ModuleKind.ESNext,
          moduleResolution: ModuleResolutionKind.Bundler,
          allowJs: true,
          esModuleInterop: true,
          strict: false,
        },
      };

  const project = new Project(projectOptions);

  const includeGlobs = options.includeGlobs ?? DEFAULT_INCLUDE_GLOBS;
  const excludeGlobs = [...DEFAULT_EXCLUDE_GLOBS, ...(options.excludeGlobs ?? [])];

  const root = rootDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const patterns = [
    ...includeGlobs.map((glob) => `${root}/${glob}`),
    ...excludeGlobs.map((glob) => `!${root}/${glob}`),
  ];

  project.addSourceFilesAtPaths(patterns);

  return project;
}
