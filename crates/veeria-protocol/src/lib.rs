//! Wire types shared by the veeria core (Rust) and the desktop UI (TypeScript).
//!
//! This crate is the source of truth for the wire format. Running
//! `cargo test -p veeria-protocol` regenerates
//! `packages/contracts/src/generated/veeria.ts` with ts-rs.
//!
//! Conventions: JSON is camelCase, unions are tagged with a `type` field,
//! enums are lowercase strings. Line numbers are 1-based and inclusive; an
//! insertion is a range whose `end` is `start - 1` (insert before `start`).

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

pub type Id = String;

macro_rules! wire {
    ($($item:item)*) => {
        $(
            #[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
            #[serde(rename_all = "camelCase")]
            #[ts(export, export_to = "veeria.ts")]
            $item
        )*
    };
}

macro_rules! wire_enum {
    ($($item:item)*) => {
        $(
            #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
            #[serde(rename_all = "kebab-case")]
            #[ts(export, export_to = "veeria.ts")]
            $item
        )*
    };
}

wire_enum! {
    /// Review tier. Mechanical is decided by tools only; routine and risky by the agent
    /// following the veeria risk guidelines (raise-only safety net in the core).
    pub enum Tier { Mechanical, Routine, Risky }
    pub enum HunkDecision { Pending, Accepted, Rejected, Edited }
    pub enum StepStatus { Planned, Proposed, Reviewing, Applied, Skipped }
    pub enum PlanStatus { Draft, Approved, InProgress, Done, Abandoned }
    pub enum ThreadMode { Review, Coach }
    /// How well you know a piece of code: you answered a question about it or said you know
    /// it, wrote it, read it (a reviewed hunk, a walkthrough stop, a brief), let it land
    /// without opening it, or never saw it in veeria.
    pub enum OwnLevel { Understood, Wrote, Reviewed, Skimmed, Unseen }
    /// Why a function is worth catching up on: it landed without you opening it, the agent
    /// changed code you knew, it changed outside veeria since you last read it, or you
    /// missed a question about it. Central is not a change: much of the project runs
    /// through it and you have not met it yet.
    pub enum CatchUpReason { Unread, Changed, Outside, Missed, Central }
    /// What you did with a function: read its brief, said you know it, put it off until it
    /// changes again, or answered its question right or wrong.
    pub enum LearnMark { Read, Known, Later, Right, Missed }
    pub enum ThreadStatus { Idle, Working, AwaitingYou, Done }
    pub enum LumiMood { Awake, Look, Happy, Sleep }
    pub enum NodeStatus { Added, Review, Planned, Removed, Modified, Unchanged }
    pub enum EdgeStatus { New, Removed, Existing, Maybe }
    pub enum NodeKind { Function, Method, Component, Route, Class }
    pub enum GraphScope { Step, Plan, Symbol }
    pub enum Privacy { Private, Retained, MayTrain }
    pub enum ToolState { Run, Done, Error }
    pub enum ExplanationDepth { Brief, Detailed }
    /// How much of the agent's work in a folder waits for you.
    /// Careful: every change, one by one. Balanced: the usual review.
    /// Autopilot: routine changes apply on their own and are listed for later.
    pub enum TrustLevel { Careful, Balanced, Autopilot }
    pub enum ThemeMode { Light, Dark, System }
    pub enum LogSource { Engine, Opencode }
    pub enum LogLevel { Info, Warn, Error }
    /// Where a project's effective settings came from, strongest first.
    pub enum SettingsSource { File, Database, Default }
    /// Whether the person has agreed to let veeria run a project's check command.
    /// `unknown` means they haven't been asked about this exact command yet.
    pub enum CheckTrustState { Unknown, Trusted, Declined }
    /// A command the agent asked to run. `pending` waits for the person;
    /// `blocked` is never run (see `blockedReason`).
    pub enum CommandStatus { Pending, Blocked, Rejected, Running, Done, Failed, Cancelled, TimedOut }
    pub enum CommandStream { Stdout, Stderr }
    /// An agent CLI (Codex, Claude Code, Gemini CLI, Antigravity) on this computer.
    pub enum AgentCliState { Ready, NotInstalled, SignedOut, Error }
    pub enum Severity { Info, Warning, Error }
    /// What a document symbol is (LSP SymbolKind, by name).
    pub enum LspSymbolKind {
        File, Module, Namespace, Package, Class, Method, Property, Field, Constructor, Enum,
        Interface, Function, Variable, Constant, String, Number, Boolean, Array, Object, Key,
        Null, EnumMember, Struct, Event, Operator, TypeParameter
    }
    /// What a completion item is (LSP CompletionItemKind, by name).
    pub enum LspCompletionKind {
        Text, Method, Function, Constructor, Field, Variable, Class, Interface, Module,
        Property, Unit, Value, Enum, Keyword, Snippet, Color, File, Reference, Folder,
        EnumMember, Constant, Struct, Event, Operator, TypeParameter
    }
}

wire! {
    pub struct Project {
        pub id: Id,
        pub name: String,
        pub root_path: String,
        pub languages: Vec<String>,
        pub branch: String,
        /// For a worktree: the name of the project it was made from.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub worktree_of: Option<String>,
    }

    pub struct Thread {
        pub id: Id,
        pub project_id: Id,
        pub title: String,
        pub mode: ThreadMode,
        pub status: ThreadStatus,
    }

    /// 1-based, inclusive line range in the file as it was before the step.
    pub struct LineRange { pub start: u32, pub end: u32 }

    pub struct Hunk {
        pub id: Id,
        pub step_id: Id,
        /// Function, method or component this hunk belongs to, used to group cards.
        pub symbol: String,
        pub range: LineRange,
        pub old_text: String,
        pub new_text: String,
        pub title: String,
        pub reason: String,
        /// The line that matters most, 1-based within newText.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub focus_line: Option<u32>,
        pub tags: Vec<String>,
        pub concepts: Vec<String>,
        pub tier: Tier,
        /// One-line justification for the tier, from the risk guidelines.
        pub tier_reason: String,
        pub decision: HunkDecision,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub auto: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub user_text: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub reject_reason: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub viewed_at: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub stale: Option<bool>,
        /// Other hunks of this step whose new definitions this one uses. Rejecting
        /// one of those while keeping this one would leave an undefined name.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub depends_on: Option<Vec<HunkDependency>>,
    }

    pub struct HunkDependency {
        pub hunk_id: Id,
        /// The names this hunk uses from that one.
        pub names: Vec<String>,
    }

    pub struct Step {
        pub id: Id,
        pub plan_id: Id,
        pub order: u32,
        pub file: String,
        pub intent: String,
        pub why: String,
        pub planned_symbols: Vec<String>,
        pub tier: Tier,
        pub status: StepStatus,
        pub mode: ThreadMode,
    }

    pub struct Plan {
        pub id: Id,
        pub thread_id: Id,
        pub goal: String,
        pub entry_symbol: String,
        pub steps: Vec<Step>,
        pub status: PlanStatus,
    }

    pub struct GraphNode {
        pub id: Id,
        pub name: String,
        pub file: String,
        pub kind: NodeKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub layer: Option<String>,
        pub status: NodeStatus,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub decided: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub total: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub signature_before: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub signature_after: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub reason: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub step_id: Option<Id>,
    }

    pub struct GraphEdge {
        pub id: Id,
        pub from: Id,
        pub to: Id,
        pub status: EdgeStatus,
    }

    pub struct GraphDelta {
        pub scope: GraphScope,
        pub root_id: Id,
        pub nodes: Vec<GraphNode>,
        pub edges: Vec<GraphEdge>,
    }

    pub struct CheckResult {
        pub step_id: Id,
        pub name: String,
        pub passed: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub detail: Option<String>,
    }

    /// One command the agent asked to run, and what became of it.
    pub struct CommandRun {
        pub id: Id,
        pub thread_id: Id,
        pub project_id: Id,
        /// Exactly what runs, through `sh -c` (`cmd /C` on Windows).
        pub command: String,
        /// Folder relative to the project root; "" is the root.
        pub cwd: String,
        /// The agent's one-line reason.
        pub reason: String,
        pub status: CommandStatus,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub blocked_reason: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub exit_code: Option<i32>,
        /// The end of the output (up to 16 KB), set when the command ends.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub output_tail: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub duration_ms: Option<u64>,
        pub at: u64,
    }

    pub struct ClarifyQuestion {
        pub id: Id,
        pub question: String,
        pub suggestions: Vec<String>,
    }

    pub struct ToolActivity { pub id: Id, pub label: String, pub state: ToolState }

    pub struct UsageInfo {
        pub provider: String,
        pub model: String,
        pub free: bool,
        pub privacy: Privacy,
        pub requests_today: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub limit_today: Option<u32>,
    }

    /// A provider that has a saved key (the key itself never leaves the core).
    pub struct ProviderKey {
        pub provider: String,
        /// "keychain", or "file" on a system without one.
        pub stored_in: String,
    }

    /// An agent CLI that brings the person's own plan (VEE-064). Its models show in
    /// the picker under provider `id` once it is ready.
    pub struct AgentCli {
        /// Provider id in model ids: "codex", "claude-code", "gemini-cli", "antigravity".
        pub id: String,
        pub name: String,
        /// The plan it uses, e.g. "ChatGPT plan".
        pub plan: String,
        pub state: AgentCliState,
        /// The account when ready, else what went wrong.
        pub detail: Option<String>,
        /// A terminal command that fixes it (install or sign in).
        pub fix: Option<String>,
    }

    pub struct ModelInfo {
        pub provider: String,
        pub model: String,
        pub name: String,
        pub free: bool,
        pub privacy: Privacy,
        /// "strong" models plan and propose; "fast" models explain and grade.
        pub role: String,
    }

    /// A comprehension question asked after a plan (or a risky step).
    pub struct ComprehensionQuestion {
        pub id: Id,
        pub question: String,
        /// Short note for the grader: what a good answer mentions. Never shown before answering.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub expected: Option<String>,
        /// Optional multiple-choice options. Empty means free text.
        pub choices: Vec<String>,
        /// Code the question is about, so the UI can highlight it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub file: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub range: Option<LineRange>,
    }

    pub struct QuestionSet {
        pub id: Id,
        pub thread_id: Id,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub plan_id: Option<Id>,
        /// Set when the questions are about a walkthrough (the end-of-tour quiz).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub walkthrough_id: Option<Id>,
        /// True when the project setting "Answers required" is on: the next task waits.
        pub required: bool,
        pub questions: Vec<ComprehensionQuestion>,
    }

    pub struct AnswerFeedback {
        pub question_id: Id,
        /// None when the grader could not decide.
        pub correct: Option<bool>,
        pub feedback: String,
    }

    /// Coach mode: one hint for the line or block the person writes next.
    pub struct CoachHint {
        pub id: Id,
        pub step_id: Id,
        /// 1-based line in the target file where this block goes.
        pub line: u32,
        /// What to write, in words (always shown).
        pub text: String,
        pub reason: String,
        /// The code itself, shown only on the last rung of the help ladder.
        pub ghost: String,
        pub symbol: String,
        /// The original lines this hint replaces (empty for a pure insertion).
        #[serde(default)]
        pub old: String,
    }

    /// Coach mode: what the whole step needs, shown as a task card. Written from the
    /// plan and the goal, never from the agent's own code.
    #[derive(Default)]
    pub struct CoachTask {
        pub intent: String,
        pub why: String,
        /// Functions the plan expects in this file. Other steps may call them, so
        /// a missing one is flagged, but how they are written is up to the person.
        pub required: Vec<String>,
        /// Behaviour the step must have, in plain words ("an unknown email gets 401").
        /// Filled in by a `coach.cases` event once veeria has written them.
        pub cases: Vec<String>,
    }

    pub struct CoachRequirement {
        pub name: String,
        pub done: bool,
    }

    /// Coach mode: quick checks while the person types (no model call).
    pub struct CoachLive {
        pub step_id: Id,
        /// Syntax errors in the current text.
        pub notes: Vec<CoachNote>,
        pub required: Vec<CoachRequirement>,
    }

    /// How the person's version did on one behaviour case.
    pub struct CoachCaseResult {
        pub case: String,
        /// None when the grader did not say.
        pub passed: Option<bool>,
        pub note: String,
    }

    pub struct CoachNote {
        pub line: u32,
        pub text: String,
        pub severity: Severity,
    }

    pub struct CoachFeedback {
        pub step_id: Id,
        pub passed: bool,
        pub notes: Vec<CoachNote>,
        /// False when veeria could not check behaviour (no model answer, or an
        /// unreadable one). Ungraded work is never counted as passed unless the
        /// person explicitly applies it without a check.
        pub behavior_checked: bool,
        /// True when the file changed on disk while veeria was checking: nothing
        /// was written and the person's version is kept.
        pub stale: bool,
        /// One entry per behaviour case of the task.
        #[serde(default)]
        pub cases: Vec<CoachCaseResult>,
        /// The person's version was written although it did not pass, and veeria
        /// was asked to finish the rest as a fix step.
        #[serde(default)]
        pub handed_rest: bool,
    }

    pub struct FolderTrust {
        /// A folder or file from the project root ("src/ui/"); "." is the whole project.
        pub path: String,
        pub level: TrustLevel,
    }

    pub struct ProjectSettings {
        /// "Answers required": comprehension questions must be answered before the next task.
        pub answers_required: bool,
        /// Apply tool-proven mechanical changes without asking.
        pub auto_apply_mechanical: bool,
        pub explanation_depth: ExplanationDepth,
        /// Glob-ish path prefixes that are always risky (e.g. "src/auth/").
        pub risky_paths: Vec<String>,
        /// Review everything hunk by hunk.
        pub review_everything: bool,
        /// Trust per folder; the longest matching path wins, Balanced when none does.
        #[serde(default)]
        pub folder_trust: Vec<FolderTrust>,
        /// Let the agent draft the next steps while one is in review.
        #[serde(default = "default_true")]
        pub work_ahead: bool,
        /// Optional fast check run after each step (e.g. "npm test -- --run").
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub check_command: Option<String>,
        /// Model used for planning/proposing, "provider/model".
        pub model: String,
        /// Model for explanations and grading, "provider/model", or "auto"
        /// (FAST_AUTO): the service that writes code, whichever it is.
        pub fast_model: String,
        /// Tried after OpenCode's free models when they are limited; only used when
        /// that provider has a key (e.g. a free OpenRouter key).
        #[serde(default = "default_fallbacks")]
        pub fallback_models: Vec<String>,
    }

    /// One stop of a walkthrough: a function, method, component or route.
    pub struct WalkStop {
        /// Graph node id, `file::Qualified.name`.
        pub id: Id,
        pub file: String,
        pub name: String,
        pub kind: NodeKind,
        pub lines: LineRange,
        pub signature: String,
        /// Depth in the call chain (the entry is 0).
        pub depth: u32,
        /// Ids of later stops this one calls.
        pub calls: Vec<Id>,
        /// veeria's short note; empty until the explain model answers.
        pub note: String,
    }

    pub struct Walkthrough {
        pub id: Id,
        pub project_id: Id,
        pub title: String,
        /// What the person asked to walk through (name, node id or file).
        pub entry: String,
        pub stops: Vec<WalkStop>,
        /// True once every stop has its note (or the explain model gave up).
        pub notes_ready: bool,
        pub created_at: u64,
    }

    pub struct SymbolOwnership {
        /// Qualified name, e.g. `Cart.total`.
        pub symbol: String,
        pub level: OwnLevel,
    }

    /// Ownership of one file, scored from veeria.db: decided hunks, applied Coach steps
    /// and cleared questions.
    pub struct FileOwnership {
        pub file: String,
        pub wrote: u32,
        pub reviewed: u32,
        pub skimmed: u32,
        pub answered: u32,
        /// The strongest level seen per function, by name.
        pub symbols: Vec<SymbolOwnership>,
        /// 0 to 100.
        pub score: u32,
        pub level: OwnLevel,
        /// Last activity, ms since the epoch.
        pub at: u64,
    }

    pub struct ProjectOwnership {
        pub project_id: Id,
        /// 0 to 100: the average over every code file in the project (unseen files count 0).
        pub score: u32,
        pub code_files: u32,
        /// Only files you touched in veeria; the rest are unseen.
        pub files: Vec<FileOwnership>,
        /// Functions worth catching up on, the most important first.
        #[serde(default)]
        pub catch_up: Vec<CatchUpItem>,
    }

    /// One function you have not really read in its current form.
    pub struct CatchUpItem {
        /// Graph node id, `file::Qualified.name`.
        pub id: Id,
        pub file: String,
        pub symbol: String,
        pub lines: LineRange,
        pub signature: String,
        pub reason: CatchUpReason,
        /// The change's review tier, when veeria's agent made it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub tier: Option<Tier>,
        /// Functions that call this one.
        pub callers: u32,
        /// The agent's own reason for the change; empty when it was not veeria's change.
        pub why: String,
        /// The plan that last changed it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub plan_id: Option<Id>,
        /// When it last changed under you, ms since the epoch.
        pub at: u64,
    }

    /// One multiple-choice question about a function. The answer comes with it, so
    /// checking it needs no second model call.
    pub struct QuickCheck {
        pub question: String,
        pub choices: Vec<String>,
        /// Index into `choices`.
        pub answer: u32,
        /// Why that is the answer.
        pub because: String,
    }

    /// The short version of a function, written from its code, its callers and the change
    /// that touched it. Kept until the function changes.
    pub struct LearnBrief {
        pub file: String,
        pub symbol: String,
        /// What it does for the code that calls it.
        pub what: String,
        /// What the last change did; empty when there is no change to describe.
        pub change: String,
        /// What to watch for when you touch it.
        pub watch: String,
        /// Who calls it, as graph node ids.
        pub callers: Vec<Id>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub check: Option<QuickCheck>,
    }

    /// A function as it is now, next to the last version the person knew.
    pub struct KnownCode {
        pub known: String,
        pub now: String,
        /// Line of the file `now` starts on.
        pub start: u32,
        /// When they last knew it, ms since the epoch.
        pub at: u64,
        /// The newest commit that changed it since, "subject, by author"; empty when there
        /// is none, like for a change that is not committed yet.
        pub commit: String,
    }

    /// Why a function is the way it is: the changes behind it, newest first.
    pub struct CodeStory {
        pub file: String,
        pub symbol: String,
        pub lines: LineRange,
        pub changes: Vec<StoryChange>,
        /// Older changes were left out.
        pub more: bool,
    }

    /// One change to a function: a step veeria did, a commit, or a step and the commit
    /// it went into.
    pub struct StoryChange {
        /// ms since the epoch.
        pub at: u64,
        /// What was done: the step's intent, or the commit's subject.
        pub title: String,
        /// Why, in the words recorded at the time; empty when nobody wrote it down.
        pub why: String,
        /// The commit's author; empty for a change that is not committed.
        pub who: String,
        /// Short hash; empty for a change that is not committed.
        pub commit: String,
        /// The goal of the task it was part of, for changes made in veeria.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub task: Option<String>,
        /// The conversation it came from, while that still exists.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub thread_id: Option<Id>,
    }

    /// One file in the code map.
    pub struct ModuleNode {
        /// Project-relative path.
        pub id: String,
        pub name: String,
        /// Folder, "" for the project root.
        pub folder: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub language: Option<String>,
        /// Functions, methods, components and routes in the file.
        pub symbols: u32,
        /// Your ownership score, 0 to 100.
        pub score: u32,
    }

    /// `from` calls into `to`.
    pub struct ModuleEdge {
        pub from: String,
        pub to: String,
        /// Distinct call sites resolved from `from` into `to`.
        pub calls: u32,
        /// True when at least one call resolves unambiguously.
        pub certain: bool,
    }

    pub struct ModuleGraph {
        pub modules: Vec<ModuleNode>,
        pub edges: Vec<ModuleEdge>,
        /// True when the project has more files than the map shows.
        pub truncated: bool,
    }

    /// A position in a file: 1-based line and column (UTF-16 units, as Monaco counts).
    pub struct TextPos { pub line: u32, pub col: u32 }

    /// A problem reported by the language server.
    pub struct LspDiagnostic {
        pub start: TextPos,
        pub end: TextPos,
        pub severity: Severity,
        pub message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub code: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub source: Option<String>,
    }

    pub struct LspLocation {
        /// Project-relative, or absolute for files outside the project (stdlib, site-packages).
        pub path: String,
        pub start: TextPos,
        pub end: TextPos,
    }

    /// Replace `start..end` (end exclusive) with `newText`. Positions are 1-based.
    pub struct LspTextEdit {
        pub start: TextPos,
        pub end: TextPos,
        pub new_text: String,
    }

    pub struct LspFileEdit {
        /// Project-relative.
        pub path: String,
        pub edits: Vec<LspTextEdit>,
    }

    pub struct LspCompletion {
        pub label: String,
        pub kind: LspCompletionKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub detail: Option<String>,
        /// Markdown.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub documentation: Option<String>,
        pub insert_text: String,
        /// `insertText` is a snippet (`$1`, `${2:name}`), as Monaco's insertAsSnippet.
        pub snippet: bool,
        /// The text the item replaces; absent means the word at the cursor.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub range: Option<LspTextEdit>,
        /// Other edits applied with the item, e.g. an auto-import at the top of the file.
        pub additional_edits: Vec<LspTextEdit>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub sort_text: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub filter_text: Option<String>,
        /// Opaque: pass back to `lsp_completion_resolve` for docs and auto-import edits
        /// the server fills in lazily. Absent when there is nothing to resolve.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub resolve: Option<String>,
    }

    pub struct LspCompletionList {
        pub items: Vec<LspCompletion>,
        /// More items exist: ask again as the person types.
        pub incomplete: bool,
    }

    pub struct LspParameter {
        pub label: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub documentation: Option<String>,
    }

    pub struct LspSignature {
        pub label: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub documentation: Option<String>,
        pub parameters: Vec<LspParameter>,
    }

    pub struct LspSignatureHelp {
        pub signatures: Vec<LspSignature>,
        pub active_signature: u32,
        pub active_parameter: u32,
    }

    /// One entry of a file's outline; `children` nest by range.
    pub struct LspSymbol {
        pub name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub detail: Option<String>,
        pub kind: LspSymbolKind,
        pub start: TextPos,
        pub end: TextPos,
        /// The name itself, to place the cursor on.
        pub selection_start: TextPos,
        pub selection_end: TextPos,
        pub children: Vec<LspSymbol>,
    }

    /// A quick fix or refactor. `edits` is absent until resolved when the server
    /// fills it in lazily; then `resolve` is set.
    pub struct LspCodeAction {
        pub title: String,
        /// e.g. "quickfix", "refactor.extract", "source.organizeImports".
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub kind: Option<String>,
        pub preferred: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub edits: Option<Vec<LspFileEdit>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub resolve: Option<String>,
        /// Shown greyed out with this reason.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub disabled_reason: Option<String>,
    }

    pub struct LspRange { pub start: TextPos, pub end: TextPos }

    /// What the person is looking at when they send a message, so "fix this" works.
    pub struct EditorContext {
        /// Project-relative or absolute path of the focused editor.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub active_file: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub selection: Option<EditorSelection>,
        /// Other open tabs, most recent first.
        #[serde(default)]
        pub open_files: Vec<String>,
        /// Problems the UI shows for the active file. When absent, the core uses the
        /// language server's latest ones.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub problems: Option<Vec<LspDiagnostic>>,
    }

    pub struct EditorSelection {
        pub start: TextPos,
        pub end: TextPos,
        /// The selected text as the editor has it (may be unsaved).
        pub text: String,
    }

    /// A rename's edits, not yet applied. `skipped` counts edits outside the project
    /// (stdlib, node_modules), which veeria never changes.
    pub struct LspRenameResult {
        pub files: Vec<LspFileEdit>,
        pub skipped: u32,
    }

    /// One line for the Output panel: the core's own notes or the OpenCode sidecar's log.
    pub struct LogLine {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub project_id: Option<Id>,
        pub source: LogSource,
        pub level: LogLevel,
        pub text: String,
        pub at: u64,
    }

    /// App-wide preferences, stored in veeria.db. Missing keys take their defaults,
    /// so older and newer builds can share one database.
    #[serde(default)]
    pub struct AppSettings {
        pub theme_mode: ThemeMode,
        pub editor_font_size: f32,
        pub word_wrap: bool,
        pub minimap: bool,
        pub terminal_font_size: f32,
        /// Shell for new terminals; the login shell ($SHELL) when unset.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub terminal_shell: Option<String>,
        /// New threads start in Coach mode.
        pub coach_by_default: bool,
        /// Starting values for projects that have no settings of their own.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub project_defaults: Option<ProjectSettings>,
    }

    /// Settings as the UI shows them. Precedence for a project, strongest first:
    /// `.veeria/settings.json` in the repo, then veeria.db, then the app's
    /// projectDefaults, then built-in defaults.
    pub struct SettingsSnapshot {
        pub app: AppSettings,
        /// Effective settings for the requested project.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub project: Option<ProjectSettings>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub project_source: Option<SettingsSource>,
        /// Keys set by `.veeria/settings.json`; edits to them in veeria are shadowed
        /// until the file changes.
        pub file_keys: Vec<String>,
        /// The project's check command, where it came from and whether it may run.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub check_trust: Option<CheckTrust>,
    }

    /// A project's check command and the person's consent to run it (VEE-080).
    /// A command from the repository's `.veeria/settings.json` never runs until the
    /// person trusts this exact command for this project; a changed command asks again.
    pub struct CheckTrust {
        /// Exactly what runs after each applied step, through `sh -c`.
        pub command: String,
        /// Absolute folder it runs in (the project root).
        pub cwd: String,
        /// Where the command came from.
        pub origin: SettingsSource,
        pub state: CheckTrustState,
    }

    pub struct FsEntry {
        pub name: String,
        pub path: String,
        pub dir: bool,
    }

    /// A thread with timestamps, for the thread list.
    pub struct ThreadSummary {
        #[serde(flatten)]
        #[ts(flatten)]
        pub thread: Thread,
        pub created_at: u64,
        pub updated_at: u64,
        /// Chat messages so far (0 for a thread that was opened and never used).
        pub message_count: u32,
    }

    /// A step that was applied and can be rewound to (History).
    pub struct CheckpointInfo {
        pub step_id: Id,
        pub plan_id: Id,
        pub order: u32,
        pub file: String,
        pub intent: String,
        pub at: u64,
        pub status: StepStatus,
        /// A rewind to this step can be reversed with `checkpoint_undo_rewind`.
        pub can_undo_rewind: bool,
    }

    pub struct RewindFile {
        pub path: String,
        /// Text on disk now; None when the file does not exist.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub current: Option<String>,
        /// Text after the rewind; None when the rewind deletes the file.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub restored: Option<String>,
        /// Undo previews only: the file was edited after the rewind.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub changed_since: Option<bool>,
    }

    /// What `checkpoint_rewind` would do, without doing it.
    pub struct RewindPreview {
        pub step_id: Id,
        pub files: Vec<RewindFile>,
        /// Steps that would be marked undone.
        pub steps: Vec<Id>,
    }

    /// Requests made to one model on one day (days since the Unix epoch, UTC).
    pub struct UsageDay {
        pub model: String,
        pub day: u64,
        pub requests: u32,
    }

    /// A recently opened project, for Home.
    pub struct ProjectSummary {
        pub id: Id,
        pub name: String,
        pub root_path: String,
        pub opened_at: u64,
        /// False when the folder no longer exists.
        pub exists: bool,
    }

    /// A second working copy of a project (a git worktree on its own branch), so a task can
    /// run beside the one on screen without touching its files. It opens like any project.
    pub struct Worktree {
        /// Its own project id: threads, settings and events of the copy use it.
        pub id: Id,
        pub name: String,
        pub branch: String,
        pub root_path: String,
        pub created_at: u64,
        /// Files that differ from what the main project already has from it.
        pub changed: u32,
        /// The most pressing status among its threads.
        pub status: ThreadStatus,
    }

    /// A project with its worktrees. Asked for a worktree, it answers for the project it
    /// came from.
    pub struct WorktreeList {
        pub main: ProjectSummary,
        pub worktrees: Vec<Worktree>,
    }

    /// What moving changes between a project and its worktree did.
    pub struct WorktreeSync {
        /// Files written.
        pub files: Vec<String>,
        /// Files both sides changed in the same place. Taking them into the main project
        /// writes nothing; taking them into a worktree leaves conflict markers there.
        pub conflicts: Vec<String>,
    }

    /// Everything needed to rebuild a thread's panel: replay `items` in order.
    pub struct ThreadFeed {
        pub thread: ThreadSummary,
        pub items: Vec<FeedItem>,
        /// The thread's latest plan as it stands now (decisions included).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub plan: Option<Plan>,
    }

    pub struct SearchHit {
        /// Project-relative path.
        pub path: String,
        /// 1-based line and column.
        pub line: u32,
        pub col: u32,
        pub text: String,
    }

    pub struct SearchResult {
        pub hits: Vec<SearchHit>,
        /// True when the hit cap was reached.
        pub truncated: bool,
    }

    pub struct SymbolHit {
        /// Project-relative path.
        pub path: String,
        /// Short symbol name (e.g. "login").
        pub name: String,
        /// Qualified symbol name within the file (e.g. "UserService.login").
        pub qualified: String,
        pub kind: NodeKind,
        /// Enclosing class, if a method.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub class: Option<String>,
        /// 1-based start line.
        pub line: u32,
    }

    pub struct ProjectOpened {
        pub project: Project,
        pub settings: ProjectSettings,
        /// True when veeria ran `git init` because the folder was not a repository.
        pub git_initialised: bool,
        /// Set when the agent (OpenCode) could not start. The project is open anyway:
        /// the editor, search and source control work, and `agent_start` retries.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        pub agent_error: Option<String>,
    }

    pub struct StepProposal {
        pub step: Step,
        pub hunks: Vec<Hunk>,
        pub before: String,
        pub graph: GraphDelta,
    }
}

fn default_true() -> bool {
    true
}

fn default_fallbacks() -> Vec<String> {
    // OpenRouter free models with tool calling (checked 2026-12-09; recheck before beta).
    vec![
        "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free".into(),
        "openrouter/google/gemma-4-31b-it:free".into(),
    ]
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme_mode: ThemeMode::Light,
            editor_font_size: 13.0,
            word_wrap: false,
            minimap: false,
            terminal_font_size: 12.5,
            terminal_shell: None,
            coach_by_default: false,
            project_defaults: None,
        }
    }
}

/// `fast_model` value that follows the service the person writes code with.
pub const FAST_AUTO: &str = "auto";
/// The fixed default `fast_model` before VEE-066; stored copies of it mean "auto".
pub const LEGACY_FAST_DEFAULT: &str = "opencode/deepseek-v4.1-flash-free";

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            answers_required: false,
            auto_apply_mechanical: true,
            explanation_depth: ExplanationDepth::Brief,
            risky_paths: vec![],
            review_everything: false,
            folder_trust: vec![],
            work_ahead: true,
            check_command: None,
            model: "opencode/big-pickle".into(),
            fast_model: FAST_AUTO.into(),
            fallback_models: default_fallbacks(),
        }
    }
}

/// One entry of a stored thread: a chat message, or an event to replay.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "veeria.ts")]
// A wire type built once per feed load; boxing the event would only add noise to every match.
#[allow(clippy::large_enum_variant)]
pub enum FeedItem {
    Message { role: String, text: String, at: u64 },
    Event { at: u64, event: ServerEvent },
}

/// Events pushed from the core to the UI over the Tauri event `veeria://event`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all_fields = "camelCase")]
#[ts(export, export_to = "veeria.ts")]
pub enum ServerEvent {
    #[serde(rename = "thread.updated")]
    ThreadUpdated { thread: Thread },
    /// The thread and its chat are gone (VEE-052); drop it from lists and close it.
    #[serde(rename = "thread.deleted")]
    ThreadDeleted { thread_id: Id, project_id: Id },
    #[serde(rename = "agent.delta")]
    AgentDelta {
        thread_id: Id,
        message_id: Id,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        done: Option<bool>,
    },
    #[serde(rename = "agent.tool")]
    AgentTool {
        thread_id: Id,
        activity: ToolActivity,
    },
    #[serde(rename = "agent.status")]
    AgentStatus {
        thread_id: Id,
        status: ThreadStatus,
        mood: LumiMood,
        line: String,
    },
    #[serde(rename = "agent.error")]
    AgentError { thread_id: Id, message: String },
    #[serde(rename = "clarify.asked")]
    ClarifyAsked {
        thread_id: Id,
        questions: Vec<ClarifyQuestion>,
    },
    #[serde(rename = "plan.proposed")]
    PlanProposed { plan: Plan, graph: GraphDelta },
    #[serde(rename = "plan.updated")]
    PlanUpdated { plan: Plan },
    #[serde(rename = "step.proposed")]
    StepProposed {
        step: Step,
        hunks: Vec<Hunk>,
        before: String,
        graph: GraphDelta,
    },
    #[serde(rename = "hunk.updated")]
    HunkUpdated { hunk: Hunk },
    /// Answer to a side question on one hunk (hunk_ask).
    #[serde(rename = "hunk.answered")]
    HunkAnswered {
        hunk_id: Id,
        question: String,
        answer: String,
    },
    #[serde(rename = "step.applied")]
    StepApplied { step_id: Id, after: String },
    #[serde(rename = "check.result")]
    CheckResult { result: CheckResult },
    #[serde(rename = "coach.hints")]
    CoachHints {
        step_id: Id,
        file: String,
        before: String,
        hints: Vec<CoachHint>,
        /// Absent in events saved before VEE-094.
        #[serde(default)]
        task: CoachTask,
        /// The file as the person starts it: `before` with a `TODO(veeria)` comment
        /// where each part goes (hint lines point into this text). Empty in old events.
        #[serde(default)]
        scaffold: String,
    },
    /// The behaviour cases of a coach step, written after its hints arrived.
    #[serde(rename = "coach.cases")]
    CoachCases { step_id: Id, cases: Vec<String> },
    #[serde(rename = "coach.feedback")]
    CoachFeedback { feedback: CoachFeedback },
    #[serde(rename = "questions.asked")]
    QuestionsAsked { set: QuestionSet },
    #[serde(rename = "questions.graded")]
    QuestionsGraded {
        set_id: Id,
        feedback: Vec<AnswerFeedback>,
        cleared: bool,
    },
    #[serde(rename = "usage.updated")]
    UsageUpdated { usage: UsageInfo },
    #[serde(rename = "provider.limited")]
    ProviderLimited { provider: String, reset_at: u64 },
    /// Files or folders changed on disk (by veeria, the terminal or anything
    /// else). Project-relative paths; batched, .gitignore respected.
    #[serde(rename = "fs.changed")]
    FsChanged { project_id: Id, paths: Vec<String> },
    /// The agent asks to run a command (status `pending`), or veeria refused it (`blocked`).
    #[serde(rename = "command.requested")]
    CommandRequested { run: CommandRun },
    /// Output from a running command (not stored; the end is in `command.updated`).
    #[serde(rename = "command.output")]
    CommandOutput {
        thread_id: Id,
        run_id: Id,
        stream: CommandStream,
        chunk: String,
    },
    /// A command was approved, rejected, finished, failed, timed out or cancelled.
    #[serde(rename = "command.updated")]
    CommandUpdated { run: CommandRun },
    /// The language server's problems for one file (replaces the previous list).
    #[serde(rename = "lsp.diagnostics")]
    LspDiagnostics {
        project_id: Id,
        path: String,
        diagnostics: Vec<LspDiagnostic>,
    },
    /// A walkthrough was created or its notes arrived.
    #[serde(rename = "walkthrough.updated")]
    WalkthroughUpdated { walkthrough: Walkthrough },
    /// A line for the Output panel (not stored; `log_recent` returns the last ones).
    #[serde(rename = "log.line")]
    LogAdded { line: LogLine },
    /// App or project settings changed (from any window, or the repo file).
    #[serde(rename = "settings.changed")]
    SettingsChanged {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        project_id: Option<Id>,
        settings: SettingsSnapshot,
    },
    /// OpenCode, started in the background after the project opened, could not start.
    /// The project stays open; `agent_start` retries.
    #[serde(rename = "agent.unavailable")]
    AgentUnavailable { project_id: Id, message: String },
}

/// Calls from the UI to the core, invoked as `plugin:veeria|<name>`.
/// Each struct is the argument object of one command.
pub mod calls {
    use super::*;

    wire! {
        pub struct ProjectOpen { pub root_path: String }
        pub struct ProjectSettingsUpdate { pub project_id: Id, pub settings: ProjectSettings }
        /// Starts (or restarts) the agent for an open project.
        pub struct AgentStart { pub project_id: Id }
        /// Trust (or decline) running this exact check command in this project.
        pub struct CheckTrustSet { pub project_id: Id, pub command: String, pub trust: bool }
        pub struct ThreadCreate { pub project_id: Id, pub title: Option<String>, pub mode: ThreadMode }
        pub struct ThreadSend {
            pub thread_id: Id,
            pub text: String,
            pub mode: ThreadMode,
            pub context: Option<EditorContext>,
            /// Absolute paths of files attached from anywhere on disk.
            #[serde(default, skip_serializing_if = "Option::is_none")]
            #[ts(optional)]
            pub files: Option<Vec<String>>,
        }
        pub struct ThreadCancel { pub thread_id: Id }
        pub struct ThreadRename { pub thread_id: Id, pub title: String }
        pub struct ThreadDelete { pub thread_id: Id }
        pub struct ClarifyAnswer { pub thread_id: Id, pub answers: BTreeMap<Id, String> }
        pub struct PlanUpdate { pub plan_id: Id, pub steps: Vec<Step>, pub comment: Option<String> }
        pub struct PlanApprove { pub plan_id: Id }
        pub struct HunkDecide {
            pub hunk_id: Id,
            pub decision: HunkDecision,
            pub user_text: Option<String>,
            pub reason: Option<String>,
        }
        /// Rejects a hunk and every pending or accepted hunk that uses what it defines.
        pub struct HunkRejectWithDependents { pub hunk_id: Id, pub reason: Option<String> }
        pub struct HunkAsk { pub hunk_id: Id, pub question: String }
        pub struct HunkRaise { pub hunk_id: Id }
        pub struct HunkViewed { pub hunk_id: Id }
        pub struct StepApply { pub step_id: Id }
        pub struct CoachSubmit {
            pub step_id: Id,
            pub text: String,
            /// The person chose to apply their version although veeria could not
            /// check its behaviour.
            pub apply_ungraded: Option<bool>,
            /// Write the person's version even if it does not pass, and have veeria
            /// finish what is left as a fix step.
            pub finish_rest: Option<bool>,
        }
        /// Coach mode: quick checks of the current text while the person types.
        pub struct CoachCheck { pub step_id: Id, pub text: String }
        /// Coach mode: one rung of the hint ladder. Level 1 is a nudge, 2 the idea
        /// behind it, 3 pseudocode. (The code itself is the hint's `ghost`.)
        pub struct CoachHintAsk { pub step_id: Id, pub hint_id: Id, pub level: u8 }
        /// Coach mode: let the agent write this step after all (becomes a normal review).
        pub struct CoachHandoff { pub step_id: Id }
        /// Switch one step between review and coach mode.
        pub struct StepSetMode { pub step_id: Id, pub mode: ThreadMode }
        /// One confirm for a routine function: accepts its pending routine hunks.
        pub struct HunkConfirmSymbol { pub step_id: Id, pub symbol: String }
        pub struct ModelsList { pub project_id: Id }
        /// The agent CLIs and whether each is installed and signed in. `refresh`
        /// asks them again instead of answering from the last minute's check.
        pub struct AgentsStatus { pub refresh: Option<bool> }
        pub struct ModelsSetKey { pub project_id: Id, pub provider: String, pub key: String }
        /// Deletes a saved key from the keychain.
        pub struct ModelsRemoveKey { pub provider: String }
        pub struct QuestionsAnswer { pub set_id: Id, pub answers: BTreeMap<Id, String> }
        pub struct CheckpointRewind { pub step_id: Id }
        pub struct GraphGet { pub scope: GraphScope, pub id: Id }
        /// Every file operation names its project (VEE-074); paths are relative to it or absolute under it.
        pub struct FsRead { pub project_id: Id, pub path: String }
        pub struct FsList { pub project_id: Id, pub path: String }
        /// Save the person's own edit between steps (refused while that file has a step in review).
        pub struct FsWrite { pub project_id: Id, pub path: String, pub text: String }
        pub struct FsCreate { pub project_id: Id, pub path: String, pub dir: bool }
        pub struct FsRename { pub project_id: Id, pub from: String, pub to: String }
        pub struct FsDelete { pub project_id: Id, pub path: String }
        pub struct SearchText {
            pub project_id: Id,
            pub query: String,
            pub regex: Option<bool>,
            pub case_sensitive: Option<bool>,
            /// Only files matching this glob, e.g. "*.ts" or "src/**".
            pub glob: Option<String>,
        }
        pub struct SearchSymbols {
            pub project_id: Id,
            pub query: String,
            #[serde(default, skip_serializing_if = "Option::is_none")]
            #[ts(optional)]
            pub limit: Option<u32>,
        }
        pub struct ThreadsList { pub project_id: Id }
        pub struct ThreadLoad { pub thread_id: Id }
        pub struct ProjectsRecent {}
        pub struct ProjectsForget { pub project_id: Id }
        pub struct WorktreeCreate { pub project_id: Id, pub name: String }
        pub struct WorktreesList { pub project_id: Id }
        pub struct WorktreeApply { pub worktree_id: Id }
        pub struct WorktreeUpdate { pub worktree_id: Id }
        /// Refused while the worktree has changes the project doesn't, unless `discard`.
        pub struct WorktreeRemove { pub worktree_id: Id, pub discard: bool }
        pub struct UsageSummary { pub days: Option<u32> }
        pub struct SettingsGet { pub project_id: Option<Id> }
        /// Moves to the OS Trash unless `permanent` is true.
        pub struct FsDeleteArgs { pub project_id: Id, pub path: String, pub permanent: Option<bool> }
        pub struct FsCopy { pub project_id: Id, pub from: String, pub to: String }
        /// Copies files or folders from anywhere on disk (absolute `paths`) into a project folder
        /// (`dir`, relative; "" for the root). A taken name gets " 2", " 3"... Never replaces.
        /// Returns the created paths, relative to the project.
        pub struct FsImport { pub project_id: Id, pub paths: Vec<String>, pub dir: String }
        /// The last lines kept in memory (up to 1000), oldest first.
        pub struct LogRecent { pub project_id: Option<Id> }
        /// Builds a tour from a function/route name, a node id or a file path.
        /// Returns at once; notes follow in `walkthrough.updated`.
        pub struct WalkthroughCreate { pub project_id: Id, pub entry: String, pub title: Option<String> }
        pub struct WalkthroughList { pub project_id: Id }
        pub struct WalkthroughGet { pub walkthrough_id: Id }
        /// Asks 2 or 3 questions about a tour's stops; answers go through `questions_answer`.
        pub struct WalkthroughQuiz { pub walkthrough_id: Id, pub thread_id: Id }
        /// How well you know this project, from veeria.db.
        pub struct OwnershipGet { pub project_id: Id }
        /// The brief for one function: what it does, what changed, what to watch for.
        pub struct LearnBriefGet { pub project_id: Id, pub file: String, pub symbol: String }
        /// A function next to the last version of it you knew.
        pub struct LearnSinceGet { pub project_id: Id, pub file: String, pub symbol: String }
        /// Why the function at a line (1-based) is the way it is. Reads veeria's own
        /// record and git, no model.
        pub struct LearnStoryGet { pub project_id: Id, pub file: String, pub line: u32 }
        /// The few functions to read first in code that is new to you.
        pub struct LearnStart { pub project_id: Id }
        /// Counts functions you changed in your own commits as known. Answers with how many
        /// records are new; cheap when nothing was committed since.
        pub struct LearnHistoryScan { pub project_id: Id }
        /// Records what you did with a function in its current form.
        pub struct LearnMarkSet { pub project_id: Id, pub file: String, pub symbol: String, pub mark: LearnMark }
        /// File-level code map from the call graph. `folder` limits it to one subtree.
        pub struct ModuleGraphGet { pub project_id: Id, pub folder: Option<String> }
        pub struct CheckpointsList { pub thread_id: Id }
        /// Python files only for now. Send the whole text on open and on each change.
        /// Approve (runs it now) or reject a pending command. `note` goes to the agent.
        pub struct CommandAnswer { pub run_id: Id, pub approve: bool, pub note: Option<String> }
        /// Stops a running command (or rejects a pending one).
        pub struct CommandCancel { pub run_id: Id }
        /// Commands in a thread, oldest first.
        pub struct CommandsList { pub thread_id: Id }
        pub struct LspSync { pub project_id: Id, pub path: String, pub text: String }
        pub struct LspClose { pub project_id: Id, pub path: String }
        /// `line`/`col` are 1-based.
        pub struct LspHover { pub project_id: Id, pub path: String, pub line: u32, pub col: u32 }
        pub struct LspDefinition { pub project_id: Id, pub path: String, pub line: u32, pub col: u32 }
        pub struct LspCompletionArgs { pub project_id: Id, pub path: String, pub line: u32, pub col: u32 }
        pub struct LspCompletionResolve { pub project_id: Id, pub path: String, pub resolve: String }
        pub struct LspSignatureHelpArgs { pub project_id: Id, pub path: String, pub line: u32, pub col: u32 }
        pub struct LspReferences { pub project_id: Id, pub path: String, pub line: u32, pub col: u32 }
        /// Returns the edits; nothing is written.
        pub struct LspRename { pub project_id: Id, pub path: String, pub line: u32, pub col: u32, pub new_name: String }
        pub struct LspDocumentSymbols { pub project_id: Id, pub path: String }
        /// Whole document when `range` is absent. Returns edits; nothing is written.
        pub struct LspFormat {
            pub project_id: Id,
            pub path: String,
            pub range: Option<LspRange>,
            pub tab_size: Option<u32>,
            pub insert_spaces: Option<bool>,
        }
        /// Pass the diagnostics under the cursor to get their quick fixes.
        pub struct LspCodeActions {
            pub project_id: Id,
            pub path: String,
            pub start: TextPos,
            pub end: TextPos,
            pub diagnostics: Option<Vec<LspDiagnostic>>,
        }
        pub struct LspCodeActionResolve { pub project_id: Id, pub path: String, pub resolve: String }
        /// With `undo`, previews undoing the latest rewind to this step instead.
        pub struct CheckpointPreview { pub step_id: Id, pub undo: Option<bool> }
        /// Puts back the files and step states from before the latest rewind to this step.
        /// Files edited since the rewind must be listed in `keep` (left as they are)
        /// or `replace` (backed up, then replaced); otherwise nothing changes.
        pub struct CheckpointUndoRewind { pub step_id: Id, pub keep: Option<Vec<String>>, pub replace: Option<Vec<String>> }
        /// Either part may be sent alone. `project` needs `projectId`.
        pub struct SettingsUpdate {
            pub project_id: Option<Id>,
            pub app: Option<AppSettings>,
            pub project: Option<ProjectSettings>,
        }
        /// An image pasted into the message box, as base64 (a `data:` prefix allowed).
        /// Saved under veeria's data folder; returns the path to attach.
        pub struct AttachPaste { pub name: String, pub data: String }
    }
}

pub const EVENT_CHANNEL: &str = "veeria://event";
