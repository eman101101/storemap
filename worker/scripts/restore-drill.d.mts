/**
 * Types for scripts/restore-drill.mjs. Hand-written (the Worker's tsconfig
 * has no allowJs), so test/backup.test.ts can drive the drill with recorded
 * commands.
 */
export interface RestoreDrillOptions {
  /** The command line after the script: `--file <dump.sql.gz>`, or `--remote` with `--key <object>`. */
  argv?: string[];
  env?: Record<string, string | undefined>;
  /** Where the temporary directory is made. */
  tmp?: string;
  /** Runs a command; `stdout` is filled in only when the caller asked to capture it (`'binary'`: the bytes as they came). */
  run?: (
    command: string,
    args: string[],
    options?: { cwd?: string; env?: Record<string, string | undefined>; capture?: boolean | 'binary' }
  ) => Promise<{ status: number; stdout: string | Buffer }>;
  log?: (line: string) => void;
  warn?: (line: string) => void;
}

/** The drill. Resolves with the exit code: 0 every table is at its manifest count, 1 something is not or a command failed, 2 nothing was run. */
export function restoreDrill(options?: RestoreDrillOptions): Promise<number>;
