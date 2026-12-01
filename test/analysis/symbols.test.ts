import { afterEach, describe, expect, it } from "vitest";
import { loadProject } from "../../src/analysis/project.js";
import { extractSymbols } from "../../src/analysis/symbols.js";
import { writeTempFiles, type TempDir } from "../fixtures/writeTempFiles.js";

describe("extractSymbols", () => {
  let temp: TempDir | undefined;

  afterEach(async () => {
    await temp?.cleanup();
    temp = undefined;
  });

  it("extracts functions, classes, methods, interfaces, type aliases and enums", async () => {
    temp = await writeTempFiles({
      "src/user.ts": `
        export function getUser(id: string): string { return id; }
        function internalHelper(): void {}

        export class UserService {
          getUser(id: string): string { return id; }
          private validate(id: string): boolean { return id.length > 0; }
          static create(): UserService { return new UserService(); }
        }

        export interface User { id: string; name: string; }
        export type UserId = string;
        export enum Role { Admin, Member }
      `,
    });

    const project = loadProject(temp.dir);
    const table = extractSymbols(project, temp.dir);

    const getUserFn = table.get("src/user.ts#getUser");
    expect(getUserFn).toMatchObject({ kind: "function", isExported: true, qualifiedName: "getUser" });

    const helper = table.get("src/user.ts#internalHelper");
    expect(helper).toMatchObject({ kind: "function", isExported: false });

    const cls = table.get("src/user.ts#UserService");
    expect(cls).toMatchObject({ kind: "class", isExported: true });

    const method = table.get("src/user.ts#UserService.getUser");
    expect(method).toMatchObject({ kind: "method", accessibility: "public" });

    const privateMethod = table.get("src/user.ts#UserService.validate");
    expect(privateMethod).toMatchObject({ kind: "method", accessibility: "private" });

    const staticMethod = table.get("src/user.ts#UserService.create");
    expect(staticMethod).toMatchObject({ kind: "method", accessibility: "public" });

    expect(table.get("src/user.ts#User")).toMatchObject({ kind: "interface", isExported: true });
    expect(table.get("src/user.ts#UserId")).toMatchObject({ kind: "typeAlias", isExported: true });
    expect(table.get("src/user.ts#Role")).toMatchObject({ kind: "enum", isExported: true });
  });

  it("classifies arrow/function-expression consts as functions and plain consts as variables", async () => {
    temp = await writeTempFiles({
      "src/math.ts": `
        export const add = (a: number, b: number) => a + b;
        export const multiply = function (a: number, b: number) { return a * b; };
        export const PI = 3.14159;
        const [a, b] = [1, 2];
      `,
    });

    const project = loadProject(temp.dir);
    const table = extractSymbols(project, temp.dir);

    expect(table.get("src/math.ts#add")).toMatchObject({ kind: "function", isExported: true, declarationKind: "const" });
    expect(table.get("src/math.ts#multiply")).toMatchObject({ kind: "function", isExported: true });
    expect(table.get("src/math.ts#PI")).toMatchObject({ kind: "variable", isExported: true, declarationKind: "const" });

    // Destructuring patterns have no single stable name, so they're skipped entirely.
    expect(table.has("src/math.ts#a")).toBe(false);
    expect(table.has("src/math.ts#b")).toBe(false);
  });

  it("collapses overload signatures to a single entry for the implementation", async () => {
    temp = await writeTempFiles({
      "src/parse.ts": `
        export function parse(input: string): string;
        export function parse(input: number): string;
        export function parse(input: string | number): string { return String(input); }
      `,
    });

    const project = loadProject(temp.dir);
    const table = extractSymbols(project, temp.dir);

    const entries = [...table.values()].filter((s) => s.qualifiedName === "parse");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.kind).toBe("function");
  });

  it("records accurate 1-based line and column locations", async () => {
    temp = await writeTempFiles({
      "src/thing.ts": "\n\nexport function getThing() {}\n",
    });

    const project = loadProject(temp.dir);
    const table = extractSymbols(project, temp.dir);

    const fn = table.get("src/thing.ts#getThing");
    expect(fn?.location).toMatchObject({ filePath: "src/thing.ts", line: 3, column: 1 });
  });

  it("produces identical IDs for the same logical file under two different snapshot roots", async () => {
    const source = "export function getUser(id: string) { return id; }\n";
    const rootA = await writeTempFiles({ "src/user.ts": source });
    const rootB = await writeTempFiles({ "src/user.ts": source });

    try {
      const tableA = extractSymbols(loadProject(rootA.dir), rootA.dir);
      const tableB = extractSymbols(loadProject(rootB.dir), rootB.dir);

      expect([...tableA.keys()]).toEqual(["src/user.ts#getUser"]);
      expect([...tableA.keys()]).toEqual([...tableB.keys()]);
    } finally {
      await rootA.cleanup();
      await rootB.cleanup();
    }
  });
});
