# Signed macOS release

`pnpm release:mac` builds a veeria `.dmg` that is signed with a Developer ID,
notarized by Apple and stapled, so testers can open it with no Gatekeeper
warning. It runs on a Mac only. The finished file lands in `release/`
(git-ignored) as `veeria-<version>-macos-<arch>.dmg`, with a `.sha256` next to it.

Nothing secret lives in the repo. The certificate stays in your login keychain
and the notary password is stored by Apple's own `notarytool` in your keychain.

## One-time setup

### 1. Developer ID Application certificate

You need a **Developer ID Application** certificate (not "Apple Development"
or "Mac App Distribution").

1. Open Xcode, then **Settings > Accounts**, pick your Apple ID and team,
   and click **Manage Certificates**.
2. Click **+** and choose **Developer ID Application**. Only the team's
   Account Holder can create one.
3. Check it is there:

   ```sh
   security find-identity -v -p codesigning
   ```

   You should see a line like
   `"Developer ID Application: Your Name (ABCDE12345)"`. The ten characters in
   brackets are your Team ID.

No Xcode? Create a certificate signing request in Keychain Access
(**Certificate Assistant > Request a Certificate From a Certificate
Authority**, saved to disk), upload it at
developer.apple.com > Certificates > **+** > Developer ID Application, then
double-click the downloaded `.cer` to add it to your login keychain.

### 2. Notary credentials

1. Make an app-specific password at account.apple.com > **Sign-In and
   Security > App-Specific Passwords**. Name it "veeria notary".
2. Store it in your keychain under the profile name `veeria-notary`:

   ```sh
   xcrun notarytool store-credentials veeria-notary \
     --apple-id you@example.com --team-id ABCDE12345
   ```

   It prompts for the app-specific password. Paste it there, never into a
   file or chat.

Prefer an App Store Connect API key? Export `APPLE_API_KEY` (key ID),
`APPLE_API_ISSUER` (issuer ID) and `APPLE_API_KEY_PATH` (path to the
`AuthKey_*.p8`, kept outside the repo) instead. The script uses those when set.

### 3. Update key

veeria installs a new version by itself only when the file is signed with its
own update key. This is separate from Apple's certificate and is made once:

```sh
pnpm --filter @veeria/desktop tauri signer generate --ci -w ~/.tauri/veeria.key
```

- The public half (`~/.tauri/veeria.key.pub`) goes in `plugins.updater.pubkey`
  in `apps/desktop/src-tauri/tauri.conf.json`. While that is empty, veeria only
  says a new version is out and opens the download page.
- The private half stays on the Mac and in the repository secret
  `TAURI_SIGNING_PRIVATE_KEY`, which the release workflow uses for Windows and
  Linux:

  ```sh
  gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/veeria.key
  ```

Keep a backup. Copies already installed trust only this key, so without it they
can't be updated from inside the app any more. Anyone who has it can sign
updates, so never commit it or paste it anywhere.

### 4. Check

```sh
bash scripts/release-mac.sh --check
```

## Making a release

Raise the version first, in both `apps/desktop/src-tauri/tauri.conf.json` and
`apps/desktop/src-tauri/Cargo.toml` (a test checks that they agree). An update is
only offered to people on a lower version, so replacing the files of an existing
release reaches nobody.

```sh
pnpm install
pnpm release:mac
```

Set `RELEASE_TAG` when the release's tag is not `v<version>`.

What it does:

1. Finds your Developer ID identity (or reads `APPLE_SIGNING_IDENTITY` from a
   git-ignored `.env.signing` if you have more than one).
2. Fetches the pinned OpenCode sidecar and TypeScript, and signs any native
   file inside the bundled resources.
3. Runs `tauri build` with `tauri.bundle.conf.json`. Tauri signs the app and
   the OpenCode sidecar with the hardened runtime and
   `src-tauri/Entitlements.plist`.
4. Notarizes the app and staples it, so it opens offline too.
5. Wraps it in a DMG (with an Applications shortcut), signs, notarizes and
   staples the DMG.
6. Asks Gatekeeper (`spctl`) to assess both, then prints the SHA-256.
7. Packs the stapled app again as `veeria-<version>-macos-<arch>.app.tar.gz`,
   signs it with the update key and writes the update file:
   `update-macos-aarch64.json` on Apple silicon (the archive says `arm64`),
   `update-macos-x86_64.json` on Intel. Upload both to the release next to the
   DMG.

The release workflow does the same for Windows and the Linux AppImage. The
`.deb`, `.rpm` and Arch packages belong to the package manager, so those copies
open the download page instead.

Notarization usually takes 2 to 10 minutes per submission.

## When it fails

- **"no Developer ID Application certificate"**: step 1. An "Apple
  Development" certificate will not do.
- **"Apple did not accept"**: the script prints Apple's log, which names the
  file that failed. The usual cause is an unsigned native file in
  `src-tauri/resources/`.
- **The app starts but the agent never connects**: the OpenCode sidecar was
  killed by the hardened runtime. Check `Entitlements.plist` still has the JIT
  and library-validation entries.
- **Builds are per architecture.** A build on an Apple Silicon Mac runs on
  Apple Silicon only. Intel testers need a build with
  `--target x86_64-apple-darwin` (not wired up yet).
