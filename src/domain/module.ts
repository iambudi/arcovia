/** A parsed source module and its referenced symbols. */
export interface Module {
  readonly dependencies: readonly string[];
  readonly exports: readonly string[];
  readonly fileId: string;
  readonly id: string;
  readonly imports: readonly string[];
  /** Whether this file contains only forwarding export declarations. */
  readonly isReExportOnly?: boolean;
  readonly functionCount: number;
  readonly lineCount: number;
  readonly path: string;
}
