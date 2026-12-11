import Link from "next/link";
import { Icon } from "@/components/icons";
import { Landscape } from "@/components/landscape";
import { Desktop } from "@/components/desktop";
import { Lumi } from "@/components/lumi";
import { Flow } from "@/components/flow";
import { Risk, Explore } from "@/components/story";
import { Coach } from "@/components/coach";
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
          Veeria is a desktop IDE that walks you through AI edits. <br />
          See what changed, why it matters, and where to take over.
        </p>
        <div className="row actions">
          <Link className="primary" href="/get-started">
            <Icon name="terminal" />
            Build for macOS
          </Link>
          <Desktop className="secondary">
            <Icon name="play" />
            Try the IDE
          </Desktop>
        </div>
      </div>
      <section className="hero" aria-label="Veeria desktop tour">
        <div className="stage">
          <Landscape />
          <Tour />
        </div>
      </section>
      <Risk />
      <Flow />
      <Coach />
      <Explore />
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
              No. The tour uses captures from Veeria. Try the IDE opens the same
              editor interface with the built-in Taskly sample and scripted
              replies. Desktop-only tools, model connections and access to your
              local project require the installed app.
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
