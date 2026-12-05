/**
 * Types for scripts/upload-sourcemaps.mjs. Hand-written (the Worker's tsconfig
 * has no allowJs), so test/upload-sourcemaps.test.ts can import the script.
 */
export interface UploadedFile {
  /** The file on this machine. */
  path: string;
  /** The name the tracker files it under. */
  name: string;
  bytes: number;
}

export interface UploadOptions {
  /** SENTRY_AUTH_TOKEN. */
  token: string;
  /** SENTRY_ORG: the organization's slug. */
  org: string;
  /** SENTRY_PROJECT: the project's slug. */
  project: string;
  /** The project's DSN: only its host is read, to find the API. */
  dsn: string;
  /** The commit the build came from. */
  release: string;
  /** Files, and directories (every *.map below them). */
  paths: string[];
  /** The API's base URL — derived from the DSN's host when left out. */
  baseUrl?: string;
  log?: (line: string) => void;
}

export interface UploadResult {
  release: string;
  /** False when the tracker already had the release. */
  created: boolean;
  files: UploadedFile[];
}

/** Where a DSN's API lives. Throws when the DSN is not one. */
export function apiBase(dsn: string): string;
/** The name a file is uploaded under — the name a stack frame is looked up by. */
export function artifactName(file: string): string;
export function uploadSourceMaps(options: UploadOptions): Promise<UploadResult>;
/** The command line. Resolves with the exit code. */
export function main(
  argv: string[],
  env: Record<string, string | undefined>,
  io?: { log?: (line: string) => void; error?: (line: string) => void }
): Promise<number>;
