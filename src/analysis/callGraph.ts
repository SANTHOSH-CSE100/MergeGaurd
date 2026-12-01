import { Node, type Project } from "ts-morph";
import type { SymbolLocation, SymbolTable } from "../types.js";
import { buildSymbolIndex, positionKey, toSnapshotRelativePath } from "./symbols.js";

export type CallKind = "call" | "methodCall" | "construct";

export interface CallSite {
  /** Stable symbol ID of the enclosing function/method the call happens in. */
  callerId: string;
  /** Stable symbol ID of the resolved callee. */
  calleeId: string;
  kind: CallKind;
  /** True when callee and caller live in different files. */
  crossFile: boolean;
  location: SymbolLocation;
}

export interface UnresolvedCallSite {
  callerId: string;
  kind: CallKind;
  /** Source text of the call expression, kept for debugging/evidence. */
  expressionText: string;
  location: SymbolLocation;
}

export interface CallGraph {
  edges: CallSite[];
  unresolved: UnresolvedCallSite[];
  calleesOf(id: string): string[];
  callersOf(id: string): string[];
}

/**
 * Builds the call graph (section 7's "Call graph" fact): caller -> callee
 * edges, resolved through the type checker, limited to statically
 * resolvable calls inside the project already loaded by `loadProject`.
 *
 * Walks every CallExpression/NewExpression once. For each one:
 *  1. Finds the enclosing symbol by walking ancestors until one matches an
 *     entry in the symbol index — this is the caller. A call with no
 *     tracked enclosing symbol (e.g. at module top level) is dropped
 *     entirely; there's no symbol ID to attribute it to.
 *  2. Resolves the callee's name identifier via `getDefinitions()`
 *     (ts-morph's go-to-definition, which already follows imports,
 *     re-exports and aliases across files) and matches the result against
 *     the same symbol index. See resolveDefinitionId() for why that API
 *     specifically, not the more obvious `getDefinitionNodes()`.
 *
 * Anything that doesn't resolve this way — computed access (`obj[x]()`),
 * `.call`/`.apply`, `eval`, `super()`, calls into excluded/external files —
 * lands in `unresolved` rather than being silently dropped or thrown.
 *
 * No new files are traversed beyond what's already in `project`; this
 * module only walks the AST of files `loadProject` chose to include.
 */
export function buildCallGraph(project: Project, rootDir: string): CallGraph {
  const { table, nodeKeyToId } = buildSymbolIndex(project, rootDir);

  const edges: CallSite[] = [];
  const unresolved: UnresolvedCallSite[] = [];

  for (const sourceFile of project.getSourceFiles()) {
    const filePath = toSnapshotRelativePath(rootDir, sourceFile.getFilePath());

    sourceFile.forEachDescendant((node) => {
      if (!Node.isCallExpression(node) && !Node.isNewExpression(node)) return;

      try {
        recordCallLikeNode(node, filePath, rootDir, nodeKeyToId, table, edges, unresolved);
      } catch {
        // Resolution is best-effort; a language-service hiccup on one call
        // site must not abort the whole call graph build.
        const callerId = findCallerId(node, filePath, nodeKeyToId);
        if (callerId) {
          unresolved.push({
            callerId,
            kind: Node.isNewExpression(node) ? "construct" : "call",
            expressionText: node.getText(),
            location: locationOf(filePath, sourceFile.getLineAndColumnAtPos(node.getStart())),
          });
        }
      }
    });
  }

  return { edges, unresolved, ...buildLookups(edges) };
}

function recordCallLikeNode(
  node: Node,
  filePath: string,
  rootDir: string,
  nodeKeyToId: Map<string, string>,
  table: SymbolTable,
  edges: CallSite[],
  unresolved: UnresolvedCallSite[],
): void {
  const isConstruct = Node.isNewExpression(node);
  if (!Node.isCallExpression(node) && !isConstruct) return;

  const callerId = findCallerId(node, filePath, nodeKeyToId);
  if (!callerId) return; // nothing to attribute this call to (e.g. module top level)

  const location = locationOf(filePath, node.getSourceFile().getLineAndColumnAtPos(node.getStart()));
  const callee = node.getExpression();

  let kind: CallKind;
  let nameNode: Node | undefined;
  if (isConstruct) {
    kind = "construct";
  } else if (Node.isIdentifier(callee)) {
    kind = "call";
  } else if (Node.isPropertyAccessExpression(callee)) {
    kind = "methodCall";
  } else {
    kind = "call";
  }

  if (callee === undefined) {
    nameNode = undefined;
  } else if (Node.isIdentifier(callee)) {
    nameNode = callee;
  } else if (Node.isPropertyAccessExpression(callee)) {
    nameNode = callee.getNameNode();
  }

  if (!nameNode) {
    unresolved.push({ callerId, kind, expressionText: node.getText(), location });
    return;
  }

  let calleeId = resolveDefinitionId(nameNode, rootDir, nodeKeyToId);

  // `new Foo()` resolves the identifier to the *class*; prefer the explicit
  // constructor's symbol (the real parameter contract) when one exists.
  if (isConstruct && calleeId) {
    const constructorId = `${calleeId}.constructor`;
    if (table.has(constructorId)) calleeId = constructorId;
  }

  if (!calleeId) {
    unresolved.push({ callerId, kind, expressionText: node.getText(), location });
    return;
  }

  edges.push({
    callerId,
    calleeId,
    kind,
    crossFile: filePathOf(calleeId) !== filePathOf(callerId),
    location,
  });
}

function findCallerId(node: Node, filePath: string, nodeKeyToId: Map<string, string>): string | undefined {
  let current = node.getParent();
  while (current) {
    const id = nodeKeyToId.get(positionKey(filePath, current.getStart()));
    if (id) return id;
    current = current.getParent();
  }
  return undefined;
}

/**
 * Resolves a call-site identifier to a symbol ID via TypeScript's own
 * "go to definition" (`getDefinitions()`), which already follows imports,
 * re-exports and aliases across files.
 *
 * This deliberately uses `getDefinitions()` + `TextSpan` rather than the
 * higher-level `getDefinitionNodes()`: ts-morph's node-wrapping for that API
 * returns an empty array for constructor definitions specifically (a
 * ts-morph limitation, confirmed by comparing against the raw
 * `DefinitionInfo`), even though the definition's file/position is
 * correct. Reading the position directly sidesteps that gap.
 */
function resolveDefinitionId(
  nameNode: Node,
  rootDir: string,
  nodeKeyToId: Map<string, string>,
): string | undefined {
  if (!Node.isIdentifier(nameNode)) return undefined;

  for (const def of nameNode.getDefinitions()) {
    const defSourceFile = def.getSourceFile();
    if (!defSourceFile) continue;
    const defFilePath = toSnapshotRelativePath(rootDir, defSourceFile.getFilePath());
    const id = nodeKeyToId.get(positionKey(defFilePath, def.getTextSpan().getStart()));
    if (id) return id;
  }
  return undefined;
}

function locationOf(filePath: string, pos: { line: number; column: number }): SymbolLocation {
  return { filePath, line: pos.line, column: pos.column };
}

function filePathOf(symbolId: string): string {
  return symbolId.slice(0, symbolId.indexOf("#"));
}

function buildLookups(edges: CallSite[]): Pick<CallGraph, "calleesOf" | "callersOf"> {
  const callees = new Map<string, string[]>();
  const callers = new Map<string, string[]>();
  for (const edge of edges) {
    appendTo(callees, edge.callerId, edge.calleeId);
    appendTo(callers, edge.calleeId, edge.callerId);
  }
  return {
    calleesOf: (id) => callees.get(id) ?? [],
    callersOf: (id) => callers.get(id) ?? [],
  };
}

function appendTo(map: Map<string, string[]>, key: string, value: string): void {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
}
