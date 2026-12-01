import { afterEach, describe, expect, it } from "vitest";
import { loadProject } from "../../src/analysis/project.js";
import { writeTempFiles, type TempDir } from "../fixtures/writeTempFiles.js";

describe("loadProject", () => {
  let temp: TempDir | undefined;

  afterEach(async () => {
    await temp?.cleanup();
    temp = undefined;
  });

  it("loads .ts source files and excludes node_modules, tests, and generated files by default", async () => {
    temp = await writeTempFiles({
      "src/user.ts": "export function getUser() { return null; }\n",
      "src/user.test.ts": "import { getUser } from './user';\n",
      "src/__tests__/helper.ts": "export const helper = 1;\n",
      "src/thing.generated.ts": "export const generated = 1;\n",
      "node_modules/some-pkg/index.ts": "export const dep = 1;\n",
    });

    const project = loadProject(temp.dir);
    const paths = project.getSourceFiles().map((f) => f.getFilePath().replace(/\\/g, "/"));

    expect(paths.some((p) => p.endsWith("src/user.ts"))).toBe(true);
    expect(paths.some((p) => p.includes("node_modules"))).toBe(false);
    expect(paths.some((p) => p.endsWith("user.test.ts"))).toBe(false);
    expect(paths.some((p) => p.includes("__tests__"))).toBe(false);
    expect(paths.some((p) => p.endsWith(".generated.ts"))).toBe(false);
    expect(project.getSourceFiles()).toHaveLength(1);
  });

  it("falls back to default compiler options when there is no tsconfig.json", async () => {
    temp = await writeTempFiles({
      "index.ts": "export const x: number = 1;\n",
    });

    const project = loadProject(temp.dir);

    expect(project.getSourceFiles()).toHaveLength(1);
    expect(project.getSourceFiles()[0]?.getBaseName()).toBe("index.ts");
  });

  it("respects an existing tsconfig.json's compiler options", async () => {
    temp = await writeTempFiles({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, target: "ES2020" },
      }),
      "index.ts": "export const x = 1;\n",
    });

    const project = loadProject(temp.dir);
    const compilerOptions = project.getCompilerOptions();

    expect(compilerOptions.strict).toBe(true);
    expect(project.getSourceFiles()).toHaveLength(1);
  });

  it("never pulls in node_modules even when a dependency is imported", async () => {
    temp = await writeTempFiles({
      "src/index.ts": "import { thing } from 'some-pkg';\nexport const x = thing;\n",
      "node_modules/some-pkg/index.ts": "export const thing = 1;\n",
    });

    const project = loadProject(temp.dir);
    const paths = project.getSourceFiles().map((f) => f.getFilePath());

    expect(paths).toHaveLength(1);
    expect(paths.some((p) => p.includes("node_modules"))).toBe(false);
  });
});
