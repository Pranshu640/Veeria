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
      <section id="free-ai">
        <h2>03 &nbsp; Start with free AI</h2>
        <p>
          Keep the default OpenCode connection to try a free hosted model
          without an API key. When a model is unavailable or rate-limited,
          Veeria tries the next available model with your conversation context.
        </p>
        <p>
          For a backup when OpenCode’s shared allowance runs out, add an
          OpenRouter key in Settings. Veeria can then try OpenRouter’s free
          models. You can also add a Groq key. Provider limits and pricing
          apply. Only connect providers you trust with your code and chat
          history.
        </p>
        <h3>Already use a coding agent?</h3>
        <p>
          Sign in to an installed CLI from Terminal and select that connection
          in Veeria.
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
