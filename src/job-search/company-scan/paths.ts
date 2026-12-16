// Where the company scan keeps its files.
// On Render the disk mounted at /data survives restarts, so we use it when it is there.
// Locally we fall back to ./data. COMPANY_DATA_DIR overrides both.
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

export const DATA_DIR = resolve(process.env.COMPANY_DATA_DIR ?? (existsSync('/data') ? '/data' : 'data'));

export function dataFile(name: string): string {
  mkdirSync(DATA_DIR, { recursive: true });
  return resolve(DATA_DIR, name);
}

// The company list ships with the code (company_list.json in the project root), because
// the Docker image only carries what we copy into it.
export const COMPANY_LIST_FILE = resolve(process.env.COMPANY_LIST_FILE ?? 'company_list.json');
