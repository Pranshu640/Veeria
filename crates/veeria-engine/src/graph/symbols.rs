//! Symbol extraction: functions, methods, classes, React components and route
//! handlers, plus the calls made inside each one.

use super::lang::Lang;
use super::typed;
use regex::Regex;
use std::collections::HashMap;
use std::sync::OnceLock;
use tree_sitter::{Node, Parser};
use veeria_protocol::NodeKind;

#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    /// The called name as written, without the receiver ("save" for `db.save()`).
    pub name: String,
    /// The receiver if any ("db", "this", "self"). In Go and Rust an imported package or a
    /// module path ends in "::", with imports written out ("example.com/app/text::", "crate::config::").
    pub receiver: Option<String>,
    pub line: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Symbol {
    /// Qualified name within the file: "UserService.login", "GET /login", "main".
    pub qualified: String,
    /// The name used to call it ("login").
    pub short: String,
    pub kind: NodeKind,
    /// Enclosing class, if a method.
    pub class: Option<String>,
    pub start_line: u32,
    pub end_line: u32,
    /// First line of the definition, trimmed (used for "signature before/after").
    pub signature: String,
    /// Full text of the definition.
    pub text: String,
    pub calls: Vec<Call>,
}

/// Name given to code that runs at module level (imports, top-level calls).
pub const TOP_LEVEL: &str = "(top level)";

#[derive(Debug, Clone, Default)]
pub struct FileSymbols {
    pub symbols: Vec<Symbol>,
    /// Calls made at module level, attributed to TOP_LEVEL.
    pub top_level_calls: Vec<Call>,
    /// Number of syntax errors tree-sitter found (0 for basic-support languages).
    pub syntax_errors: Vec<u32>,
}

impl FileSymbols {
    /// The innermost symbol containing a 1-based line.
    pub fn enclosing(&self, line: u32) -> Option<&Symbol> {
        self.symbols
            .iter()
            .filter(|s| s.start_line <= line && line <= s.end_line)
            .min_by_key(|s| s.end_line - s.start_line)
    }
}

pub fn extract(lang: Lang, source: &str) -> FileSymbols {
    match lang.ts_language() {
        Some(language) => {
            let mut parser = Parser::new();
            if parser.set_language(&language).is_err() {
                return basic::extract(source);
            }
            let Some(tree) = parser.parse(source, None) else {
                return basic::extract(source);
            };
            let mut out = FileSymbols::default();
            let mut w = Walker {
                src: source.as_bytes(),
                lang,
                out: &mut out,
                imports: HashMap::new(),
            };
            w.walk(tree.root_node(), &Ctx::default());
            collect_errors(tree.root_node(), &mut out.syntax_errors);
            out.symbols.sort_by_key(|s| (s.start_line, s.end_line));
            out
        }
        None => basic::extract(source),
    }
}

fn collect_errors(node: Node, out: &mut Vec<u32>) {
    if node.is_error() || node.is_missing() {
        out.push(node.start_position().row as u32 + 1);
        return;
    }
    if !node.has_error() {
        return;
    }
    let mut c = node.walk();
    for child in node.children(&mut c) {
        collect_errors(child, out);
    }
}

#[derive(Default, Clone)]
pub(super) struct Ctx {
    pub(super) class: Option<String>,
    /// Index into out.symbols of the symbol calls are attributed to.
    pub(super) owner: Option<usize>,
    /// Rust: the trait an impl block implements.
    pub(super) implements: Option<String>,
    /// Go: what the enclosing method calls its receiver ("s" in `func (s *Server)`).
    pub(super) receiver: Option<String>,
    /// Rust: the inline modules around this node, outermost first.
    pub(super) module: Vec<String>,
}

pub(super) struct Walker<'a> {
    src: &'a [u8],
    lang: Lang,
    out: &'a mut FileSymbols,
    /// What an imported name stands for, by the inline module it is imported in.
    pub(super) imports: HashMap<(Vec<String>, String), String>,
}

const ROUTE_METHODS: &[&str] = &[
    "get", "post", "put", "patch", "delete", "all", "use", "route", "head", "options",
];

impl<'a> Walker<'a> {
    pub(super) fn text(&self, n: Node) -> String {
        n.utf8_text(self.src).unwrap_or("").to_string()
    }

    pub(super) fn push(
        &mut self,
        node: Node,
        qualified: String,
        short: String,
        kind: NodeKind,
        class: Option<String>,
    ) -> usize {
        let text = self.text(node);
        let signature = match self.lang {
            Lang::Java => typed::without_annotations(self, node),
            _ => text.clone(),
        };
        let signature = signature
            .lines()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("")
            .trim()
            .trim_end_matches('{')
            .trim()
            .to_string();
        self.out.symbols.push(Symbol {
            qualified,
            short,
            kind,
            class,
            start_line: node.start_position().row as u32 + 1,
            end_line: node.end_position().row as u32 + 1,
            signature,
            text,
            calls: vec![],
        });
        self.out.symbols.len() - 1
    }

    /// Whether the symbol at `i` is a function or method (not a type).
    pub(super) fn is_function(&self, i: usize) -> bool {
        self.out.symbols[i].kind != NodeKind::Class
    }

    pub(super) fn has_symbol(&self, qualified: &str) -> bool {
        self.out.symbols.iter().any(|s| s.qualified == qualified)
    }

    pub(super) fn record_call(&mut self, ctx: &Ctx, call: Call) {
        match ctx.owner {
            Some(i) => self.out.symbols[i].calls.push(call),
            None => self.out.top_level_calls.push(call),
        }
    }

    fn walk(&mut self, node: Node, ctx: &Ctx) {
        let kind = node.kind();
        let mut next = ctx.clone();
        match self.lang {
            Lang::Python => self.visit_python(node, kind, ctx, &mut next),
            Lang::Go => typed::visit_go(self, node, kind, ctx, &mut next),
            Lang::Rust => typed::visit_rust(self, node, kind, ctx, &mut next),
            Lang::Java => typed::visit_java(self, node, kind, ctx, &mut next),
            _ => self.visit_js(node, kind, ctx, &mut next),
        }
        let mut c = node.walk();
        for child in node.children(&mut c) {
            self.walk(child, &next);
        }
    }

    fn qualify(ctx: &Ctx, name: &str) -> String {
        match &ctx.class {
            Some(c) => format!("{c}.{name}"),
            None => name.to_string(),
        }
    }

    fn contains_jsx(node: Node) -> bool {
        if node.kind().starts_with("jsx_") {
            return true;
        }
        let mut c = node.walk();
        let found = node.children(&mut c).any(Self::contains_jsx);
        found
    }

    fn js_fn_kind(name: &str, body: Node) -> NodeKind {
        if name.chars().next().is_some_and(|c| c.is_ascii_uppercase()) && Self::contains_jsx(body) {
            NodeKind::Component
        } else {
            NodeKind::Function
        }
    }

    fn visit_js(&mut self, node: Node, kind: &str, ctx: &Ctx, next: &mut Ctx) {
        match kind {
            "function_declaration" | "generator_function_declaration" => {
                if let Some(n) = node.child_by_field_name("name") {
                    let name = self.text(n);
                    let k = Self::js_fn_kind(&name, node);
                    let i = self.push(node, Self::qualify(ctx, &name), name, k, ctx.class.clone());
                    next.owner = Some(i);
                }
            }
            "class_declaration" | "class" | "abstract_class_declaration" => {
                if let Some(n) = node.child_by_field_name("name") {
                    let name = self.text(n);
                    let i = self.push(
                        node,
                        Self::qualify(ctx, &name),
                        name.clone(),
                        NodeKind::Class,
                        ctx.class.clone(),
                    );
                    next.class = Some(name);
                    next.owner = Some(i);
                }
            }
            "method_definition" => {
                if let Some(n) = node.child_by_field_name("name") {
                    let name = self.text(n);
                    let i = self.push(
                        node,
                        Self::qualify(ctx, &name),
                        name,
                        NodeKind::Method,
                        ctx.class.clone(),
                    );
                    next.owner = Some(i);
                }
            }
            "variable_declarator" | "public_field_definition" | "field_definition" => {
                let name_node = node
                    .child_by_field_name("name")
                    .or_else(|| node.child_by_field_name("property"));
                let value = node.child_by_field_name("value");
                if let (Some(n), Some(v)) = (name_node, value) {
                    if matches!(
                        v.kind(),
                        "arrow_function" | "function_expression" | "function"
                    ) {
                        let name = self.text(n);
                        let k = if kind == "variable_declarator" {
                            Self::js_fn_kind(&name, v)
                        } else {
                            NodeKind::Method
                        };
                        // Use the whole declaration statement for the range when possible.
                        let span = node
                            .parent()
                            .filter(|p| p.kind().ends_with("declaration"))
                            .unwrap_or(node);
                        let span = span
                            .parent()
                            .filter(|p| p.kind() == "export_statement")
                            .unwrap_or(span);
                        let i =
                            self.push(span, Self::qualify(ctx, &name), name, k, ctx.class.clone());
                        next.owner = Some(i);
                    }
                }
            }
            "assignment_expression" => {
                if let Some((class, name, value)) = self.js_assigned(node, ctx) {
                    let k = match &class {
                        Some(_) => NodeKind::Method,
                        None => Self::js_fn_kind(&name, value),
                    };
                    let span = node
                        .parent()
                        .filter(|p| p.kind() == "expression_statement")
                        .unwrap_or(node);
                    let named = Ctx {
                        class: class.clone(),
                        ..ctx.clone()
                    };
                    let i = self.push(span, Self::qualify(&named, &name), name, k, class.clone());
                    next.owner = Some(i);
                    next.class = class;
                }
            }
            "call_expression" | "new_expression" => {
                let f = node
                    .child_by_field_name("function")
                    .or_else(|| node.child_by_field_name("constructor"));
                if let Some(f) = f {
                    let line = node.start_position().row as u32 + 1;
                    match f.kind() {
                        "identifier" => self.record_call(
                            ctx,
                            Call {
                                name: self.text(f),
                                receiver: None,
                                line,
                            },
                        ),
                        "member_expression" => {
                            let prop = f.child_by_field_name("property").map(|p| self.text(p));
                            let obj = f.child_by_field_name("object").map(|o| self.text(o));
                            if let Some(p) = prop {
                                // Route handlers: app.get("/path", handler)
                                if ROUTE_METHODS.contains(&p.as_str()) {
                                    if let Some(i) = self.js_route(node, &p, ctx) {
                                        next.owner = Some(i);
                                    }
                                }
                                self.record_call(
                                    ctx,
                                    Call {
                                        name: p,
                                        receiver: obj,
                                        line,
                                    },
                                );
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    /// The class, name and function of an assignment that defines a function:
    /// `exports.parse = function () {}`, `User.prototype.save = ...`, `app.listen = ...`
    /// or `module.exports = function parse() {}`.
    fn js_assigned<'t>(
        &self,
        node: Node<'t>,
        ctx: &Ctx,
    ) -> Option<(Option<String>, String, Node<'t>)> {
        let left = node.child_by_field_name("left")?;
        let value = node.child_by_field_name("right")?;
        if !matches!(
            value.kind(),
            "arrow_function" | "function_expression" | "generator_function"
        ) {
            return None;
        }
        let own_name = || value.child_by_field_name("name").map(|n| self.text(n));
        if left.kind() == "identifier" {
            let name = self.text(left);
            return match name.as_str() {
                "exports" => Some((None, own_name()?, value)),
                _ => Some((ctx.class.clone(), name, value)),
            };
        }
        if left.kind() != "member_expression" {
            return None;
        }
        let object = left.child_by_field_name("object")?;
        let name = self.text(left.child_by_field_name("property")?);
        let on = self.text(object);
        match on.as_str() {
            "module" if name == "exports" => Some((None, own_name()?, value)),
            "exports" | "module.exports" => Some((None, name, value)),
            "this" => ctx.class.clone().map(|c| (Some(c), name, value)),
            _ => {
                let class = on.strip_suffix(".prototype").unwrap_or(&on);
                let plain = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
                class
                    .chars()
                    .all(plain)
                    .then(|| (Some(class.to_string()), name, value))
            }
        }
    }

    fn js_route(&mut self, call: Node, method: &str, ctx: &Ctx) -> Option<usize> {
        let args = call.child_by_field_name("arguments")?;
        let mut c = args.walk();
        let list: Vec<Node> = args.named_children(&mut c).collect();
        let first = list.first()?;
        if !matches!(first.kind(), "string" | "template_string") {
            return None;
        }
        let path = self
            .text(*first)
            .trim_matches(|c| c == '"' || c == '\'' || c == '`')
            .to_string();
        let handler = list.iter().rev().find(|n| {
            matches!(
                n.kind(),
                "arrow_function" | "function_expression" | "function"
            )
        })?;
        let name = format!("{} {}", method.to_ascii_uppercase(), path);
        let _ = handler;
        Some(self.push(
            call,
            Self::qualify(ctx, &name),
            name,
            NodeKind::Route,
            ctx.class.clone(),
        ))
    }

    fn visit_python(&mut self, node: Node, kind: &str, ctx: &Ctx, next: &mut Ctx) {
        match kind {
            "function_definition" => {
                if let Some(n) = node.child_by_field_name("name") {
                    let name = self.text(n);
                    // Decorated route handlers: @app.get("/x") / @router.post / @app.route
                    let span = node
                        .parent()
                        .filter(|p| p.kind() == "decorated_definition")
                        .unwrap_or(node);
                    let route = if span.kind() == "decorated_definition" {
                        self.py_route(span)
                    } else {
                        None
                    };
                    let (qualified, k) = match route {
                        Some(r) => (r, NodeKind::Route),
                        None if ctx.class.is_some() => {
                            (Self::qualify(ctx, &name), NodeKind::Method)
                        }
                        None => (name.clone(), NodeKind::Function),
                    };
                    let i = self.push(span, qualified, name, k, ctx.class.clone());
                    next.owner = Some(i);
                }
            }
            "class_definition" => {
                if let Some(n) = node.child_by_field_name("name") {
                    let name = self.text(n);
                    let span = node
                        .parent()
                        .filter(|p| p.kind() == "decorated_definition")
                        .unwrap_or(node);
                    let i = self.push(
                        span,
                        Self::qualify(ctx, &name),
                        name.clone(),
                        NodeKind::Class,
                        ctx.class.clone(),
                    );
                    next.class = Some(name);
                    next.owner = Some(i);
                }
            }
            "call" => {
                if let Some(f) = node.child_by_field_name("function") {
                    let line = node.start_position().row as u32 + 1;
                    match f.kind() {
                        "identifier" => self.record_call(
                            ctx,
                            Call {
                                name: self.text(f),
                                receiver: None,
                                line,
                            },
                        ),
                        "attribute" => {
                            let attr = f.child_by_field_name("attribute").map(|a| self.text(a));
                            let obj = f.child_by_field_name("object").map(|o| self.text(o));
                            if let Some(a) = attr {
                                self.record_call(
                                    ctx,
                                    Call {
                                        name: a,
                                        receiver: obj,
                                        line,
                                    },
                                );
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    fn py_route(&self, decorated: Node) -> Option<String> {
        static RE: OnceLock<Regex> = OnceLock::new();
        let re = RE.get_or_init(|| {
            Regex::new(r#"^@\w+(?:\.\w+)*\.(get|post|put|patch|delete|route|api_route|websocket)\(\s*["']([^"']*)["']"#).unwrap()
        });
        let mut c = decorated.walk();
        for d in decorated
            .children(&mut c)
            .filter(|d| d.kind() == "decorator")
        {
            let t = self.text(d);
            if let Some(m) = re.captures(&t) {
                let method = match &m[1] {
                    "route" | "api_route" => "ROUTE".to_string(),
                    other => other.to_ascii_uppercase(),
                };
                return Some(format!("{} {}", method, &m[2]));
            }
        }
        None
    }
}

/// Basic support for languages without a first-class grammar: finds function-like
/// definitions by line patterns and calls by `name(`. Good enough for a rough Flow view.
mod basic {
    use super::*;

    fn def_re() -> &'static Regex {
        static RE: OnceLock<Regex> = OnceLock::new();
        RE.get_or_init(|| {
            Regex::new(
                r"^\s*(?:pub(?:\([^)]*\))?\s+|export\s+|public\s+|private\s+|protected\s+|static\s+|async\s+|override\s+|internal\s+|final\s+|inline\s+)*(?:fn|func|fun|def|function|sub)\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)",
            )
            .unwrap()
        })
    }

    fn c_like_re() -> &'static Regex {
        static RE: OnceLock<Regex> = OnceLock::new();
        RE.get_or_init(|| {
            Regex::new(r"^\s*(?:[A-Za-z_][\w<>,\[\]\*&:\s]*\s+)?\*?([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:const\s*)?(?:throws\s+[\w,\s]+)?\{?\s*$")
                .unwrap()
        })
    }

    fn call_re() -> &'static Regex {
        static RE: OnceLock<Regex> = OnceLock::new();
        RE.get_or_init(|| {
            Regex::new(r"(?:([A-Za-z_][A-Za-z0-9_]*)\s*(?:\.|->|::))?([A-Za-z_][A-Za-z0-9_]*)\s*\(")
                .unwrap()
        })
    }

    const KEYWORDS: &[&str] = &[
        "if", "for", "while", "switch", "match", "return", "catch", "sizeof", "fn", "func", "def",
        "function", "else", "new", "loop", "Some", "Ok", "Err", "println", "print", "format",
        "vec", "assert",
    ];

    pub fn extract(source: &str) -> FileSymbols {
        let lines: Vec<&str> = source.lines().collect();
        let mut out = FileSymbols::default();
        let mut starts: Vec<(usize, String, usize)> = vec![]; // (line idx, name, indent)
        for (i, l) in lines.iter().enumerate() {
            let name = def_re().captures(l).map(|c| c[1].to_string()).or_else(|| {
                let t = l.trim_start();
                if t.starts_with("//") || t.starts_with('#') || t.starts_with('*') {
                    return None;
                }
                c_like_re()
                    .captures(l)
                    .map(|c| c[1].to_string())
                    .filter(|n| !KEYWORDS.contains(&n.as_str()))
            });
            if let Some(n) = name {
                starts.push((i, n, l.len() - l.trim_start().len()));
            }
        }
        for (k, (start, name, indent)) in starts.iter().enumerate() {
            // End: line before the next definition at the same or lower indent, or EOF.
            let end = starts
                .iter()
                .skip(k + 1)
                .find(|(_, _, ind)| ind <= indent)
                .map(|(s, _, _)| s.saturating_sub(1))
                .unwrap_or(lines.len().saturating_sub(1));
            let end = (*start..=end)
                .rev()
                .find(|j| !lines[*j].trim().is_empty())
                .unwrap_or(*start);
            let text = lines[*start..=end].join("\n");
            let mut calls = vec![];
            for (j, l) in lines.iter().enumerate().take(end + 1).skip(start + 1) {
                for c in call_re().captures_iter(l) {
                    let n = c[2].to_string();
                    if KEYWORDS.contains(&n.as_str()) {
                        continue;
                    }
                    calls.push(Call {
                        name: n,
                        receiver: c.get(1).map(|m| m.as_str().to_string()),
                        line: j as u32 + 1,
                    });
                }
            }
            out.symbols.push(Symbol {
                qualified: name.clone(),
                short: name.clone(),
                kind: NodeKind::Function,
                class: None,
                start_line: *start as u32 + 1,
                end_line: end as u32 + 1,
                signature: lines[*start]
                    .trim()
                    .trim_end_matches('{')
                    .trim()
                    .to_string(),
                text,
                calls,
            });
        }
        // Drop calls already counted in nested definitions? Keep simple: nested defs keep their own.
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_functions_methods_components_routes() {
        let src = r#"
import express from "express";
const app = express();

function hashPassword(p) { return bcrypt.hash(p, 10); }

export const login = async (req, res) => {
  const user = await findUser(req.body.email);
  const ok = checkPassword(user, req.body.password);
  res.json({ ok });
};

class UserService {
  save(u) { return this.db.insert(u); }
  create(u) { this.validate(u); return this.save(u); }
}

function LoginForm() { return <form onSubmit={login}></form>; }

app.post("/login", (req, res) => login(req, res));
"#;
        let fs = extract(Lang::Tsx, src);
        let names: Vec<_> = fs
            .symbols
            .iter()
            .map(|s| (s.qualified.as_str(), s.kind))
            .collect();
        assert!(names.contains(&("hashPassword", NodeKind::Function)));
        assert!(names.contains(&("login", NodeKind::Function)));
        assert!(names.contains(&("UserService", NodeKind::Class)));
        assert!(names.contains(&("UserService.save", NodeKind::Method)));
        assert!(names.contains(&("LoginForm", NodeKind::Component)));
        assert!(names.contains(&("POST /login", NodeKind::Route)));
        let login = fs.symbols.iter().find(|s| s.qualified == "login").unwrap();
        let calls: Vec<_> = login.calls.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(calls, vec!["findUser", "checkPassword", "json"]);
        let route = fs
            .symbols
            .iter()
            .find(|s| s.kind == NodeKind::Route)
            .unwrap();
        assert!(route.calls.iter().any(|c| c.name == "login"));
        assert!(fs.syntax_errors.is_empty());
    }

    #[test]
    fn js_functions_assigned_to_exports_and_objects() {
        let src = r#"
exports.normalizeType = function(type) {
  return acceptParams(type);
};
module.exports.etag = (body) => hash(body);
module.exports = function createApplication() { return mixin(app); };
View.prototype.lookup = function lookup(name) { return this.resolve(name); };
View.prototype.resolve = function (name) { return tryStat(name); };
app.use = function use(fn) {
  var self = this;
  fns.forEach(function (fn) { self.lazyrouter(fn); });
  return this;
};
exports.version = 3;
a.b.c = function () {};
handlers[name] = function () {};
"#;
        let fs = extract(Lang::JavaScript, src);
        let names: Vec<_> = fs
            .symbols
            .iter()
            .map(|s| (s.qualified.as_str(), s.kind, s.start_line, s.end_line))
            .collect();
        assert_eq!(
            names,
            vec![
                ("normalizeType", NodeKind::Function, 2, 4),
                ("etag", NodeKind::Function, 5, 5),
                ("createApplication", NodeKind::Function, 6, 6),
                ("View.lookup", NodeKind::Method, 7, 7),
                ("View.resolve", NodeKind::Method, 8, 8),
                ("app.use", NodeKind::Method, 9, 13),
            ]
        );
        assert_eq!(fs.enclosing(3).unwrap().qualified, "normalizeType");
        let called: Vec<_> = fs.symbols[5].calls.iter().map(|c| &c.name[..]).collect();
        assert_eq!(called, vec!["forEach", "lazyrouter"]);
    }

    #[test]
    fn python_functions_methods_routes() {
        let src = r#"
from fastapi import FastAPI
app = FastAPI()

def hash_password(p):
    return bcrypt.hashpw(p)

class Users:
    def create(self, u):
        self.validate(u)
        return save(u)

@app.post("/login")
def login(body):
    user = find_user(body.email)
    return check(user, hash_password(body.password))

if __name__ == "__main__":
    main()
"#;
        let fs = extract(Lang::Python, src);
        let names: Vec<_> = fs
            .symbols
            .iter()
            .map(|s| (s.qualified.as_str(), s.kind))
            .collect();
        assert!(names.contains(&("hash_password", NodeKind::Function)));
        assert!(names.contains(&("Users.create", NodeKind::Method)));
        assert!(names.contains(&("POST /login", NodeKind::Route)));
        let login = fs
            .symbols
            .iter()
            .find(|s| s.kind == NodeKind::Route)
            .unwrap();
        assert_eq!(login.short, "login");
        let calls: Vec<_> = login.calls.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(calls, vec!["find_user", "check", "hash_password"]);
        assert!(fs.top_level_calls.iter().any(|c| c.name == "main"));
    }

    #[test]
    fn syntax_errors_are_reported() {
        let fs = extract(Lang::Python, "def broken(:\n    pass\n");
        assert!(!fs.syntax_errors.is_empty());
    }

    #[test]
    fn basic_support_for_other_languages() {
        let src = "fn main() {\n    let x = parse(1);\n    run(x);\n}\n\nfn parse(n: i32) -> i32 {\n    n\n}\n";
        let fs = extract(Lang::Other, src);
        let names: Vec<_> = fs.symbols.iter().map(|s| s.short.as_str()).collect();
        assert_eq!(names, vec!["main", "parse"]);
        let calls: Vec<_> = fs.symbols[0]
            .calls
            .iter()
            .map(|c| c.name.as_str())
            .collect();
        assert_eq!(calls, vec!["parse", "run"]);
    }

    fn named<'a>(fs: &'a FileSymbols, q: &str) -> &'a Symbol {
        let names: Vec<&str> = fs.symbols.iter().map(|s| s.qualified.as_str()).collect();
        fs.symbols
            .iter()
            .find(|s| s.qualified == q)
            .unwrap_or_else(|| panic!("{q} not in {names:?}"))
    }

    fn calls(s: &Symbol) -> Vec<(Option<&str>, &str)> {
        s.calls
            .iter()
            .map(|c| (c.receiver.as_deref(), c.name.as_str()))
            .collect()
    }

    #[test]
    fn go_functions_methods_types() {
        let src = r#"package api

type Server[T any] struct { store Store }

type (
	Store interface { Get(id string) error }
	Key string
)

func New(s Store) *Server[int] { return &Server[int]{store: s} }

func (s *Server[T]) Start(addr string) error {
	s.routes()
	if err := s.store.Get("x"); err != nil {
		return fmt.Errorf("start: %w", err)
	}
	go func() { listen(addr) }()
	return Map[int](nil)
}
"#;
        let fs = extract(Lang::Go, src);
        assert!(fs.syntax_errors.is_empty(), "{:?}", fs.syntax_errors);
        assert_eq!(named(&fs, "Server").kind, NodeKind::Class);
        assert_eq!(named(&fs, "Store").start_line, 6);
        assert_eq!(named(&fs, "New").kind, NodeKind::Function);
        let start = named(&fs, "Server.Start");
        assert_eq!(start.kind, NodeKind::Method);
        assert_eq!(start.class.as_deref(), Some("Server"));
        assert_eq!(
            start.signature,
            "func (s *Server[T]) Start(addr string) error"
        );
        assert_eq!(
            calls(start),
            vec![
                (Some("self"), "routes"),
                (Some("s.store"), "Get"),
                (Some("fmt"), "Errorf"),
                (None, "listen"),
                (None, "Map"),
            ]
        );
    }

    #[test]
    fn rust_functions_methods_traits() {
        let src = r#"
pub struct Config<T> { v: T }
trait Load { fn load(&self) -> u32 { self.read() } }
impl<T> Config<T> {
    pub fn new(v: T) -> Self { Self::check(); Config { v } }
    fn check() { fn inner() {} inner(); crate::util::warn::<u8>(); }
}
impl<T> Default for Config<T> { fn default() -> Self { Vec::<u8>::new(); todo!() } }
impl<T> std::fmt::Debug for Config<T> { fn fmt(&self) { helper(self.v.len()) } }
fn helper(n: usize) {}
"#;
        let fs = extract(Lang::Rust, src);
        assert!(fs.syntax_errors.is_empty(), "{:?}", fs.syntax_errors);
        assert_eq!(named(&fs, "Config").kind, NodeKind::Class);
        assert_eq!(calls(named(&fs, "Load.load")), vec![(Some("self"), "read")]);
        assert_eq!(
            calls(named(&fs, "Config.new")),
            vec![(Some("self"), "check")]
        );
        assert_eq!(
            calls(named(&fs, "Config.check")),
            vec![(None, "inner"), (Some("crate::util::"), "warn")]
        );
        assert_eq!(named(&fs, "inner").kind, NodeKind::Function);
        assert_eq!(
            calls(named(&fs, "<Config as Default>.default")),
            vec![(Some("Vec::"), "new")]
        );
        assert_eq!(
            calls(named(&fs, "<Config as Debug>.fmt")),
            vec![(None, "helper"), (Some("self.v"), "len")]
        );
        assert_eq!(named(&fs, "helper").class, None);
    }

    #[test]
    fn java_classes_methods_overloads() {
        let src = r#"
package shop;
public class Cart {
  public Cart(int n) { this.n = n; }
  @Override
  public int total() {
    return sum(items) + Tax.of(this.rate());
  }
  int sum(List<Item> xs) { return 0; }
  int sum(List<Item> xs, int from) { return new Counter<Item>(xs).run(); }
  record Line(int qty) { int twice() { return qty * 2; } }
}
interface Priced { int price(); }
"#;
        let fs = extract(Lang::Java, src);
        assert!(fs.syntax_errors.is_empty(), "{:?}", fs.syntax_errors);
        assert_eq!(named(&fs, "Cart.Cart").kind, NodeKind::Method);
        let total = named(&fs, "Cart.total");
        assert_eq!(total.signature, "public int total()");
        assert_eq!(
            calls(total),
            vec![(None, "sum"), (Some("Tax"), "of"), (Some("this"), "rate")]
        );
        named(&fs, "Cart.sum");
        assert_eq!(
            calls(named(&fs, "Cart.sum(List<Item>, int)")),
            vec![
                (Some("new Counter<Item>(xs)"), "run"),
                (Some("Counter"), "Counter")
            ]
        );
        assert_eq!(named(&fs, "Line.twice").class.as_deref(), Some("Line"));
        assert_eq!(named(&fs, "Priced.price").kind, NodeKind::Method);
    }
}
