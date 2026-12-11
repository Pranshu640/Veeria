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

### 3. Check

```sh
bash scripts/release-mac.sh --check
```

## Making a release

```sh
pnpm install
pnpm release:mac
```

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
