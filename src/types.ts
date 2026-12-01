/** The kinds of top-level/class-member declarations the symbol table tracks. */
export type SymbolKind =
  | "function"
  | "method"
  | "class"
  | "interface"
  | "typeAlias"
  | "enum"
  | "variable";

export type Accessibility = "public" | "protected" | "private";
export type DeclarationKind = "const" | "let" | "var";

export interface SymbolLocation {
  /** Snapshot-relative path, forward-slash separated regardless of OS. */
  filePath: string;
  /** 1-based line number of the declaration. */
  line: number;
  /** 1-based column number of the declaration. */
  column: number;
}

export interface SymbolInfo {
  /**
   * Stable ID: `${filePath}#${qualifiedName}`. Built from a path relative to
   * the snapshot root (not an absolute path), so the same logical symbol
   * gets the same ID whether it's read from the base, A, or B snapshot —
   * each lives under a different temp directory. This is what lets the
   * (future) Differ match facts for "the same symbol" across snapshots.
   */
  id: string;
  name: string;
  /** `name` for top-level symbols, `ClassName.member` for class members. */
  qualifiedName: string;
  kind: SymbolKind;
  isExported: boolean;
  location: SymbolLocation;
  /** Only present for kind "method". */
  accessibility?: Accessibility;
  /** Only present for kind "variable" or a "function" bound via a variable (arrow/function expression). */
  declarationKind?: DeclarationKind;
}

export type SymbolTable = Map<string, SymbolInfo>;
