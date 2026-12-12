import Link from "next/link";
import { Icon } from "@/components/icons";
import { asset, releasePage } from "@/lib/release";
import "../get-started/setup.css";
import "./download.css";

export const metadata = {
  title: "Download Veeria",
  description:
    "Early builds of Veeria for macOS, Windows and Linux, with install notes for each.",
};

export default function Download() {
  return (
    <main className="guide downloads wrap" id="main">
      <div className="eyebrow">Pre-launch build · 0.1.0</div>
      <h1>
        Download <em>Veeria.</em>
      </h1>
      <p>
        These are early builds for trying Veeria before launch. Expect rough
        edges, and start with a disposable repository. All files are also on
        the <a href={releasePage}>GitHub release ↗</a>.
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
          <code>chmod +x veeria-0.1.0-linux-x86_64.AppImage{"\n"}./veeria-0.1.0-linux-x86_64.AppImage</code>
        </pre>
        <p className="note">
          64-bit x86. The app needs WebKitGTK 4.1, which recent Ubuntu, Debian
          and Fedora releases include.
        </p>
      </section>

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
