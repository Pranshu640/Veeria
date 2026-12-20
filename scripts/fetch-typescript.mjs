#!/usr/bin/env node
// Fetches the pinned TypeScript 7 native build for a packaged veeria (VEE-041).
//
//   node scripts/fetch-typescript.mjs [--target <rust target triple>]
//
// Downloads `@typescript/typescript-<platform>` for the pinned version, checks it
// against the sha512 pinned below (not just the registry's own claim), and
// unpacks it to apps/desktop/src-tauri/resources/typescript/. That is `lib/tsc`
// (the compiler and language server, run as `tsc --lsp --stdio`) plus the
// `lib.*.d.ts` files it reads from beside itself. Its Apache-2.0 licence and
// NOTICE are committed in resources/licenses/. The output is git-ignored. A copy
// that already matches is kept.

import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export const VERSION = "7.0.2"

// npm platform and sha512 (npm "integrity") per Rust target triple.
const PACKAGES = {
  "aarch64-apple-darwin": ["darwin-arm64", "gowzar9MwS/aRWp6f3a4KUqzRjAZjOsmGNCM6LcTgXum+dBfgsBVMN+AgvOCCbguXyick6LJhpBszxMebJ8syA=="],
  "x86_64-apple-darwin": ["darwin-x64", "SZ9xZInqApNlNGc9s0W1VSsktYSOe9cFqNOIqmN1Gs8SmkjKZYFt017G4VwPxASInODuAdbTW7sXiFUf893RgA=="],
  "x86_64-unknown-linux-gnu": ["linux-x64", "EYdf2cNg7rgCWJnxCdJ+F3V39O8ihb37eHAu1LK8oAFizgTQbPOK7zHHXbPt8rX24COqODXeI3sIf0fCXG7H/A=="],
  "aarch64-unknown-linux-gnu": ["linux-arm64", "Qh4eU4/y3yDjnfjjyPYihMj5/ODIlmt+Bzu17OI+fiSRDW57QmU5SiN63exPRNJPKUzcc1INa1NXdrJ+MqHjUQ=="],
  "x86_64-pc-windows-msvc": ["win32-x64", "0BQ3HkAHHlKLSp1qRvf3SUhGpGsDuhB/jgFw75guyqbxJqEaS0Cw/VFO8i2nHglJUzQCRtMMR/IBAKE3ETMC4g=="],
  "aarch64-pc-windows-msvc": ["win32-arm64", "Gyl1Vy6OsWesLzmq+EP0Fb7b4Nid5232AvcA2SFcdYreldpNtYFFofPjnt62y9hQy7VTaZp65ICJjuAQRaVcIQ=="],
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const resources = join(root, "apps/desktop/src-tauri/resources")

function hostTarget() {
  const arch = { arm64: "aarch64", x64: "x86_64" }[process.arch]
  const os = { darwin: "apple-darwin", linux: "unknown-linux-gnu", win32: "pc-windows-msvc" }[process.platform]
  if (!arch || !os) throw new Error(`no TypeScript native build for ${process.platform}/${process.arch}`)
  return `${arch}-${os}`
}

async function fetchTypescript(target) {
  const entry = PACKAGES[target]
  if (!entry) throw new Error(`no pinned TypeScript package for ${target}; known: ${Object.keys(PACKAGES).join(", ")}`)
  const [platform, integrity] = entry
  const pkg = `@typescript/typescript-${platform}`
  const out = join(resources, "typescript")
  const exe = target.includes("windows") ? ".exe" : ""
  const stamp = join(out, ".sha512")
  if (existsSync(join(out, "lib", `tsc${exe}`)) && existsSync(stamp) && readFileSync(stamp, "utf8").trim() === integrity) {
    console.log(`TypeScript ${VERSION} for ${target} already in place`)
    return
  }
  const url = `https://registry.npmjs.org/${pkg}/-/typescript-${platform}-${VERSION}.tgz`
  console.log(`downloading ${url}`)
  const r = await fetch(url)
  if (!r.ok) throw new Error(`GET ${url}: HTTP ${r.status}`)
  const tgz = Buffer.from(await r.arrayBuffer())
  const got = createHash("sha512").update(tgz).digest("base64")
  if (got !== integrity) throw new Error(`checksum mismatch for ${pkg}@${VERSION}: got sha512-${got}`)
  const tmp = mkdtempSync(join(tmpdir(), "veeria-ts-"))
  try {
    const file = join(tmp, "pkg.tgz")
    writeFileSync(file, tgz)
    // Relative paths from inside the folder: GNU tar (Git Bash on Windows) reads "C:\..." as a remote host.
    execFileSync("tar", ["-xzf", "pkg.tgz"], { cwd: tmp, stdio: "inherit" })
    rmSync(out, { recursive: true, force: true })
    mkdirSync(out, { recursive: true })
    cpSync(join(tmp, "package/lib"), join(out, "lib"), { recursive: true })
    if (!exe) chmodSync(join(out, "lib/tsc"), 0o755)
    writeFileSync(stamp, integrity + "\n")
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  console.log(`wrote ${out}`)
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("fetch-typescript.mjs")) {
  const args = process.argv.slice(2)
  const ti = args.indexOf("--target")
  try {
    await fetchTypescript(ti >= 0 ? args[ti + 1] : hostTarget())
  } catch (e) {
    console.error(`fetch-typescript: ${e.message}`)
    process.exit(1)
  }
}
