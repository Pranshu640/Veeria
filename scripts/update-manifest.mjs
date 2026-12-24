// Signs one release file for in-app updates and writes the JSON the app reads for its system.
//   node scripts/update-manifest.mjs <tag> <system> <kind>=<file> [<kind>=<file> ...]
//   e.g. node scripts/update-manifest.mjs v0.2.0 windows-x86_64 nsis=out/setup.exe msi=out/app.msi
// Needs TAURI_SIGNING_PRIVATE_KEY (the key itself). Writes update-<system>.json next to the files.
// Each system gets its own JSON, so the Mac build and the CI builds never edit a shared file.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [tag, system, ...files] = process.argv.slice(2);
if (!tag || !system || !files.length || files.some((f) => !f.includes('='))) {
  console.error('usage: update-manifest.mjs <tag> <system> <kind>=<file> ...');
  process.exit(2);
}
if (!process.env.TAURI_SIGNING_PRIVATE_KEY) {
  console.error('TAURI_SIGNING_PRIVATE_KEY is not set');
  process.exit(2);
}

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'desktop');
const { version, plugins } = JSON.parse(readFileSync(join(desktop, 'src-tauri', 'tauri.conf.json'), 'utf8'));
// Both files are base64 of a comment line and a base64 line that holds the key's id in bytes 2 to 10.
const keyId = (text) => Buffer.from(Buffer.from(text, 'base64').toString().split('\n')[1] ?? '', 'base64').subarray(2, 10).toString('hex');
// The updater keys macOS as "darwin"; the file name keeps the name the app and the installers use.
const target = system.replace(/^macos-/, 'darwin-');
const platforms = {};
for (const f of files) {
  const [kind, path] = [f.slice(0, f.indexOf('=')), resolve(f.slice(f.indexOf('=') + 1))];
  // Without a password set, the CLI would stop and ask for one.
  const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '' };
  // pnpm is a .cmd file on Windows, which needs a shell; run the CLI's own script instead.
  execFileSync(process.execPath, [join(desktop, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), 'signer', 'sign', '--app-version', version, path], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  const signature = readFileSync(`${path}.sig`, 'utf8').trim();
  // Installed copies would refuse every file of this release.
  if (keyId(signature) !== keyId(plugins.updater.pubkey)) {
    rmSync(`${path}.sig`);
    console.error('This key does not belong to plugins.updater.pubkey in tauri.conf.json.');
    process.exit(1);
  }
  platforms[`${target}-${kind}`] = {
    url: `https://github.com/Pranshu640/Veeria/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(basename(path))}`,
    signature,
  };
  // The signature travels in the JSON.
  rmSync(`${path}.sig`);
}
const out = join(dirname(resolve(files[0].slice(files[0].indexOf('=') + 1))), `update-${system}.json`);
writeFileSync(out, `${JSON.stringify({ version, platforms }, null, 2)}\n`);
console.log(out);
