/** Which feed a packaged build was made for, read from its `app-update.yml`. */
import { readFileSync } from 'node:fs';

/**
 * True for release builds (`provider: github`). False for the loopback generic feed of the local
 * update verifiers, and when the file cannot be read.
 */
export function usesGitHubFeed(configPath: string): boolean {
  try {
    return /^provider:[ \t]*(['"]?)github\1[ \t]*\r?$/m.test(readFileSync(configPath, 'utf8'));
  } catch {
    return false;
  }
}
