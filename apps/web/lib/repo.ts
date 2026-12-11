export const repo = "https://github.com/Pranshu640/Veeria";
export const commands = [
  "git clone " + repo + ".git veeria",
  "cd veeria",
  "pnpm install",
  "node scripts/fetch-opencode.mjs --skip-deps",
  "pnpm --filter @veeria/desktop tauri dev",
].join("\n");
