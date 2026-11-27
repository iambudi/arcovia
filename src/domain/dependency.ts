/** A dependency relationship extracted from a module. */
export interface Dependency {
  readonly source: string;
  readonly target: string;
  readonly type: "relative" | "package" | "dynamic";
}

/** An import declaration or module-loading call extracted from a source module. */
export interface ImportStatement {
  readonly column?: number;
  readonly fileId: string;
  /** Export names as spelled in the source module, before local aliases. */
  readonly importedNames?: readonly string[];
  readonly isDynamic: boolean;
  readonly isRequire?: true;
  readonly isTopLevelAwaited?: true;
  readonly isTypeOnly: boolean;
  readonly line: number;
  readonly source: string;
  readonly specifiers: readonly string[];
  readonly type: "relative" | "package" | "dynamic";
}

/** One re-export declaration, regardless of how many symbols it forwards. */
export interface ReExportStatement {
  readonly column: number;
  readonly fileId: string;
  readonly isTypeOnly: boolean;
  readonly line: number;
  readonly source: string;
}

/** An exported symbol extracted from a source module. */
export interface ExportStatement {
  readonly fileId: string;
  readonly isAnonymous: boolean;
  readonly isDefault: boolean;
  readonly isTypeOnly: boolean;
  readonly line: number;
  readonly name: string;
  /** Name forwarded from source, or "*" for a namespace or star re-export. */
  readonly importedName?: string;
  readonly source?: string;
}
