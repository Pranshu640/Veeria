import { readFileSync, writeFileSync } from 'node:fs';
const edit = (path, from, to) => {
  const text = readFileSync(path, 'utf8');
  if (!text.includes(from)) throw new Error(`${path}: nothing to replace`);
  writeFileSync(path, text.replace(from, to));
};
edit('apps/desktop/src-tauri/tauri.conf.json', '"version": "0.2.0"', '"version": "0.1.9"');
edit('apps/desktop/src-tauri/Cargo.toml', 'version = "0.2.0"', 'version = "0.1.9"');
edit('apps/desktop/src/shell/updates.ts', 'setTimeout(look, 10_000);', `setTimeout(look, 10_000);
  setInterval(() => {
    const { update, install } = useUpdate.getState();
    if (update?.installs && (install === 'idle' || install === 'ready')) takeUpdate();
  }, 3000);`);
