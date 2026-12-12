// Build identity shown in Settings > About and the macOS About box (VEE-084), so a tester can
// name their exact build without Terminal. CI sets GITHUB_RUN_NUMBER; local builds use the time.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const git = (cmd) => {
  try {
    return execSync(`git ${cmd}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
};
const tauriConf = JSON.parse(readFileSync(new URL('./src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
const now = new Date();

export const BUILD = {
  version: tauriConf.version,
  build: process.env.VEERIA_BUILD ?? process.env.GITHUB_RUN_NUMBER ?? now.toISOString().slice(0, 16).replace(/[-:T]/g, ''),
  revision: (process.env.GITHUB_SHA ?? git('rev-parse HEAD')).slice(0, 10) || 'unknown',
  dirty: git('status --porcelain --untracked-files=no') !== '',
  date: now.toISOString().slice(0, 10),
};
