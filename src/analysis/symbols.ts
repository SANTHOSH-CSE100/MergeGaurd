import { Node, type Project, type SourceFile } from "ts-morph";
import type {
  Accessibility,
  DeclarationKind,
  SymbolInfo,
  SymbolKind,
  SymbolTable,
} from "../types.js";

/**
 * Extracts the symbol table (section 7's "Symbol table" fact) from an
 * already-loaded project: every exported/internal function, method, class,
 * interface, type alias, enum and top-level variable, keyed by a stable ID.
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
export function extractSymbols(project: Project, rootDir: string): SymbolTable {
  const table: SymbolTable = new Map();
  for (const sourceFile of project.getSourceFiles()) {
    const filePath = toSnapshotRelativePath(rootDir, sourceFile.getFilePath());
    extractFromSourceFile(sourceFile, filePath, table);
  }
  return table;
}

function extractFromSourceFile(sourceFile: SourceFile, filePath: string, table: SymbolTable): void {
  for (const fn of sourceFile.getFunctions()) {
    if (!fn.getBody()) continue; // overload signature with no implementation; see contractDrift.ts later
    addSymbol(table, filePath, fn.getName() ?? "<anonymous>", "function", fn.isExported(), fn);
  }

  for (const cls of sourceFile.getClasses()) {
    const className = cls.getName() ?? "<anonymous>";
    addSymbol(table, filePath, className, "class", cls.isExported(), cls);

    const methods = [...cls.getInstanceMethods(), ...cls.getStaticMethods()];
    for (const method of methods) {
      if (!method.getBody()) continue; // overload signature
      addSymbol(table, filePath, `${className}.${method.getName()}`, "method", cls.isExported(), method, {
        accessibility: method.getScope() as Accessibility,
      });
    }
  }

  for (const iface of sourceFile.getInterfaces()) {
    addSymbol(table, filePath, iface.getName(), "interface", iface.isExported(), iface);
  }

  for (const alias of sourceFile.getTypeAliases()) {
    addSymbol(table, filePath, alias.getName(), "typeAlias", alias.isExported(), alias);
  }

  for (const enumDecl of sourceFile.getEnums()) {
    addSymbol(table, filePath, enumDecl.getName(), "enum", enumDecl.isExported(), enumDecl);
  }

  for (const statement of sourceFile.getVariableStatements()) {
    const isExported = statement.isExported();
    const declarationKind = statement.getDeclarationKind() as DeclarationKind;
    for (const decl of statement.getDeclarations()) {
      const nameNode = decl.getNameNode();
      if (!Node.isIdentifier(nameNode)) continue; // skip destructuring patterns: no single stable name to key on

      const initializer = decl.getInitializer();
      const kind: SymbolKind = isFunctionLike(initializer) ? "function" : "variable";
      addSymbol(table, filePath, nameNode.getText(), kind, isExported, decl, { declarationKind });
    }
  }
}

function isFunctionLike(node: Node | undefined): boolean {
  return node !== undefined && (Node.isArrowFunction(node) || Node.isFunctionExpression(node));
}

function addSymbol(
  table: SymbolTable,
  filePath: string,
  qualifiedName: string,
  kind: SymbolKind,
  isExported: boolean,
  node: Node,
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
}

/**
 * Converts an absolute file path to a path relative to the snapshot root,
 * always forward-slash separated. ts-morph normalizes its own paths to
 * forward slashes already; this also normalizes `rootDir`, which may come
 * in with OS-native (backslash) separators on Windows, so the comparison
 * and the resulting ID are stable across platforms and across the three
 * independent base/A/B temp directories.
 */
function toSnapshotRelativePath(rootDir: string, absolutePath: string): string {
  const root = rootDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalized = absolutePath.replace(/\\/g, "/");
  return normalized.startsWith(`${root}/`) ? normalized.slice(root.length + 1) : normalized;
}
