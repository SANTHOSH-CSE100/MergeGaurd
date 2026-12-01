import { afterEach, describe, expect, it } from "vitest";
import { buildCallGraph } from "../../src/analysis/callGraph.js";
import { loadProject } from "../../src/analysis/project.js";
import { writeTempFiles, type TempDir } from "../fixtures/writeTempFiles.js";

describe("buildCallGraph", () => {
  let temp: TempDir | undefined;

  afterEach(async () => {
    await temp?.cleanup();
    temp = undefined;
  });

  it("resolves a direct same-file function call", async () => {
    temp = await writeTempFiles({
      "src/math.ts": `
        export function add(a: number, b: number) { return a + b; }
        export function compute() { return add(1, 2); }
      `,
    });

    const graph = buildCallGraph(loadProject(temp.dir), temp.dir);

    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]).toMatchObject({
      callerId: "src/math.ts#compute",
      calleeId: "src/math.ts#add",
      kind: "call",
      crossFile: false,
    });
  });

  it("resolves a cross-file call through an import", async () => {
    temp = await writeTempFiles({
      "src/user.ts": "export function getUser(id: string) { return id; }\n",
      "src/profile.ts": [
        "import { getUser } from './user';",
        "export function loadProfile(id: string) { return getUser(id); }",
      ].join("\n"),
    });

    const graph = buildCallGraph(loadProject(temp.dir), temp.dir);

    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        callerId: "src/profile.ts#loadProfile",
        calleeId: "src/user.ts#getUser",
        kind: "call",
        crossFile: true,
      }),
    );
  });

  it("resolves this.method() calls, including from inside a nested callback", async () => {
    temp = await writeTempFiles({
      "src/service.ts": `
        export class UserService {
          getUser(id: string) { return id; }
          loadAll(ids: string[]) { return ids.map((id) => this.getUser(id)); }
        }
      `,
    });

    const graph = buildCallGraph(loadProject(temp.dir), temp.dir);

    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        callerId: "src/service.ts#UserService.loadAll",
        calleeId: "src/service.ts#UserService.getUser",
        kind: "methodCall",
        crossFile: false,
      }),
    );
  });

  it("resolves new Foo() to the explicit constructor's symbol when one exists", async () => {
    temp = await writeTempFiles({
      "src/user.ts": `
        export class User {
          constructor(public id: string) {}
        }
        export function createUser(id: string) { return new User(id); }
      `,
    });

    const graph = buildCallGraph(loadProject(temp.dir), temp.dir);

    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        callerId: "src/user.ts#createUser",
        calleeId: "src/user.ts#User.constructor",
        kind: "construct",
      }),
    );
  });

  it("falls back to the class symbol for new Foo() when there is no explicit constructor", async () => {
    temp = await writeTempFiles({
      "src/empty.ts": `
        export class Empty {}
        export function createEmpty() { return new Empty(); }
      `,
    });

    const graph = buildCallGraph(loadProject(temp.dir), temp.dir);

    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        callerId: "src/empty.ts#createEmpty",
        calleeId: "src/empty.ts#Empty",
        kind: "construct",
      }),
    );
  });

  it("records dynamic/computed calls as unresolved rather than dropping or crashing", async () => {
    temp = await writeTempFiles({
      "src/dynamic.ts": `
        export function callDynamic(obj: any, key: string) {
          return obj[key]();
        }
      `,
    });

    const graph = buildCallGraph(loadProject(temp.dir), temp.dir);

    expect(graph.edges).toHaveLength(0);
    expect(graph.unresolved).toContainEqual(
      expect.objectContaining({ callerId: "src/dynamic.ts#callDynamic", kind: "call" }),
    );
  });

  it("drops calls with no tracked enclosing symbol (module top level)", async () => {
    temp = await writeTempFiles({
      "src/toplevel.ts": "console.log('hello');\n",
    });

    const graph = buildCallGraph(loadProject(temp.dir), temp.dir);

    expect(graph.edges).toHaveLength(0);
    expect(graph.unresolved).toHaveLength(0);
  });

  it("resolves overloaded function calls to the single collapsed implementation entry", async () => {
    temp = await writeTempFiles({
      "src/parse.ts": `
        export function parse(input: string): string;
        export function parse(input: number): string;
        export function parse(input: string | number): string { return String(input); }
        export function useParse() { return parse(5); }
      `,
    });

    const graph = buildCallGraph(loadProject(temp.dir), temp.dir);

    const parseEdges = graph.edges.filter((e) => e.callerId === "src/parse.ts#useParse");
    expect(parseEdges).toHaveLength(1);
    expect(parseEdges[0]?.calleeId).toBe("src/parse.ts#parse");
  });

  it("exposes calleesOf and callersOf lookups", async () => {
    temp = await writeTempFiles({
      "src/math.ts": `
        export function add(a: number, b: number) { return a + b; }
        export function compute() { return add(1, 2) + add(3, 4); }
      `,
    });

    const graph = buildCallGraph(loadProject(temp.dir), temp.dir);

    expect(graph.calleesOf("src/math.ts#compute")).toEqual([
      "src/math.ts#add",
      "src/math.ts#add",
    ]);
    expect(graph.callersOf("src/math.ts#add")).toEqual([
      "src/math.ts#compute",
      "src/math.ts#compute",
    ]);
    expect(graph.calleesOf("src/math.ts#add")).toEqual([]);
  });
});
