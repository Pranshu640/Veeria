//! Risk tiers. The agent decides routine vs risky by following the written
//! guidelines (assets/risk-guidelines.md). veeria adds raise-only checks: a
//! missing annotation, a matching risky pattern, a risky path from settings, or a
//! removed function that others still call all lift a hunk to risky. Nothing here
//! can lower a tier.

use regex::Regex;
use serde::Deserialize;
use std::sync::OnceLock;
use veeria_protocol::{ProjectSettings, Tier};

pub const GUIDELINES: &str = include_str!("../assets/risk-guidelines.md");
pub const GUIDELINES_VERSION: u32 = 1;

/// What the agent says about one function's change (from veeria_propose).
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Annotation {
    pub symbol: String,
    pub title: String,
    pub reason: String,
    pub tier: Option<String>,
    pub tier_reason: String,
    pub concepts: Vec<String>,
    pub tags: Vec<String>,
}

/// The full guideline text given to the agent: the built-in rules plus the project's own.
pub fn guidelines_for(project_rules: Option<&str>) -> String {
    match project_rules.map(str::trim).filter(|s| !s.is_empty()) {
        Some(extra) => {
            format!("{GUIDELINES}\n## Project rules (.veeria/guidelines.md)\n\n{extra}\n")
        }
        None => GUIDELINES.to_string(),
    }
}

struct Rule {
    n: u8,
    what: &'static str,
    re: Regex,
}

fn rules() -> &'static [Rule] {
    static R: OnceLock<Vec<Rule>> = OnceLock::new();
    R.get_or_init(|| {
        let r = |n, what, pat: &str| Rule { n, what, re: Regex::new(&format!("(?i){pat}")).unwrap() };
        vec![
            r(1, "identity and access", r"\b(password|passwd|session|jwt|bearer|oauth|csrf|cors|permission|is_?admin|authori[sz]|authenticat|login|logout|bcrypt|argon2|set-cookie|cookies?)\b|\btoken\b"),
            r(2, "secrets", r"api[_-]?key|\bsecret|credential|private[_-]?key|process\.env|os\.environ|getenv\("),
            r(3, "persistent data", r"\b(select\s.+\sfrom|insert\s+into|update\s+\w+\s+set|delete\s+from|create\s+table|alter\s+table|drop\s+table)\b|\.(query|execute|executemany|raw)\(|\bprisma\.|mongoose|sequelize|knex\(|sqlalchemy|\.commit\(\)|\bmigration|\bredis\b|localStorage\.(set|remove)Item"),
            r(4, "money", r"\b(stripe|paypal|braintree|razorpay|invoice|refund|payment|checkout|currency|balance|discount|coupon|price|pricing|tax|vat)\b"),
            r(5, "outside world", r"child_process|\bexec(Sync)?\(|\bspawn\(|subprocess|os\.system|fs\.(write|unlink|rm|rename)|fs/promises|shutil\.|\bfetch\(|\baxios\b|requests\.(get|post|put|delete)|urllib|httpx|\beval\(|new Function\(|innerHTML|dangerouslySetInnerHTML|pickle\.loads|yaml\.load\("),
            r(6, "concurrency and time", r"setInterval\(|Promise\.(all|race|any)|threading|asyncio\.(gather|create_task|wait_for)|\bMutex\b|\bSemaphore\b|\bretry\b|\btimeout\b|new Worker\("),
            r(9, "error handling", r"catch\s*\(\s*\w*\s*\)\s*\{\s*\}|except\s*:\s*pass|except Exception\s*:\s*pass"),
        ]
    })
}

/// Raise-only check of one hunk's text. Returns the rule that matched.
pub fn pattern_hit(old_text: &str, new_text: &str) -> Option<(u8, &'static str)> {
    // Only look at lines that changed, so unrelated context does not trigger.
    let old: std::collections::HashSet<&str> = old_text.lines().map(str::trim).collect();
    let changed: Vec<&str> = new_text
        .lines()
        .map(str::trim)
        .filter(|l| !old.contains(l))
        .collect();
    let removed: Vec<&str> = {
        let new: std::collections::HashSet<&str> = new_text.lines().map(str::trim).collect();
        old_text
            .lines()
            .map(str::trim)
            .filter(|l| !new.contains(l))
            .collect()
    };
    let text = changed
        .iter()
        .chain(removed.iter())
        .copied()
        .collect::<Vec<_>>()
        .join("\n");
    rules()
        .iter()
        .find(|r| r.re.is_match(&text))
        .map(|r| (r.n, r.what))
}

/// The final tier of a hunk and its one-line reason.
#[derive(Debug, Clone, PartialEq)]
pub struct Tiered {
    pub tier: Tier,
    pub reason: String,
    /// True when veeria raised the agent's tier (logged to tune the guidelines).
    pub raised_by_core: bool,
}

pub struct HunkFacts<'a> {
    pub file: &'a str,
    pub old_text: &'a str,
    pub new_text: &'a str,
    pub mechanical: Option<&'a str>,
    /// Names of functions this hunk removes that other code still calls.
    pub removes_called: &'a [String],
}

pub fn decide(ann: Option<&Annotation>, facts: &HunkFacts, settings: &ProjectSettings) -> Tiered {
    if let Some(why) = facts.mechanical {
        if settings.auto_apply_mechanical && !settings.review_everything {
            return Tiered {
                tier: Tier::Mechanical,
                reason: format!("tool-proven: {why}"),
                raised_by_core: false,
            };
        }
    }
    let agent_tier = ann
        .and_then(|a| a.tier.as_deref())
        .map(|t| t.trim().to_ascii_lowercase());
    let (mut tier, mut reason) = match (ann, agent_tier.as_deref()) {
        (Some(a), Some("risky")) => (Tier::Risky, non_empty(&a.tier_reason, "agent marked risky")),
        (Some(a), Some("routine")) | (Some(a), Some("mechanical")) => (
            Tier::Routine,
            non_empty(&a.tier_reason, "agent marked routine"),
        ),
        (Some(_), _) => (
            Tier::Risky,
            "no tier given (rule 10: when in doubt, risky)".to_string(),
        ),
        (None, _) => (
            Tier::Risky,
            "the agent did not explain this change (rule 10: when in doubt, risky)".to_string(),
        ),
    };
    let mut raised = false;
    if tier == Tier::Routine {
        let raise = if settings.review_everything {
            Some("project setting: review everything".to_string())
        } else if let Some(p) = settings
            .risky_paths
            .iter()
            .find(|p| path_matches(facts.file, p))
        {
            Some(format!("project marks {p} as risky"))
        } else if let Some(f) = facts.removes_called.first() {
            Some(format!(
                "removes {f}, which other code still calls (rule 8)"
            ))
        } else {
            pattern_hit(facts.old_text, facts.new_text)
                .map(|(n, what)| format!("looks like {what} (rule {n})"))
        };
        if let Some(r) = raise {
            tier = Tier::Risky;
            reason = format!("{r}; raised by veeria from routine");
            raised = true;
        }
    }
    Tiered {
        tier,
        reason,
        raised_by_core: raised,
    }
}

fn non_empty(s: &str, fallback: &str) -> String {
    let t = s.trim();
    if t.is_empty() {
        fallback.to_string()
    } else {
        t.to_string()
    }
}

/// Simple path patterns: a prefix ("src/auth/"), a suffix ("*.sql") or a substring.
pub fn path_matches(file: &str, pat: &str) -> bool {
    let pat = pat.trim();
    if let Some(suffix) = pat.strip_prefix('*') {
        return file.ends_with(suffix);
    }
    if let Some(prefix) = pat.strip_suffix('*') {
        return file.starts_with(prefix);
    }
    file.starts_with(pat) || file.contains(&format!("/{pat}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts<'a>(new_text: &'a str) -> HunkFacts<'a> {
        HunkFacts {
            file: "src/app.ts",
            old_text: "",
            new_text,
            mechanical: None,
            removes_called: &[],
        }
    }

    fn ann(tier: &str) -> Annotation {
        Annotation {
            symbol: "f".into(),
            tier: Some(tier.into()),
            tier_reason: "pure formatting helper".into(),
            ..Default::default()
        }
    }

    #[test]
    fn agent_decides_and_core_only_raises() {
        let s = ProjectSettings::default();
        let t = decide(Some(&ann("routine")), &facts("return a + b"), &s);
        assert_eq!(t.tier, Tier::Routine);
        let t = decide(Some(&ann("risky")), &facts("return a + b"), &s);
        assert_eq!(t.tier, Tier::Risky);
        // Pattern safety net lifts a routine label.
        let t = decide(
            Some(&ann("routine")),
            &facts("const rows = await db.query('SELECT * FROM users')"),
            &s,
        );
        assert_eq!(t.tier, Tier::Risky);
        assert!(t.raised_by_core);
        assert!(t.reason.contains("rule 3"), "{}", t.reason);
        // Missing annotation: risky.
        assert_eq!(decide(None, &facts("x"), &s).tier, Tier::Risky);
    }

    #[test]
    fn settings_raise() {
        let mut s = ProjectSettings {
            risky_paths: vec!["src/billing/".into()],
            ..Default::default()
        };
        let f = HunkFacts {
            file: "src/billing/plan.ts",
            old_text: "",
            new_text: "x",
            mechanical: None,
            removes_called: &[],
        };
        assert_eq!(decide(Some(&ann("routine")), &f, &s).tier, Tier::Risky);
        s.risky_paths.clear();
        s.review_everything = true;
        assert_eq!(
            decide(Some(&ann("routine")), &facts("x"), &s).tier,
            Tier::Risky
        );
    }

    #[test]
    fn mechanical_is_tool_only() {
        let s = ProjectSettings::default();
        let f = HunkFacts {
            file: "a.ts",
            old_text: "f(){}",
            new_text: "f() {}",
            mechanical: Some("whitespace and formatting only"),
            removes_called: &[],
        };
        assert_eq!(decide(Some(&ann("risky")), &f, &s).tier, Tier::Mechanical);
        // The agent cannot claim mechanical.
        assert_eq!(
            decide(Some(&ann("mechanical")), &facts("x"), &s).tier,
            Tier::Routine
        );
    }

    #[test]
    fn unchanged_context_does_not_trigger() {
        assert_eq!(
            pattern_hit(
                "const password = read();\nx = 1",
                "const password = read();\nx = 2"
            ),
            None
        );
        assert!(pattern_hit("", "subprocess.run(cmd)").is_some());
    }
}
