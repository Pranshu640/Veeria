import Link from "next/link";
import { Icon } from "@/components/icons";
import { Landscape } from "@/components/landscape";
import { Lumi } from "@/components/lumi";
import { Flow } from "@/components/flow";
import { Risk, Explore } from "@/components/story";
import { Coach } from "@/components/coach";
import { SampleWindow } from "@/components/sample-window";
import { Tour } from "@/components/tour";
import { repo } from "@/lib/repo";

export default function Home() {
  return (
    <main id="main">
      <div className="intro">
        <h1>
          Keep the agent moving.{" "}
          <em>
            Stay in control.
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
          Veeria is a desktop IDE that sends routine work to your AI agent and
          brings the changes that need your judgment into focus.
        </p>
        <div className="row actions">
          <Link className="primary" href="/get-started">
            <Icon name="terminal" />
            Build for macOS
          </Link>
          <a href="#review" className="secondary">
            <Icon name="play" />
            Try the review
          </a>
        </div>
      </div>
      <section className="hero" aria-label="Try Veeria’s review workflow">
        <div className="stage">
          <Landscape />
          <SampleWindow />
        </div>
      </section>
      <Risk />
      <Flow />
      <Coach />
      <Explore />
      <section className="capture-section" id="desktop-tour">
        <div className="wrap capture-intro">
          <h2>
            Inside the <em>desktop app.</em>
          </h2>
          <p>See where the plan, inline review and Flow appear in Veeria.</p>
        </div>
        <Tour />
      </section>
      <section id="faq" className="wrap split">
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
          <Lumi
            pose="peek"
            tip="Try the sample before opening your own project. I’ve already set it up for you."
          />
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
              The guided review uses an example with three kinds of edits. Open
              the full IDE sample to try the desktop interface with Taskly and
              scripted replies. Connecting an agent or opening your own project
              requires the installed app.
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
