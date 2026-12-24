//! Risk tiers. The agent decides routine vs risky by following the written
//! guidelines (assets/risk-guidelines.md). veeria adds raise-only checks: a
//! missing annotation, a matching risky pattern, a risky path from settings, or a
//! removed function that others still call all lift a hunk to risky. Nothing here
//! can lower a tier.

use regex::Regex;
use serde::Deserialize;
use std::sync::OnceLock;
use veeria_protocol::{ProjectSettings, Tier, TrustLevel};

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

/// The full guideline text given to the agent: the built-in rules plus the project's own
/// (see [`crate::rules::read`]: one `###` section per rules file).
pub fn guidelines_for(project_rules: Option<&str>) -> String {
    match project_rules.map(str::trim).filter(|s| !s.is_empty()) {
        Some(extra) => {
            format!("{GUIDELINES}\n## Project rules\n\nThe project's own instructions for coding agents. Follow them, except where they conflict with veeria's tools and review: changes still go through veeria_propose, one file per step.\n\n{extra}\n")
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

/// The final tier of one hunk. The strictest applicable rule wins (audit #4), and
/// the reason always names the rule that won:
///
/// 1. Hard rules make a hunk risky whatever the agent said and whatever a tool
///    proved: "review everything", an always-risky path, removing a function other
///    code still calls, or a risky-looking pattern.
/// 2. The agent's own tier comes next: "risky" stays risky; no tier is risky.
/// 3. Only a hunk that nothing above made risky, that a parser proved is
///    formatting-only, and that the agent did not mark risky may skip review, and
///    only while "apply mechanical changes without asking" is on.
pub fn decide(ann: Option<&Annotation>, facts: &HunkFacts, settings: &ProjectSettings) -> Tiered {
    let agent_tier = ann
        .and_then(|a| a.tier.as_deref())
        .map(|t| t.trim().to_ascii_lowercase());
    let agent_risky = agent_tier.as_deref() == Some("risky");
    let hard = if settings.review_everything {
        Some("project setting \"review everything\"".to_string())
    } else if let Some(p) = settings
        .risky_paths
        .iter()
        .find(|p| path_matches(facts.file, p))
    {
        Some(format!("always-risky path {p}"))
    } else if let (TrustLevel::Careful, Some(p)) = trust(facts.file, settings) {
        Some(format!("{p} is set to Careful"))
    } else if let Some(f) = facts.removes_called.first() {
        Some(format!(
            "removes {f}, which other code still calls (rule 8)"
        ))
    } else {
        pattern_hit(facts.old_text, facts.new_text)
            .map(|(n, what)| format!("looks like {what} (rule {n})"))
    };
    if let Some(rule) = hard {
        // Strictest rule wins. The agent's tier only matters for logging whether
        // veeria had to raise it.
        let raised = !agent_risky;
        let mut reason = format!("{rule} wins");
        if agent_risky {
            if let Some(a) = ann {
                let why = a.tier_reason.trim();
                if !why.is_empty() {
                    reason = format!("{reason}; the agent also marked it risky: {why}");
                }
            }
        } else if facts.mechanical.is_some() {
            reason = format!("{reason} over a formatting-only proof");
        } else {
            reason = format!("{reason}; raised by veeria from routine");
        }
        return Tiered {
            tier: Tier::Risky,
            reason,
            raised_by_core: raised,
        };
    }
    if agent_risky {
        let a = ann.expect("agent_risky implies an annotation");
        return Tiered {
            tier: Tier::Risky,
            reason: non_empty(&a.tier_reason, "agent marked risky"),
            raised_by_core: false,
        };
    }
    if let Some(why) = facts.mechanical {
        if settings.auto_apply_mechanical {
            return Tiered {
                tier: Tier::Mechanical,
                reason: format!("tool-proven: {why}"),
                raised_by_core: false,
            };
        }
    }
    let (tier, reason) = match (ann, agent_tier.as_deref()) {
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
    Tiered {
        tier,
        reason,
        raised_by_core: false,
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

/// The trust level of a file and the setting it comes from: the longest folder that holds
/// it. Unlike [`path_matches`] this can lower how much is reviewed, so it matches whole
/// path parts from the project root only.
pub fn trust<'a>(file: &str, settings: &'a ProjectSettings) -> (TrustLevel, Option<&'a str>) {
    let clean = |p: &str| {
        let p = p.trim().replace('\\', "/");
        let p = p.trim_start_matches("./").trim_matches('/');
        if p == "." {
            String::new()
        } else {
            p.to_string()
        }
    };
    let file = clean(file);
    settings
        .folder_trust
        .iter()
        .filter(|t| !t.path.trim().is_empty())
        .map(|t| (clean(&t.path), t))
        .filter(|(p, _)| {
            p.is_empty()
                || file
                    .strip_prefix(p.as_str())
                    .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        })
        // The same folder listed twice: the stricter level.
        .max_by_key(|(p, t)| (p.len(), std::cmp::Reverse(t.level as u8)))
        .map_or((TrustLevel::Balanced, None), |(_, t)| {
            (t.level, Some(t.path.trim()))
        })
}

/// Files that decide what runs on the person's computer or in CI, or what agents may do:
/// dotfiles and dot folders, package manifests, build scripts and rules files. Autopilot
/// never covers them.
fn steers_the_machine(file: &str) -> bool {
    let file = file.replace('\\', "/").to_ascii_lowercase();
    let file = file.trim_start_matches("./");
    if file.split('/').any(|p| p.starts_with('.')) {
        return true;
    }
    let name = file.rsplit('/').next().unwrap_or(file);
    matches!(
        name,
        "package.json"
            | "pyproject.toml"
            | "setup.py"
            | "setup.cfg"
            | "conftest.py"
            | "cargo.toml"
            | "build.rs"
            | "go.mod"
            | "gemfile"
            | "rakefile"
            | "pom.xml"
            | "makefile"
            | "justfile"
            | "dockerfile"
            | "agents.md"
            | "claude.md"
            | "gemini.md"
    ) || name.contains(".config.")
        || name.contains(".gradle")
        || [".sh", ".bash", ".zsh", ".ps1", ".bat", ".cmd"]
            .iter()
            .any(|e| name.ends_with(e))
}

/// Whether a routine change to this file applies without waiting for the person.
pub fn on_autopilot(file: &str, settings: &ProjectSettings) -> bool {
    !settings.review_everything
        && trust(file, settings).0 == TrustLevel::Autopilot
        && !steers_the_machine(file)
}

/// Simple path patterns: a prefix ("src/auth/"), a name anywhere ("auth/"), or a
/// glob where `*` and `**` match any characters, `/` included, and `?` one
/// character ("*.sql", "src/**/secrets.ts"). A pattern may also match from any
/// folder down, so the match errs wide: these patterns only ever raise a tier.
/// An empty pattern matches nothing.
pub fn path_matches(file: &str, pat: &str) -> bool {
    let pat = pat.trim().replace('\\', "/");
    let pat = pat.trim_start_matches("./").trim_start_matches('/');
    if pat.is_empty() {
        return false;
    }
    let file = file.replace('\\', "/");
    let file = file.trim_start_matches("./");
    if !pat.contains(['*', '?']) {
        return file.starts_with(pat) || file.contains(&format!("/{pat}"));
    }
    let mut pat = pat.replace("**/", "*");
    if pat.ends_with('/') {
        // A folder: everything under it.
        pat.push('*');
    }
    // The whole path, or the path from any folder down.
    std::iter::once(file)
        .chain(file.match_indices('/').map(|(i, _)| &file[i + 1..]))
        .any(|f| glob(pat.as_bytes(), f.as_bytes()))
}

/// `*` matches any run of bytes, `?` any one byte, everything else itself.
fn glob(p: &[u8], s: &[u8]) -> bool {
    let (mut pi, mut si) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while si < s.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi] == s[si]) {
            pi += 1;
            si += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star = Some((pi, si));
            pi += 1;
        } else if let Some((sp, ss)) = star {
            pi = sp + 1;
            si = ss + 1;
            star = Some((sp, ss + 1));
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|&c| c == b'*')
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
    fn the_closest_folder_sets_the_trust() {
        let at = |path: &str, level| veeria_protocol::FolderTrust {
            path: path.into(),
            level,
        };
        let mut s = ProjectSettings {
            folder_trust: vec![
                at("src/", TrustLevel::Autopilot),
                at("src/auth", TrustLevel::Careful),
                at("./docs/", TrustLevel::Autopilot),
                at("", TrustLevel::Autopilot),
            ],
            ..Default::default()
        };
        assert!(on_autopilot("src/ui/list.ts", &s));
        assert!(on_autopilot("docs/a.md", &s));
        assert_eq!(trust("src/auth/login.ts", &s).0, TrustLevel::Careful);
        // Whole names only, from the root, and a blank row is nothing.
        assert!(on_autopilot("src/authors.ts", &s));
        assert_eq!(trust("src2/a.ts", &s).0, TrustLevel::Balanced);
        assert_eq!(trust("lib/src/a.ts", &s).0, TrustLevel::Balanced);

        let f = |file| HunkFacts { file, ..facts("x") };
        let t = decide(Some(&ann("routine")), &f("src/auth/a.ts"), &s);
        assert_eq!(t.tier, Tier::Risky);
        assert!(
            t.reason.contains("src/auth is set to Careful"),
            "{}",
            t.reason
        );

        s.folder_trust.push(at(".", TrustLevel::Autopilot));
        assert!(on_autopilot("lib/a.ts", &s));
        assert_eq!(trust("src/auth/login.ts", &s).0, TrustLevel::Careful);
        for file in [
            "package.json",
            "web/package.json",
            ".github/workflows/ci.yml",
            ".veeria/settings.json",
            "vite.config.ts",
            "scripts/release.sh",
            "AGENTS.md",
        ] {
            assert!(!on_autopilot(file, &s), "{file}");
        }
        s.review_everything = true;
        assert!(!on_autopilot("lib/a.ts", &s));
    }

    /// An empty entry in the list (a blank row in settings) used to match every
    /// file, and globs with `**` or a folder before `*` matched none.
    #[test]
    fn risky_path_patterns() {
        for p in ["", " ", "\t", "./", "/"] {
            assert!(!path_matches("src/app.ts", p), "{p:?} matched");
        }
        let s = ProjectSettings {
            risky_paths: vec!["".into(), "  ".into()],
            ..Default::default()
        };
        assert_eq!(
            decide(Some(&ann("routine")), &facts("return a + b"), &s).tier,
            Tier::Routine
        );
        let yes = [
            ("src/auth/login.ts", "src/auth/"),
            ("src/auth/login.ts", "./src/auth/"),
            ("src/auth/login.ts", "/src/auth"),
            ("packages/web/src/auth/login.ts", "src/auth/"),
            ("db/migrate/001.sql", "*.sql"),
            ("a.sql", "*.sql"),
            ("a.sql", "**/*.sql"),
            ("db/a.sql", "**/*.sql"),
            ("src/auth/deep/x.ts", "src/auth/**"),
            ("src/auth/deep/x.ts", "src/auth/*"),
            ("src/billing/v2/secrets.ts", "src/**/secrets.ts"),
            ("src/billing/plan.ts", "src/b?lling/"),
            ("src/billing/plan.ts", "*"),
        ];
        for (f, p) in yes {
            assert!(path_matches(f, p), "{p:?} should match {f}");
        }
        let no = [
            ("src/app.ts", "src/auth/"),
            ("src/app.ts", "*.sql"),
            ("src/app.sql.ts", "*.sql"),
            ("lib/auth/x.ts", "src/auth/**"),
            ("src/billing/plan.ts", "src/**/secrets.ts"),
        ];
        for (f, p) in no {
            assert!(!path_matches(f, p), "{p:?} should not match {f}");
        }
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
        assert_eq!(decide(Some(&ann("routine")), &f, &s).tier, Tier::Mechanical);
        assert_eq!(decide(None, &f, &s).tier, Tier::Mechanical);
        // An explicit risky annotation beats the formatting proof.
        assert_eq!(decide(Some(&ann("risky")), &f, &s).tier, Tier::Risky);
        // The agent cannot claim mechanical.
        assert_eq!(
            decide(Some(&ann("mechanical")), &facts("x"), &s).tier,
            Tier::Routine
        );
    }

    /// Audit #4: every combination of agent tier, path rule, global preference and
    /// formatting proof resolves to the strictest rule, and the reason names it.
    #[test]
    fn strictest_rule_wins() {
        let tiers = [
            None,
            Some("routine"),
            Some("mechanical"),
            Some("risky"),
            Some(""),
        ];
        for agent in tiers {
            for risky_path in [false, true] {
                for review_everything in [false, true] {
                    for auto in [false, true] {
                        for mechanical in [None, Some("whitespace and formatting only")] {
                            let s = ProjectSettings {
                                risky_paths: if risky_path {
                                    vec!["src/auth/".into()]
                                } else {
                                    vec![]
                                },
                                review_everything,
                                auto_apply_mechanical: auto,
                                ..Default::default()
                            };
                            let f = HunkFacts {
                                file: "src/auth/login.ts",
                                old_text: "return 1",
                                new_text: "return  1",
                                mechanical,
                                removes_called: &[],
                            };
                            let a = agent.map(ann);
                            let t = decide(a.as_ref(), &f, &s);
                            let label = format!("{agent:?} path={risky_path} all={review_everything} auto={auto} mech={mechanical:?}");
                            let expect =
                                if review_everything || risky_path || agent == Some("risky") {
                                    Tier::Risky
                                } else if mechanical.is_some() && auto {
                                    Tier::Mechanical
                                } else if matches!(agent, Some("routine") | Some("mechanical")) {
                                    Tier::Routine
                                } else {
                                    Tier::Risky
                                };
                            assert_eq!(t.tier, expect, "{label}: {}", t.reason);
                            if review_everything {
                                assert!(
                                    t.reason.contains("review everything"),
                                    "{label}: {}",
                                    t.reason
                                );
                            } else if risky_path {
                                assert!(
                                    t.reason.contains("always-risky path src/auth/"),
                                    "{label}: {}",
                                    t.reason
                                );
                            }
                        }
                    }
                }
            }
        }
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
