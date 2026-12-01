import { Node, type Project, type SourceFile } from "ts-morph";
import type {
  Accessibility,
  DeclarationKind,
  SymbolInfo,
  SymbolKind,
  SymbolTable,
} from "../types.js";

export interface SymbolIndex {
  table: SymbolTable;
  /**
   * `${filePath}:${position}` -> symbol id, where `position` is the start
   * of the symbol's *name token* (not the whole declaration — declarations
   * with modifiers like `export function` start several characters before
   * their name). This matters because callers resolve a call site via
   * TypeScript's "go to definition", which places its result at the name
   * token, not at the start of the declaration. Keying on anything else
   * would silently never match. Constructors have no name token, so they're
   * keyed on the declaration's own start instead (confirmed to be what
   * "go to definition" reports for them).
   *
   * Lets other analysis modules (e.g. callGraph.ts) go straight from a
   * resolved declaration/name node to its symbol ID, without re-deriving
   * qualifiedName logic for every call site.
   */
  nodeKeyToId: Map<string, string>;
}

/**
 * Extracts the symbol table (section 7's "Symbol table" fact) from an
 * already-loaded project: every exported/internal function, method,
 * constructor, class, interface, type alias, enum and top-level variable,
 * keyed by a stable ID.
 *
 * Scope is intentionally one level deep — module top level, plus one level
 * of class members. Locally-scoped symbols (a function declared inside
 * another function) aren't part of any cross-file contract, so they aren't
 * reachable from other files/branches and don't belong in this table.
 *
 * Rename tracking across snapshots is explicitly out of scope here (that's
 * `diff/renameTracking.ts`, built once the Differ exists) — this module
 * only describes what's in a single snapshot.
 */
export function buildSymbolIndex(project: Project, rootDir: string): SymbolIndex {
  const table: SymbolTable = new Map();
  const nodeKeyToId: Map<string, string> = new Map();
  for (const sourceFile of project.getSourceFiles()) {
    const filePath = toSnapshotRelativePath(rootDir, sourceFile.getFilePath());
    extractFromSourceFile(sourceFile, filePath, table, nodeKeyToId);
  }
  return { table, nodeKeyToId };
}

/** Convenience wrapper over `buildSymbolIndex` for callers that only need the table. */
export function extractSymbols(project: Project, rootDir: string): SymbolTable {
  return buildSymbolIndex(project, rootDir).table;
}

function extractFromSourceFile(
  sourceFile: SourceFile,
  filePath: string,
  table: SymbolTable,
  nodeKeyToId: Map<string, string>,
): void {
  for (const fn of sourceFile.getFunctions()) {
    addSymbolWithOverloads(table, nodeKeyToId, filePath, fn.getName() ?? "<anonymous>", "function", fn, nameKeyNode, fn.isExported());
  }

  for (const cls of sourceFile.getClasses()) {
    const className = cls.getName() ?? "<anonymous>";
    addSymbol(table, nodeKeyToId, filePath, className, "class", cls.isExported(), cls, nameKeyNode(cls));

    for (const method of [...cls.getInstanceMethods(), ...cls.getStaticMethods()]) {
      addSymbolWithOverloads(table, nodeKeyToId, filePath, `${className}.${method.getName()}`, "method", method, nameKeyNode, cls.isExported(), {
        accessibility: method.getScope() as Accessibility,
      });
    }

    // Only an explicit, implemented constructor gets a symbol of its own —
    // the default (implicit) constructor has no parameter list to drift.
    // Constructors have no name token of their own; "go to definition"
    // reports the declaration's own start for them, so key on the node itself.
    for (const ctor of cls.getConstructors()) {
      addSymbolWithOverloads(table, nodeKeyToId, filePath, `${className}.constructor`, "method", ctor, (c) => c, cls.isExported(), {
        accessibility: ctor.getScope() as Accessibility,
      });
    }
  }

  for (const iface of sourceFile.getInterfaces()) {
    addSymbol(table, nodeKeyToId, filePath, iface.getName(), "interface", iface.isExported(), iface, nameKeyNode(iface));
  }

  for (const alias of sourceFile.getTypeAliases()) {
    addSymbol(table, nodeKeyToId, filePath, alias.getName(), "typeAlias", alias.isExported(), alias, nameKeyNode(alias));
  }

  for (const enumDecl of sourceFile.getEnums()) {
    addSymbol(table, nodeKeyToId, filePath, enumDecl.getName(), "enum", enumDecl.isExported(), enumDecl, nameKeyNode(enumDecl));
  }

  for (const statement of sourceFile.getVariableStatements()) {
    const isExported = statement.isExported();
    const declarationKind = statement.getDeclarationKind() as DeclarationKind;
    for (const decl of statement.getDeclarations()) {
      const nameNode = decl.getNameNode();
      if (!Node.isIdentifier(nameNode)) continue; // skip destructuring patterns: no single stable name to key on

      const initializer = decl.getInitializer();
      const kind: SymbolKind = isFunctionLike(initializer) ? "function" : "variable";
      addSymbol(table, nodeKeyToId, filePath, nameNode.getText(), kind, isExported, decl, nameNode, { declarationKind });
    }
  }
}

/** Nodes with a `.getNameNode()` whose identifier is where "go to definition" actually lands. */
interface HasOptionalNameNode extends Node {
  getNameNode(): Node | undefined;
}

/** Falls back to the declaration itself for anonymous default exports, which have no name token. */
function nameKeyNode(node: HasOptionalNameNode): Node {
  return node.getNameNode() ?? node;
}

function isFunctionLike(node: Node | undefined): boolean {
  return node !== undefined && (Node.isArrowFunction(node) || Node.isFunctionExpression(node));
}

/**
 * Adds a function/method/constructor symbol keyed on its implementing
 * declaration (the only one with a real contract to diff later), then
 * aliases every sibling overload *signature*'s position(s) to that same
 * id via `nodeKeyToId`. This is necessary because TypeScript's "go to
 * definition" for a call resolves to whichever overload signature matches
 * the call's argument types, not necessarily the implementation — so
 * callGraph.ts needs every signature's position to resolve to the same
 * symbol as the implementation.
 *
 * `decl` with no body (a signature, or a stray/ambient declaration with no
 * implementation anywhere) contributes nothing: either the implementation
 * itself will add the real entry when this function is called for it, or
 * there is no implementation and nothing to key at all.
 */
function addSymbolWithOverloads<T extends Node & { getBody(): Node | undefined; getOverloads(): T[] }>(
  table: SymbolTable,
  nodeKeyToId: Map<string, string>,
  filePath: string,
  qualifiedName: string,
  kind: SymbolKind,
  decl: T,
  keyNodeOf: (decl: T) => Node,
  isExported: boolean,
  extra: Partial<Pick<SymbolInfo, "accessibility" | "declarationKind">> = {},
): void {
  if (!decl.getBody()) return;

  addSymbol(table, nodeKeyToId, filePath, qualifiedName, kind, isExported, decl, keyNodeOf(decl), extra);

  const id = `${filePath}#${qualifiedName}`;
  for (const overload of decl.getOverloads()) {
    registerKeys(nodeKeyToId, filePath, overload, keyNodeOf(overload), id);
  }
}

function addSymbol(
  table: SymbolTable,
  nodeKeyToId: Map<string, string>,
  filePath: string,
  qualifiedName: string,
  kind: SymbolKind,
  isExported: boolean,
  node: Node,
  keyNode: Node,
  extra: Partial<Pick<SymbolInfo, "accessibility" | "declarationKind">> = {},
): void {
  const id = `${filePath}#${qualifiedName}`;
  const sourceFile = node.getSourceFile();
  const { line, column } = sourceFile.getLineAndColumnAtPos(node.getStart());
  const name = qualifiedName.includes(".") ? qualifiedName.split(".").at(-1)! : qualifiedName;

  table.set(id, {
    id,
    name,
    qualifiedName,
    kind,
    isExported,
    location: { filePath, line, column },
    ...extra,
  });
  registerKeys(nodeKeyToId, filePath, node, keyNode, id);
}

/**
 * Registers both position keys for a declaration: the node's own start
 * (what an ancestor-walk from a nested call site finds when looking for
 * its enclosing symbol — see callGraph.ts's findCallerId) and the name
 * token's start (where TypeScript's "go to definition" actually lands when
 * resolving a *reference* to this symbol). These coincide for declarations
 * with no modifier prefix (e.g. a variable declaration), but diverge for
 * anything starting with `export`/`static`/`private`/etc. — registering
 * both unconditionally is simpler and cheaper than detecting which case
 * applies.
 */
function registerKeys(nodeKeyToId: Map<string, string>, filePath: string, node: Node, keyNode: Node, id: string): void {
  nodeKeyToId.set(positionKey(filePath, node.getStart()), id);
  nodeKeyToId.set(positionKey(filePath, keyNode.getStart()), id);
}

/** Shared key format so symbols.ts and callGraph.ts always agree on identity. */
export function positionKey(filePath: string, start: number): string {
  return `${filePath}:${start}`;
}

/**
 * Converts an absolute file path to a path relative to the snapshot root,
 * always forward-slash separated. ts-morph normalizes its own paths to
 * forward slashes already; this also normalizes `rootDir`, which may come
 * in with OS-native (backslash) separators on Windows, so the comparison
 * and the resulting ID are stable across platforms and across the three
 * independent base/A/B temp directories.
 */
export function toSnapshotRelativePath(rootDir: string, absolutePath: string): string {
  const root = rootDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalized = absolutePath.replace(/\\/g, "/");
  return normalized.startsWith(`${root}/`) ? normalized.slice(root.length + 1) : normalized;
}
