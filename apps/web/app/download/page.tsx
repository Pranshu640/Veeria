import Link from "next/link";
import { cookies } from "next/headers";
import { TesterGate } from "@/components/tester-gate";
import { Icon } from "@/components/icons";
import { asset, releasePage } from "@/lib/release";
import { repo } from "@/lib/repo";
import { testerCookie } from "@/lib/testers";
import "../get-started/setup.css";
import "./download.css";

export const metadata = {
  title: "Download Veeria",
  description:
    "Early builds of Veeria for macOS, Windows and Linux, with install notes for each.",
};

export default async function Download() {
  const tester = (await cookies()).has(testerCookie);
  if (!tester)
    return (
      <main className="guide downloads wrap" id="main">
        <div className="eyebrow">Early testing · 0.2.0</div>
        <h1>
          Download <em>Veeria.</em>
        </h1>
        <p>
          Leave your email to see the downloads for macOS, Windows and Linux.
        </p>
        <TesterGate />
      </main>
    );
  return (
    <main className="guide downloads wrap" id="main">
      <div className="eyebrow">Early testing · 0.2.0</div>
      <h1>
        Download <em>Veeria.</em>
      </h1>
      <p>
        These are early builds for testing the idea. Expect rough edges, and
        start with a disposable repository. All files are also on the{" "}
        <a href={releasePage}>GitHub release ↗</a>.
      </p>
      <p className="thanks">
        Thanks for testing. Send feedback and bugs through the Feedback button
        in the app, <a href={repo + "/issues/new"}>open an issue ↗</a> or send
        a pull request.
      </p>

      <section id="macos">
        <h2>macOS</h2>
        <p>
          Signed with an Apple Developer ID and notarized by Apple. Open the
          DMG, drag Veeria to Applications and launch it like any other app.
          Requires Apple Silicon (M1 or newer) and macOS 11 or later.
        </p>
        <div className="row actions">
          <a className="primary" href={asset("macos-arm64.dmg")}>
            <Icon name="download" />
            Download for Apple Silicon
          </a>
        </div>
        <p className="note">
          On an Intel Mac, follow the{" "}
          <Link href="/get-started">source build guide</Link>.
        </p>
      </section>

      <section id="windows">
        <h2>Windows</h2>
        <p>
          The Windows build is <strong>not signed</strong> yet. When you run
          the installer, Microsoft Defender SmartScreen will warn that it
          comes from an unknown publisher. Select{" "}
          <strong>More info</strong>, then <strong>Run anyway</strong>. Your
          browser may also ask you to keep the download.
        </p>
        <div className="row actions">
          <a className="primary" href={asset("windows-x64-setup.exe")}>
            <Icon name="download" />
            Download installer (.exe)
          </a>
          <a className="secondary" href={asset("windows-x64.msi")}>
            MSI package
          </a>
        </div>
        <p className="note">Windows 10 or 11, 64-bit.</p>
      </section>

      <section id="linux">
        <h2>Linux</h2>
        <p>
          The Linux packages are <strong>not signed</strong> either. Check the
          SHA-256 file next to each download on the release page if you want
          to verify it. The AppImage runs on most distributions: make it
          executable, then open it.
        </p>
        <div className="row actions">
          <a className="primary" href={asset("linux-x86_64.AppImage")}>
            <Icon name="download" />
            AppImage
          </a>
          <a className="secondary" href={asset("linux-amd64.deb")}>
            .deb
          </a>
          <a className="secondary" href={asset("linux-x86_64.rpm")}>
            .rpm
          </a>
        </div>
        <pre>
          <code>chmod +x veeria-0.2.0-linux-x86_64.AppImage{"\n"}./veeria-0.2.0-linux-x86_64.AppImage</code>
        </pre>
        <p className="note">
          64-bit x86. The app needs WebKitGTK 4.1, which recent Ubuntu, Debian
          and Fedora releases include.
        </p>
      </section>

      <details className="niche" id="niche">
        <summary className="secondary">Niche stuff</summary>
        <section id="arch">
          <h2>Arch Linux</h2>
          <p>
            A pacman package built from the same Linux release. It pulls in
            WebKitGTK 4.1 and the other libraries it needs. It ships its own{" "}
            <code>opencode</code> binary, so pacman will offer to replace
            Arch&rsquo;s <code>opencode</code> package if you have it.
          </p>
          <div className="row actions">
            <a className="primary" href={asset("linux-x86_64.pkg.tar.zst")}>
              <Icon name="download" />
              .pkg.tar.zst
            </a>
          </div>
          <pre>
            <code>sudo pacman -U veeria-0.2.0-linux-x86_64.pkg.tar.zst</code>
          </pre>
          <p className="note">64-bit x86, unsigned like the other Linux builds.</p>
        </section>
      </details>

      <section>
        <h2>After you install</h2>
        <p>
          Open the sample project first. Veeria starts with free models
          through OpenCode, so you don’t need an API key. The{" "}
          <Link href="/get-started#free-ai">setup guide</Link> covers
          provider keys and coding-agent CLIs.
        </p>
      </section>
    </main>
  );
}
