import Link from "next/link";
import { Icon } from "@/components/icons";
import { Playground } from "@/components/playground";
import { Tour } from "@/components/tour";
import { repo } from "@/lib/repo";

export default function Home() {
  return (
    <main id="main">
      <div className="intro">
        <h1>
          Ship code you{" "}
          <em>
            understand.
            <svg
              viewBox="0 0 420 25"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path d="M5 20Q147 -4 410 13Q251 2 71 20" />
            </svg>
          </em>
        </h1>
        <p>
          Veeria is a desktop IDE for reviewing AI edits. <br />
          See what changed, follow the calls, and write the tricky bits
          yourself.
        </p>
        <div className="row actions">
          <Link className="primary" href="/get-started">
            <Icon name="terminal" />
            Build for macOS
          </Link>
          <a className="secondary" href="#review">
            <Icon name="play" />
            Try the demo
          </a>
        </div>
      </div>
      <Playground />
      <Tour />
      <section id="faq" className="wrap feature">
        <div className="copy">
          <div className="eyebrow">Before you build</div>
          <h2>
            Good to <em>know.</em>
          </h2>
          <Link className="primary" href="/get-started">
            Get started ↗
          </Link>
        </div>
        <div className="questions">
          <details open>
            <summary>Can I keep using my coding agent?</summary>
            <p>
              Connect a signed-in CLI such as Codex, Claude Code or Gemini. You
              can also add a provider key or try a free model through OpenCode.
              Provider limits and fees apply.{" "}
              <Link href="/get-started#providers">See setup options ↗</Link>
            </p>
          </details>
          <details>
            <summary>Do I review every line?</summary>
            <p>
              It depends on risk. Veeria can apply mechanical edits
              automatically and group routine changes by function. Higher-risk
              edits get a closer review in smaller groups of lines.
            </p>
          </details>
          <details>
            <summary>Which languages work best?</summary>
            <p>
              TypeScript, JavaScript and Python have the strongest support.
              Parsing, call graphs and project checks vary across languages.
            </p>
          </details>
          <details>
            <summary>What happens to my code?</summary>
            <p>
              Veeria keeps project history locally. Model requests can send code
              and context to external providers, including fallback models.
              Start with a disposable repository without sensitive files.
            </p>
          </details>
          <details>
            <summary>Does this demo use an AI model?</summary>
            <p>
              No. This page uses a scripted diff, a session simulator and a
              small expression checker. Everything you type in Coach stays in
              this tab. The desktop app works on your own project with your
              configured providers.
            </p>
          </details>
          <details>
            <summary>Where can I get the app?</summary>
            <p>
              See <a href={repo + "/releases"}>GitHub Releases ↗</a> for
              available packages or follow the{" "}
              <Link href="/get-started">macOS source build guide</Link>.
            </p>
          </details>
        </div>
      </section>
    </main>
  );
}
