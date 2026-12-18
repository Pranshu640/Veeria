"use client";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { repo } from "@/lib/repo";

function guessPlatform() {
  const agent = navigator.userAgent;
  if (/Android|iPhone|iPad/.test(agent)) return "other";
  // iPadOS reports itself as a Mac; touch support gives it away.
  if (/Mac/.test(agent)) return navigator.maxTouchPoints > 1 ? "other" : "macos";
  if (/Win/.test(agent)) return "windows";
  if (/Linux|X11/.test(agent)) return "linux";
  return "other";
}

export function TesterGate() {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "saving">("idle");
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setState("saving");
    setError("");
    try {
      const response = await fetch("/api/testers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: form.get("email"),
          company: form.get("company"),
          platform: guessPlatform(),
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "Something went wrong. Please try again.");
      }
      router.refresh();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setState("idle");
    }
  }

  return (
    <section className="gate" id="tester">
      <h2>Join the early testers</h2>
      <p>
        Veeria is in an early testing phase. We&rsquo;re still finding out
        whether the idea works, so your feedback, reviews and bug reports
        matter more than anything right now. Tell us through the Feedback
        button in the app, <a href={repo + "/issues/new"}>open an issue on
        GitHub ↗</a>, or send a pull request. Everything is welcome: this is a
        community project.
      </p>
      <form onSubmit={submit}>
        <label htmlFor="tester-email">Your email</label>
        <div className="row">
          <input
            id="tester-email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            required
            maxLength={254}
          />
          <button className="primary" type="submit" disabled={state === "saving"}>
            {state === "saving" ? "Saving…" : "Show downloads"}
          </button>
        </div>
        <input
          className="trap"
          name="company"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
        />
        <p className="error" role="alert">
          {error}
        </p>
      </form>
      <p className="note">
        Giving your email doesn&rsquo;t create an account. We only keep it for
        the testing phase, so we can reach you about bugs, fixes and new
        builds, and invite you to the tester community.
      </p>
    </section>
  );
}
