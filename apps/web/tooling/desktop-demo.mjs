// Build the very same Vite entry that the desktop app ships. No Rust, account or API required.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
const desktop = fileURLToPath(new URL("../../desktop/", import.meta.url));
const dest = fileURLToPath(new URL("../public/taskly/", import.meta.url));
const index = join(dest, "index.html");
if (!existsSync(join(desktop, "package.json"))) {
  if (!existsSync(index))
    throw new Error(
      "Build in the Veeria workspace or include public/taskly from that build.",
    );
} else {
  const cli = join(desktop, "node_modules/vite/bin/vite.js");
  if (!existsSync(cli))
    throw new Error(
      "Install workspace dependencies with pnpm install --frozen-lockfile at the repository root (including @veeria/desktop).",
    );
  execFileSync(
    process.execPath,
    [
      cli,
      "build",
      "--base",
      "/taskly/",
      "--outDir",
      dest,
      "--emptyOutDir",
      "--logLevel",
      "warn",
    ],
    {
      cwd: desktop,
      stdio: "inherit",
      env: { ...process.env, VITE_VEERIA_DEMO: "1" },
    },
  );
  const page = readFileSync(index, "utf8");
  // The sample has the same entry points that the desktop smoke suite exercises.
  writeFileSync(
    index,
    page.replace("</body>", '<script src="/taskly/launch.js"></script></body>'),
  );
  writeFileSync(
    join(dest, "launch.js"),
    readFileSync(new URL("./launch.js", import.meta.url)),
  );
}
