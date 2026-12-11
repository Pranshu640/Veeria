import { Lumi } from "@/components/lumi";
import { Desktop } from "@/components/desktop";

import { commands, repo } from "@/lib/repo";
import { CopyBlock, Providers } from "@/components/setup";
import "./setup.css";
export const metadata = {
  title: "Build Veeria for macOS",
  description:
    "Build and run the desktop app from source, choose a provider and try a review.",
};
export default function Setup() {
  return (
    <main className="guide wrap" id="main">
      <Lumi
        pose="play"
        tip="I like a clean workspace. Start with the sample project."
      />
      <div className="eyebrow">macOS · Early development</div>
      <h1>
        Build <em>Veeria.</em>
      </h1>
      <p>
        Run the desktop app from source. For packaged builds, check{" "}
        <a href={repo + "/releases"}>GitHub Releases ↗</a>.
      </p>
      <section>
        <h2>01 &nbsp; Prepare your Mac</h2>
        <p>
          Install Git, Xcode Command Line Tools, stable Rust, Node.js 22 or
          newer and pnpm 10. The{" "}
          <a href={repo + "/blob/main/docs/dev-setup.md"}>
            development guide ↗
          </a>{" "}
          covers prerequisites.
        </p>
      </section>
      <section>
        <h2>02 &nbsp; Launch the app</h2>
        <p>
          Run these commands in Terminal. The setup script downloads the pinned
          OpenCode build for your Mac.
        </p>
        <CopyBlock code={commands} />
      </section>
      <section>
        <h2>03 &nbsp; Connect an agent</h2>
        <p>
          Choose a free model through OpenCode or enter a provider key in
          Veeria. If you have a supported CLI installed, sign in from Terminal
          and select that connection in the app.
        </p>
        <Providers />
      </section>
      <section>
        <h2>04 &nbsp; Try a small change</h2>
        <p>
          Use a disposable repository without sensitive files. Ask the agent to
          add a small feature, inspect the plan, and review the resulting diff.
          Model requests can include code and project context.
        </p>
        <Desktop>Practice with the sample first →</Desktop>
      </section>
    </main>
  );
}
