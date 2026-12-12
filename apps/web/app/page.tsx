import Link from "next/link";
import { Icon } from "@/components/icons";
import { Cave, Cliff, OreSeam } from "@/components/cave";
import { Campsite, Waterfall } from "@/components/campsite";
import { Landscape } from "@/components/landscape";
import { Lumi } from "@/components/lumi";
import { Flow } from "@/components/flow";
import { Risk, Explore } from "@/components/story";
import { Coach } from "@/components/coach";
import { HeroDemo } from "@/components/desktop";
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
          Veeria is a desktop IDE that handles routine edits and flags the
          changes that need your judgment.{" "}
          <a href="#free-ai">Start with free AI.</a>
        </p>
        <div className="row actions">
          <Link className="primary" href="/download">
            <Icon name="download" />
            Download
          </Link>
          <a href="#review" className="secondary">
            <Icon name="play" />
            Try the IDE
          </a>
        </div>
      </div>
      <section className="hero" aria-label="Try the Taskly sign-in demo">
        <div className="stage">
          <Landscape />
          <HeroDemo />
        </div>
      </section>
      <div className="valley">
        <Waterfall />
        <section className="wrap split" id="free-ai">
          <div className="copy">
            <div className="eyebrow">Free hosted AI</div>
            <h2>
              Code without a <em>subscription.</em>
            </h2>
            <p>
              Start a task with a free model through OpenCode. If that model
              hits a limit, Veeria tries the next one and brings your
              conversation with it.
            </p>
            <Link href="/get-started#free-ai" className="inline">
              Set up free AI →
            </Link>
          </div>
          <div className="questions routes">
            <details name="routing" open>
              <summary>Start without an API key</summary>
              <p>
                OpenCode’s free models work out of the box. Open a project,
                describe your change and review the plan. You don’t need an AI
                account.
              </p>
            </details>
            <details name="routing">
              <summary>What if a model fills up?</summary>
              <p>
                Veeria rebuilds your thread from local history for the next
                available model. If OpenCode’s shared allowance runs out, Veeria
                skips its other models and tries your configured backups.
              </p>
            </details>
            <details name="routing">
              <summary>Bring your own keys</summary>
              <p>
                Free keys from OpenRouter, Groq or Google AI Studio add their
                free models to the pool. For paid models, connect OpenRouter,
                OpenAI, Anthropic, Gemini, Groq or GMI Cloud with your own key.
              </p>
            </details>
            <small>
              Free usage depends on provider limits and availability. Model
              requests can include your code and project context.
            </small>
          </div>
        </section>
        <Campsite />
      </div>
      <div className="underground">
        <Cliff />
        <Risk />
        <Flow />
        <Coach />
        <OreSeam />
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
                Connect a signed-in CLI such as Codex, Claude Code or Gemini.
                You can also add a provider key or try a free model through
                OpenCode. Provider limits and fees apply.{" "}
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
                Veeria keeps project history locally. Model requests can send
                code and context to external providers, including fallback
                models. Start with a disposable repository without sensitive
                files.
              </p>
            </details>
            <details>
              <summary>Does this demo use an AI model?</summary>
              <p>
                Taskly runs in Veeria’s desktop interface with scripted replies.
                You can explore files, approve a plan and review edits without
                an AI account. Connecting an agent or opening your own project
                requires the installed app.
              </p>
            </details>
            <details>
              <summary>Where can I get the app?</summary>
              <p>
                Early builds for macOS, Windows and Linux are on the{" "}
                <Link href="/download">download page</Link>. You can also
                follow the <Link href="/get-started">source build guide</Link>.
              </p>
            </details>
          </div>
        </section>
        <section className="source">
          <div className="wrap">
            <div className="eyebrow">Open source</div>
            <h2>
              See how <em>Veeria works.</em>
            </h2>
            <p>
              Trace a model switch, read the rules behind a review or change
              them for your own workflow. Veeria’s Rust engine is MIT-licensed.
            </p>
            <div className="row actions">
              <a
                href={repo + "/tree/main/crates/veeria-engine"}
                className="primary"
              >
                <Icon name="git" />
                Explore the engine ↗
              </a>
              <Link className="secondary" href="/get-started">
                Build from source
              </Link>
            </div>
          </div>
        </section>
      </div>
      <Cave />
    </main>
  );
}
