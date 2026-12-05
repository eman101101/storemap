/**
 * Types for scripts/deploy.mjs. Hand-written (the Worker's tsconfig has no
 * allowJs), so test/deploy.test.ts can drive the chain with recorded commands.
 */
export interface DeployOptions {
  /** The command line after the script: `--dry-run` is the one flag it knows. */
  argv?: string[];
  env?: Record<string, string | undefined>;
  /** The repository root: holds frontend/ and wrangler.jsonc. */
  root?: string;
  /** Runs a command; `stdout` is filled in only when the caller asked to capture it. */
  run?: (
    command: string,
    args: string[],
    options?: { env?: Record<string, string | undefined>; capture?: boolean }
  ) => Promise<{ status: number; stdout: string }>;
  log?: (line: string) => void;
  warn?: (line: string) => void;
}

/** The whole chain. Resolves with the exit code. */
export function deploy(options?: DeployOptions): Promise<number>;
