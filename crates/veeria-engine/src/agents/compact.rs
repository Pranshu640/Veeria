//! History compaction for the native loop.
//!
//! Past a token threshold the older part of a conversation becomes one digest
//! message. What the person and veeria said stays word for word: the person's
//! messages, every veeria tool call's answer (plan approval, accepted and
//! rejected changes with their reasons, check results, clarify answers) and
//! the plan itself. File contents and searches are dropped (the agent can read
//! them again), and the agent's own notes are shortened. The digest opens with
//! [`BOUNDARY`] so the agent knows where the verbatim transcript starts.
//!
//! The cut always falls before an assistant message, so tool calls keep their
//! results and Anthropic's user/assistant alternation holds.

use super::native::Style;
use serde_json::{json, Value};
use std::collections::HashMap;

/// First line of a digest.
pub const BOUNDARY: &str = "[veeria: earlier turns were compacted to save context. The person's messages, veeria's answers and the plan below are word for word; file contents and search results were dropped, so read files again when you need them. The conversation after this message is verbatim.]";

/// Context sizes, in estimated tokens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Budget {
    /// Compact once the history is estimated above this.
    pub compact_at: usize,
    /// Keep at least this much of the newest history verbatim.
    pub keep_recent: usize,
}

/// The model window veeria assumes when it doesn't know better.
pub const DEFAULT_WINDOW: usize = 128_000;

impl Budget {
    /// For a model with a `window`-token context: compact at a little over
    /// half of it, keep the newest sixth verbatim. The rest is headroom for
    /// the instructions, tools and the reply.
    pub fn for_window(window: usize) -> Budget {
        Budget {
            compact_at: window * 55 / 100,
            keep_recent: window / 6,
        }
    }

    /// `VEERIA_CONTEXT_WINDOW` overrides the window (tests, small local models).
    pub fn from_env() -> Budget {
        let w = std::env::var("VEERIA_CONTEXT_WINDOW")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .filter(|w| *w >= 4_000)
            .unwrap_or(DEFAULT_WINDOW);
        Budget::for_window(w)
    }
}

/// Estimated tokens in a JSON value. Code runs near three characters a token,
/// prose near four: three keeps the estimate on the safe side.
pub fn estimate(v: &Value) -> usize {
    match v {
        Value::String(s) => s.len() / 3 + 1,
        _ => v.to_string().len() / 3 + 1,
    }
}

pub fn history_tokens(h: &[Value]) -> usize {
    h.iter().map(estimate).sum()
}

/// Whether a provider error says the request was too large for the model.
pub fn is_context_error(msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    [
        "context length",
        "context_length",
        "context window",
        "maximum context",
        "prompt is too long",
        "too many tokens",
        "request too large",
        "reduce the length",
        "input is too long",
        "exceeds the context",
    ]
    .iter()
    .any(|p| m.contains(p))
}

/// The compacted history, or None when it is small enough (or there is no
/// safe place to cut).
pub fn compact(style: Style, history: &[Value], budget: &Budget) -> Option<Vec<Value>> {
    if history_tokens(history) <= budget.compact_at {
        return None;
    }
    let cut = cut_point(history, budget.keep_recent)?;
    let digest = digest(style, &history[..cut]);
    let mut out = vec![json!({"role": "user", "content": digest})];
    out.extend(history[cut..].iter().cloned());
    Some(out)
}

/// Where the verbatim tail starts: the latest assistant message that leaves
/// at least `keep` tokens after it, else the earliest one after the start.
fn cut_point(h: &[Value], keep: usize) -> Option<usize> {
    let is_assistant = |i: usize| h[i]["role"] == "assistant";
    let mut tail = 0;
    let mut best = None;
    for i in (1..h.len()).rev() {
        tail += estimate(&h[i]);
        if is_assistant(i) {
            best = Some(i);
            if tail >= keep {
                break;
            }
        }
    }
    let i = best?;
    // Only an earlier digest before the cut: compacting again saves nothing.
    if i == 1 && is_digest(&h[0]) {
        return None;
    }
    Some(i)
}

fn is_digest(v: &Value) -> bool {
    text_of(&v["content"]).starts_with(BOUNDARY)
}

/// The text parts of a message's content (string or blocks); images and
/// documents become a marker.
fn text_of(c: &Value) -> String {
    match c {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|p| match p["type"].as_str() {
                Some("text") => p["text"].as_str().map(String::from),
                Some("image") | Some("image_url") => Some("[image]".into()),
                Some("document") => Some("[document]".into()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn shorten(s: &str, max: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut t: String = s.chars().take(max).collect();
    t.push_str(" [...]");
    t
}

/// A veeria tool call's arguments worth keeping: the plan whole, the rest
/// without file contents.
fn pinned_args(name: &str, args: &Value) -> String {
    if name.ends_with("veeria_plan") || name.ends_with("veeria_clarify") {
        return args.to_string();
    }
    let mut a = args.clone();
    if let Some(o) = a.as_object_mut() {
        for big in [
            "content",
            "newContent",
            "new_content",
            "text",
            "edits",
            "patch",
        ] {
            if o.remove(big).is_some() {
                o.insert(big.into(), json!("[dropped]"));
            }
        }
    }
    a.to_string()
}

/// One digest of `older`, oldest first.
pub fn digest(style: Style, older: &[Value]) -> String {
    let mut out = vec![BOUNDARY.to_string()];
    // tool call id -> (name, arguments)
    let mut calls: HashMap<String, (String, Value)> = HashMap::new();
    let mut read: Vec<String> = vec![];
    let note_call = |calls: &mut HashMap<String, (String, Value)>,
                     read: &mut Vec<String>,
                     id: &str,
                     name: &str,
                     args: Value| {
        if !name.contains("veeria_") {
            let what = args["path"]
                .as_str()
                .or_else(|| args["pattern"].as_str())
                .unwrap_or("")
                .to_string();
            let line = format!("{name} {what}").trim().to_string();
            if !read.contains(&line) {
                read.push(line);
            }
        }
        calls.insert(id.into(), (name.into(), args));
    };
    let answer =
        |out: &mut Vec<String>, calls: &HashMap<String, (String, Value)>, id: &str, text: &str| {
            if let Some((name, args)) = calls.get(id) {
                if name.contains("veeria_") {
                    out.push(format!(
                        "veeria tool {name} {} answered:\n{}",
                        pinned_args(name, args),
                        text.trim()
                    ));
                }
            }
        };
    for m in older {
        let role = m["role"].as_str().unwrap_or("");
        match (style, role) {
            (_, "user") if is_digest(m) => {
                // An earlier digest: its pinned lines carry over as they are.
                let t = text_of(&m["content"]);
                out.push(t[BOUNDARY.len()..].trim().to_string());
            }
            (Style::OpenAi, "user") => out.push(format!(
                "The person said:\n{}",
                text_of(&m["content"]).trim()
            )),
            (Style::Anthropic, "user") => {
                let content = &m["content"];
                let results: Vec<&Value> = content
                    .as_array()
                    .map(|a| a.iter().filter(|b| b["type"] == "tool_result").collect())
                    .unwrap_or_default();
                for r in &results {
                    let text = match &r["content"] {
                        Value::String(s) => s.clone(),
                        c => text_of(c),
                    };
                    answer(
                        &mut out,
                        &calls,
                        r["tool_use_id"].as_str().unwrap_or(""),
                        &text,
                    );
                }
                let said = text_of(content);
                if results.is_empty() || !said.trim().is_empty() {
                    out.push(format!("The person said:\n{}", said.trim()));
                }
            }
            (Style::OpenAi, "assistant") => {
                if let Some(t) = m["content"].as_str().filter(|t| !t.trim().is_empty()) {
                    out.push(format!("You wrote (shortened): {}", shorten(t, 400)));
                }
                for c in m["tool_calls"].as_array().cloned().unwrap_or_default() {
                    let args: Value = c["function"]["arguments"]
                        .as_str()
                        .and_then(|a| serde_json::from_str(a).ok())
                        .unwrap_or(json!({}));
                    note_call(
                        &mut calls,
                        &mut read,
                        c["id"].as_str().unwrap_or(""),
                        c["function"]["name"].as_str().unwrap_or(""),
                        args,
                    );
                }
            }
            (Style::Anthropic, "assistant") => {
                for b in m["content"].as_array().cloned().unwrap_or_default() {
                    match b["type"].as_str() {
                        Some("text") => {
                            let t = b["text"].as_str().unwrap_or("");
                            if !t.trim().is_empty() {
                                out.push(format!("You wrote (shortened): {}", shorten(t, 400)));
                            }
                        }
                        Some("tool_use") => note_call(
                            &mut calls,
                            &mut read,
                            b["id"].as_str().unwrap_or(""),
                            b["name"].as_str().unwrap_or(""),
                            b["input"].clone(),
                        ),
                        _ => {}
                    }
                }
            }
            (Style::OpenAi, "tool") => {
                let text = text_of(&m["content"]);
                answer(
                    &mut out,
                    &calls,
                    m["tool_call_id"].as_str().unwrap_or(""),
                    &text,
                );
            }
            _ => {}
        }
    }
    if !read.is_empty() {
        out.push(format!(
            "Tools you used before (their output was dropped): {}",
            read.join(", ")
        ));
    }
    out.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn big(n: usize) -> String {
        "let x = 1; // filler line of code\n".repeat(n)
    }

    /// One OpenAI-style step: a read with a large result, then a plan or a propose.
    fn openai_chat(turns: usize) -> Vec<Value> {
        let mut h = vec![];
        for t in 0..turns {
            h.push(json!({"role": "user", "content": format!("request {t}: change the cart")}));
            h.push(json!({"role": "assistant", "content": format!("Looking at the cart for request {t}."), "tool_calls": [
                {"id": format!("r{t}"), "type": "function", "function": {"name": "read", "arguments": "{\"path\":\"app/cart.py\"}"}}]}));
            h.push(json!({"role": "tool", "tool_call_id": format!("r{t}"), "content": big(300)}));
            h.push(json!({"role": "assistant", "content": null, "tool_calls": [
                {"id": format!("p{t}"), "type": "function", "function": {"name": "veeria_propose", "arguments": format!("{{\"stepId\":\"stp_{t}\",\"file\":\"app/cart.py\",\"content\":\"{}\"}}", "y".repeat(3000))}}]}));
            h.push(json!({"role": "tool", "tool_call_id": format!("p{t}"), "content": format!("Step {t}: the person rejected cart_total: keep error messages short (reason {t}).")}));
            h.push(json!({"role": "assistant", "content": format!("Done with request {t}.")}));
        }
        h
    }

    #[test]
    fn small_histories_stay_as_they_are() {
        let h = openai_chat(2);
        assert!(compact(Style::OpenAi, &h, &Budget::for_window(DEFAULT_WINDOW)).is_none());
    }

    #[test]
    fn keeps_pins_word_for_word_and_marks_the_boundary() {
        let h = openai_chat(30);
        let b = Budget::for_window(32_000);
        let before = history_tokens(&h);
        let c = compact(Style::OpenAi, &h, &b).expect("compacts");
        let after = history_tokens(&c);
        assert!(after < before / 2, "{before} -> {after}");
        let d = c[0]["content"].as_str().unwrap();
        assert!(d.starts_with(BOUNDARY));
        assert_eq!(c[0]["role"], "user");
        // The tail starts at an assistant message and every tool result keeps its call.
        assert_eq!(c[1]["role"], "assistant");
        let ids: Vec<&str> = c
            .iter()
            .filter(|m| m["role"] == "assistant")
            .flat_map(|m| m["tool_calls"].as_array().into_iter().flatten())
            .filter_map(|t| t["id"].as_str())
            .collect();
        for m in c.iter().filter(|m| m["role"] == "tool") {
            assert!(ids.contains(&m["tool_call_id"].as_str().unwrap()));
        }
        // Everything the person and veeria said in the compacted part is there verbatim.
        let kept_turns = c.iter().filter(|m| m["role"] == "user").skip(1).count();
        for t in 0..(30 - kept_turns - 1) {
            assert!(
                d.contains(&format!("request {t}: change the cart")),
                "turn {t}"
            );
            assert!(
                d.contains(&format!(
                    "the person rejected cart_total: keep error messages short (reason {t})."
                )),
                "turn {t}"
            );
            assert!(d.contains(&format!("\"stepId\":\"stp_{t}\"")));
        }
        // File contents and proposal bodies are gone; the files read are named.
        assert!(!d.contains("filler line of code"));
        assert!(!d.contains(&"y".repeat(100)));
        assert!(d.contains("read app/cart.py"));
    }

    #[test]
    fn compacting_twice_keeps_the_first_digest() {
        let h = openai_chat(30);
        let b = Budget::for_window(32_000);
        let mut c = compact(Style::OpenAi, &h, &b).unwrap();
        c.extend(openai_chat(30).into_iter().map(|mut m| {
            if let Some(s) = m["content"].as_str() {
                m["content"] = json!(s.replace("request", "second request"));
            }
            m
        }));
        let c2 = compact(Style::OpenAi, &c, &b).unwrap();
        let d = c2[0]["content"].as_str().unwrap();
        assert_eq!(d.matches(BOUNDARY).count(), 1);
        assert!(d.contains("request 0: change the cart"));
        assert!(d.contains("second request 0: change the cart"));
    }

    #[test]
    fn anthropic_results_and_alternation() {
        let mut h = vec![];
        for t in 0..30 {
            h.push(json!({"role": "user", "content": format!("ask {t}")}));
            h.push(json!({"role": "assistant", "content": [
                {"type": "thinking", "thinking": "hmm", "signature": "s"},
                {"type": "text", "text": "Reading."},
                {"type": "tool_use", "id": format!("r{t}"), "name": "read", "input": {"path": "a.ts"}},
                {"type": "tool_use", "id": format!("v{t}"), "name": "veeria_plan", "input": {"summary": format!("plan {t}")}}]}));
            h.push(json!({"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": format!("r{t}"), "content": big(300)},
                {"type": "tool_result", "tool_use_id": format!("v{t}"), "content": format!("approved plan {t}")}]}));
            h.push(json!({"role": "assistant", "content": [{"type": "text", "text": "ok"}]}));
        }
        let c = compact(Style::Anthropic, &h, &Budget::for_window(32_000)).unwrap();
        assert_eq!(c[0]["role"], "user");
        for w in c.windows(2) {
            assert_ne!(w[0]["role"], w[1]["role"], "roles alternate");
        }
        let d = c[0]["content"].as_str().unwrap();
        assert!(d.contains("ask 0") && d.contains("approved plan 0"));
        assert!(d.contains("{\"summary\":\"plan 0\"}"));
        assert!(!d.contains("filler line"));
    }

    #[test]
    fn context_errors_are_recognised() {
        for m in [
            "This model's maximum context length is 131072 tokens (400)",
            "prompt is too long: 210000 tokens > 200000 maximum",
            "Request too large for model",
            "context_length_exceeded",
        ] {
            assert!(is_context_error(m), "{m}");
        }
        assert!(!is_context_error("rate limit reached (429)"));
    }
}
