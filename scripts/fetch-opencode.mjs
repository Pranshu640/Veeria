#!/usr/bin/env node
// Fetches the pinned OpenCode build for a packaged veeria (VEE-033).
//
//   node scripts/fetch-opencode.mjs [--target <rust target triple>] [--skip-deps]
//
// 1. Downloads OpenCode's per-platform npm package for the pinned version,
//    checks it against the sha512 pinned below (not just the registry's own
//    claim), and writes the binary to
//    apps/desktop/src-tauri/binaries/opencode-<target>[.exe] (Tauri externalBin).
// 2. Pre-installs OpenCode's plugin dependency (@opencode-ai/plugin) into
//    apps/desktop/src-tauri/resources/opencode-deps, so the app's first start
//    needs no download. The core copies it into each project's OpenCode config.
//
// Both outputs are git-ignored. Re-running is cheap: a file that already
// matches is kept.

import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

// Keep in step with PINNED_VERSION in crates/veeria-engine/src/opencode.rs.
export const VERSION = "1.19.6"

// npm package and sha512 (npm "integrity") per Rust target triple.
const PACKAGES = {
  "aarch64-apple-darwin": ["opencode-darwin-arm64", "GZjEsOTlr/e8fUF+lsFtTJGNIyHfUZcN9+iN6uXAbsH6t1PJABZrWE+5Lu2raX7g/EUXXCCB9NJ9L0AyMcWkKA=="],
  "x86_64-apple-darwin": ["opencode-darwin-x64", "70AIcsjh9ywsh+cuRmSkMziKm/doJ0u9J/5BvU/ZCBpRYPWlKupGNWFRNua3xfjMqSjGuAmbQI2HjFpN+1OPyg=="],
  "x86_64-unknown-linux-gnu": ["opencode-linux-x64", "SUQS023u46+2+wMUej1Cm8VSFpHUd2c6cO4m2r7suRaCgrdIjR1iXr7ebl31xb/gHzaYS65xnj1fxRqHpzhU1A=="],
  "aarch64-unknown-linux-gnu": ["opencode-linux-arm64", "WnlZe6BgxKMeauniWrfiKNSq2tkz4FGwAdsBMeN5WPwsxURVu6Qm2eQuv1SvmJYGEmNKxyVfX3m1worvcP+c9Q=="],
  "x86_64-pc-windows-msvc": ["opencode-windows-x64", "qCh34hNhX4yaNmOfXZXjxbai5Y/HXgTgWKaTk/5TfDEAs+0QWr9OFiebJU/J3tvZnCLktjsEMAXJsoYwKI2mxg=="],
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const tauriDir = join(root, "apps/desktop/src-tauri")

function hostTarget() {
  const arch = { arm64: "aarch64", x64: "x86_64" }[process.arch]
  const os = { darwin: "apple-darwin", linux: "unknown-linux-gnu", win32: "pc-windows-msvc" }[process.platform]
  if (!arch || !os) throw new Error(`no OpenCode build for ${process.platform}/${process.arch}`)
  return `${arch}-${os}`
}

function sha512(buf) {
  return createHash("sha512").update(buf).digest("base64")
}

async function download(url) {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`GET ${url}: HTTP ${r.status}`)
  return Buffer.from(await r.arrayBuffer())
}

async function fetchBinary(target) {
  const entry = PACKAGES[target]
  if (!entry) throw new Error(`no pinned OpenCode package for ${target}; known: ${Object.keys(PACKAGES).join(", ")}`)
  const [pkg, integrity] = entry
  const exe = target.includes("windows") ? ".exe" : ""
  const out = join(tauriDir, "binaries", `opencode-${target}${exe}`)
  const stamp = `${out}.sha512`
  if (existsSync(out) && existsSync(stamp) && readFileSync(stamp, "utf8").trim() === integrity) {
    console.log(`OpenCode ${VERSION} for ${target} already in place`)
    return out
  }
  const url = `https://registry.npmjs.org/${pkg}/-/${pkg}-${VERSION}.tgz`
  console.log(`downloading ${url}`)
  const tgz = await download(url)
  const got = sha512(tgz)
  if (got !== integrity) throw new Error(`checksum mismatch for ${pkg}@${VERSION}: got sha512-${got}`)
  const tmp = mkdtempSync(join(tmpdir(), "veeria-oc-"))
  try {
    const file = join(tmp, "pkg.tgz")
    writeFileSync(file, tgz)
    // Relative paths from inside the folder: GNU tar (Git Bash on Windows) reads "C:\..." as a remote host.
    execFileSync("tar", ["-xzf", "pkg.tgz", `package/bin/opencode${exe}`], { cwd: tmp, stdio: "inherit" })
    mkdirSync(dirname(out), { recursive: true })
    copyFileSync(join(tmp, `package/bin/opencode${exe}`), out)
    if (!exe) chmodSync(out, 0o755)
    writeFileSync(stamp, integrity + "\n")
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  console.log(`wrote ${out}`)
  return out
}

// The same files OpenCode writes into its config folder on first start.
function installDeps() {
  const dir = join(tauriDir, "resources/opencode-deps")
  const marker = join(dir, "node_modules/@opencode-ai/plugin/package.json")
  if (existsSync(marker) && JSON.parse(readFileSync(marker, "utf8")).version === VERSION) {
    console.log("OpenCode plugin dependency already in place")
    return
  }
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { "@opencode-ai/plugin": VERSION } }, null, 2) + "\n")
  const npm = process.platform === "win32" ? "npm.cmd" : "npm"
  // Node refuses to spawn .cmd files without a shell on Windows (CVE-2024-27980).
  execFileSync(npm, ["install", "--no-audit", "--no-fund", "--omit=dev"], { cwd: dir, stdio: "inherit", shell: process.platform === "win32" })
  console.log(`installed @opencode-ai/plugin@${VERSION} into ${dir}`)
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("fetch-opencode.mjs")) {
  const args = process.argv.slice(2)
  const ti = args.indexOf("--target")
  const target = ti >= 0 ? args[ti + 1] : hostTarget()
  try {
    await fetchBinary(target)
    if (!args.includes("--skip-deps")) installDeps()
  } catch (e) {
    console.error(`fetch-opencode: ${e.message}`)
    process.exit(1)
  }
}
