//! Symbols and calls for Go, Rust and Java.
//!
//! Types become `Class` nodes and their functions `Method`s, named the way each
//! language's users read them: `Server.Start` in Go, `Config.load` and
//! `<Config as Default>.default` in Rust, `Cart.total` in Java. Calls on the
//! method's own object are recorded with the receiver "self", whatever the
//! language calls it.

use super::symbols::{Call, Ctx, Walker};
use tree_sitter::Node;
use veeria_protocol::NodeKind;

const SELF: &str = "self";

fn call(name: String, receiver: Option<String>, node: Node) -> Call {
    Call {
        name,
        receiver,
        line: node.start_position().row as u32 + 1,
    }
}

/// The bare name of a type: `Server` for `*Server[T]`, `Vec` for `std::vec::Vec<u8>`.
fn type_name(w: &Walker, node: Node) -> Option<String> {
    match node.kind() {
        "type_identifier" | "identifier" | "primitive_type" => Some(w.text(node)),
        "scoped_type_identifier" | "qualified_type" => {
            type_name(w, node.child_by_field_name("name")?)
        }
        "generic_type" => type_name(
            w,
            node.child_by_field_name("type")
                .or_else(|| node.named_child(0))?,
        ),
        "lifetime" => None,
        // `*T` in Go, `&T` and `(T)` in Rust.
        _ => {
            let mut c = node.walk();
            let found = node.named_children(&mut c).find_map(|n| type_name(w, n));
            found
        }
    }
}

/// A type declaration: its own node, and the class its members belong to.
fn push_type(w: &mut Walker, node: Node, name_node: Node, ctx: &Ctx, next: &mut Ctx) {
    let name = w.text(name_node);
    let i = w.push(
        node,
        in_module(ctx, name.clone()),
        name.clone(),
        NodeKind::Class,
        ctx.class.clone(),
    );
    next.class = Some(name);
    next.owner = Some(i);
}

/// The name a Go import goes by without an alias: the last part of its path, or the one
/// before a major version ("example.com/app/v2").
fn go_package(path: &str) -> &str {
    let mut parts = path.rsplit('/');
    let last = parts.next().unwrap_or(path);
    let version = last
        .strip_prefix('v')
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    match parts.next() {
        Some(before) if version => before,
        _ => last,
    }
}

pub(super) fn visit_go(w: &mut Walker, node: Node, kind: &str, ctx: &Ctx, next: &mut Ctx) {
    match kind {
        "import_spec" => {
            let Some(path) = node.child_by_field_name("path").map(|p| w.text(p)) else {
                return;
            };
            let path = path.trim_matches(['"', '`']).to_string();
            let name = match node.child_by_field_name("name") {
                Some(n) => w.text(n),
                None => go_package(&path).to_string(),
            };
            w.imports.insert((vec![], name), path);
        }
        "function_declaration" => {
            let Some(n) = node.child_by_field_name("name") else {
                return;
            };
            let name = w.text(n);
            next.owner = Some(w.push(node, name.clone(), name, NodeKind::Function, None));
        }
        "method_declaration" => {
            let (Some(n), Some(recv)) = (
                node.child_by_field_name("name"),
                node.child_by_field_name("receiver")
                    .and_then(|r| r.named_child(0)),
            ) else {
                return;
            };
            let name = w.text(n);
            let class = recv
                .child_by_field_name("type")
                .and_then(|t| type_name(w, t));
            let qualified = match &class {
                Some(c) => format!("{c}.{name}"),
                None => name.clone(),
            };
            next.receiver = recv.child_by_field_name("name").map(|r| w.text(r));
            next.owner = Some(w.push(node, qualified, name, NodeKind::Method, class.clone()));
            next.class = class;
        }
        "type_spec" => {
            let Some(n) = node.child_by_field_name("name") else {
                return;
            };
            // `type Server struct {…}` on its own: the node includes the keyword.
            let span = node
                .parent()
                .filter(|p| p.kind() == "type_declaration" && p.named_child_count() == 1)
                .unwrap_or(node);
            push_type(w, span, n, ctx, next);
        }
        "call_expression" => {
            let Some(mut f) = node.child_by_field_name("function") else {
                return;
            };
            // Explicit type arguments: `Map[int](xs)`.
            if matches!(
                f.kind(),
                "type_instantiation_expression" | "index_expression"
            ) {
                match f.named_child(0) {
                    Some(inner) => f = inner,
                    None => return,
                }
            }
            match f.kind() {
                "identifier" => w.record_call(ctx, call(w.text(f), None, node)),
                "selector_expression" => {
                    let (Some(field), Some(on)) = (
                        f.child_by_field_name("field"),
                        f.child_by_field_name("operand"),
                    ) else {
                        return;
                    };
                    let on = w.text(on);
                    let on = if ctx.receiver.as_deref() == Some(on.as_str()) {
                        SELF.to_string()
                    } else if let Some(path) = w.imports.get(&(vec![], on.clone())) {
                        format!("{path}::")
                    } else {
                        on
                    };
                    w.record_call(ctx, call(w.text(field), Some(on), node));
                }
                _ => {}
            }
        }
        // `Map[int](xs)` reads as a conversion to a generic type; it is nearly always a call.
        "type_conversion_expression" => {
            let generic = node
                .child_by_field_name("type")
                .filter(|t| t.kind() == "generic_type");
            if let Some(name) = generic.and_then(|t| type_name(w, t)) {
                w.record_call(ctx, call(name, None, node));
            }
        }
        _ => {}
    }
}

/// The parts of a Rust path, without type arguments: `["std", "vec", "Vec"]`.
fn rust_path(w: &Walker, node: Node, out: &mut Vec<String>) {
    match node.kind() {
        "scoped_identifier" | "scoped_type_identifier" => {
            if let Some(p) = node.child_by_field_name("path") {
                rust_path(w, p, out);
            }
            if let Some(n) = node.child_by_field_name("name") {
                out.push(w.text(n));
            }
        }
        "generic_type" | "generic_type_with_turbofish" => {
            if let Some(t) = node.child_by_field_name("type") {
                rust_path(w, t, out);
            }
        }
        _ => out.push(w.text(node)),
    }
}

/// Records what each name in a `use` stands for.
fn rust_use(w: &mut Walker, node: Node, prefix: &[String], module: &[String]) {
    let mut path = prefix.to_vec();
    let add = |w: &mut Walker, name: String, path: Vec<String>| {
        w.imports.insert((module.to_vec(), name), path.join("::"));
    };
    match node.kind() {
        "use_as_clause" => {
            let (Some(p), Some(alias)) = (
                node.child_by_field_name("path"),
                node.child_by_field_name("alias"),
            ) else {
                return;
            };
            rust_path(w, p, &mut path);
            add(w, w.text(alias), path);
        }
        "scoped_use_list" => {
            if let Some(p) = node.child_by_field_name("path") {
                rust_path(w, p, &mut path);
            }
            if let Some(list) = node.child_by_field_name("list") {
                rust_use(w, list, &path, module);
            }
        }
        "use_list" => {
            let mut c = node.walk();
            let items: Vec<Node> = node.named_children(&mut c).collect();
            for n in items {
                rust_use(w, n, prefix, module);
            }
        }
        // `use config::{self}` imports `config` itself.
        "self" if !prefix.is_empty() => add(w, prefix[prefix.len() - 1].clone(), path),
        "identifier" | "scoped_identifier" => {
            rust_path(w, node, &mut path);
            if let Some(name) = path.last().cloned() {
                add(w, name, path);
            }
        }
        // `use x::*` names nothing.
        _ => {}
    }
}

/// Writes out a path as seen from an inline module: imports replaced by what they stand
/// for, and `self`/`super` counted from the file's own module.
fn rust_scope(w: &Walker, mut path: Vec<String>, module: &[String]) -> Vec<String> {
    if let Some(full) = path
        .first()
        .and_then(|first| w.imports.get(&(module.to_vec(), first.clone())))
    {
        let full: Vec<String> = full.split("::").map(String::from).collect();
        path.splice(..1, full);
    }
    let mut at = module.to_vec();
    let mut above = 0;
    let mut i = 0;
    while let Some(part) = path.get(i) {
        match part.as_str() {
            "self" => {}
            "super" if at.pop().is_none() => above += 1,
            "super" => {}
            _ => break,
        }
        i += 1;
    }
    if i == 0 {
        return path;
    }
    let start = if above == 0 {
        vec!["self"]
    } else {
        vec!["super"; above]
    };
    let mut out: Vec<String> = start.into_iter().map(String::from).collect();
    out.extend(at);
    out.extend(path.drain(i..));
    out
}

/// A name as the file's reader tells it apart: `config::load` inside `mod config`.
fn in_module(ctx: &Ctx, name: String) -> String {
    if ctx.module.is_empty() {
        name
    } else {
        format!("{}::{name}", ctx.module.join("::"))
    }
}

pub(super) fn visit_rust(w: &mut Walker, node: Node, kind: &str, ctx: &Ctx, next: &mut Ctx) {
    match kind {
        "mod_item" => {
            if let Some(n) = node.child_by_field_name("name") {
                next.module.push(w.text(n));
                next.class = None;
                next.implements = None;
                next.owner = None;
            }
        }
        "use_declaration" => {
            if let Some(arg) = node.child_by_field_name("argument") {
                rust_use(w, arg, &[], &ctx.module);
            }
        }
        "struct_item" | "enum_item" | "union_item" | "trait_item" => {
            if let Some(n) = node.child_by_field_name("name") {
                next.implements = None;
                push_type(w, node, n, ctx, next);
            }
        }
        "impl_item" => {
            next.class = node
                .child_by_field_name("type")
                .and_then(|t| type_name(w, t));
            next.implements = node
                .child_by_field_name("trait")
                .and_then(|t| type_name(w, t));
            next.owner = None;
        }
        // A trait method without a body is a signature.
        "function_item" | "function_signature_item" => {
            let Some(n) = node.child_by_field_name("name") else {
                return;
            };
            let name = w.text(n);
            // A function inside another one is that function's detail, not a method.
            let nested = ctx.owner.is_some_and(|o| w.is_function(o));
            let (qualified, kind, class) = match (&ctx.class, &ctx.implements) {
                (Some(c), Some(t)) if !nested => (
                    format!("<{c} as {t}>.{name}"),
                    NodeKind::Method,
                    ctx.class.clone(),
                ),
                (Some(c), None) if !nested => {
                    (format!("{c}.{name}"), NodeKind::Method, ctx.class.clone())
                }
                _ => (name.clone(), NodeKind::Function, None),
            };
            let qualified = in_module(ctx, qualified);
            next.owner = Some(w.push(node, qualified, name, kind, class));
        }
        "call_expression" => {
            let Some(mut f) = node.child_by_field_name("function") else {
                return;
            };
            // Turbofish: `parse::<u32>()`.
            if f.kind() == "generic_function" {
                match f.child_by_field_name("function") {
                    Some(inner) => f = inner,
                    None => return,
                }
            }
            match f.kind() {
                "identifier" => {
                    // An imported function may go by another name here.
                    let mut path = rust_scope(w, vec![w.text(f)], &ctx.module);
                    let name = path.pop().unwrap_or_default();
                    let on = (!path.is_empty()).then(|| format!("{}::", path.join("::")));
                    w.record_call(ctx, call(name, on, node));
                }
                "field_expression" => {
                    let (Some(field), Some(on)) = (
                        f.child_by_field_name("field"),
                        f.child_by_field_name("value"),
                    ) else {
                        return;
                    };
                    w.record_call(ctx, call(w.text(field), Some(w.text(on)), node));
                }
                "scoped_identifier" => {
                    let Some(n) = f.child_by_field_name("name") else {
                        return;
                    };
                    let on = f.child_by_field_name("path").map(|p| {
                        // `<Config as Default>::default()` names the type and the trait.
                        if p.kind() == "bracketed_type" {
                            let inner = p.named_child(0);
                            let part = |field| {
                                inner
                                    .filter(|q| q.kind() == "qualified_type")
                                    .and_then(|q| q.child_by_field_name(field))
                                    .and_then(|t| type_name(w, t))
                            };
                            return match (part("type"), part("alias")) {
                                (Some(t), _) if t == "Self" => SELF.to_string(),
                                (Some(t), Some(of)) => format!("<{t} as {of}>::"),
                                _ => {
                                    let name = inner.and_then(|t| type_name(w, t));
                                    format!("{}::", name.unwrap_or_default())
                                }
                            };
                        }
                        let mut path = vec![];
                        rust_path(w, p, &mut path);
                        if path == ["Self"] {
                            return SELF.to_string();
                        }
                        format!("{}::", rust_scope(w, path, &ctx.module).join("::"))
                    });
                    w.record_call(ctx, call(w.text(n), on, node));
                }
                _ => {}
            }
        }
        _ => {}
    }
}

pub(super) fn visit_java(w: &mut Walker, node: Node, kind: &str, ctx: &Ctx, next: &mut Ctx) {
    match kind {
        "class_declaration"
        | "interface_declaration"
        | "enum_declaration"
        | "record_declaration"
        | "annotation_type_declaration" => {
            if let Some(n) = node.child_by_field_name("name") {
                push_type(w, node, n, ctx, next);
            }
        }
        "method_declaration" | "constructor_declaration" | "compact_constructor_declaration" => {
            let Some(n) = node.child_by_field_name("name") else {
                return;
            };
            let name = w.text(n);
            let base = match &ctx.class {
                Some(c) => format!("{c}.{name}"),
                None => name.clone(),
            };
            // Overloads share a name: the first keeps it, the others add their parameter types.
            let qualified = if w.has_symbol(&base) {
                format!("{base}({})", java_params(w, node))
            } else {
                base
            };
            next.owner = Some(w.push(node, qualified, name, NodeKind::Method, ctx.class.clone()));
        }
        "method_invocation" => {
            let Some(n) = node.child_by_field_name("name") else {
                return;
            };
            // A bare call goes to this class (or one it extends), like `this.name()`.
            let on = node.child_by_field_name("object").map(|o| w.text(o));
            w.record_call(ctx, call(w.text(n), on, node));
        }
        "object_creation_expression" => {
            if let Some(t) = node
                .child_by_field_name("type")
                .and_then(|t| type_name(w, t))
            {
                w.record_call(ctx, call(t.clone(), Some(t), node));
            }
        }
        _ => {}
    }
}

fn java_params(w: &Walker, method: Node) -> String {
    let Some(ps) = method.child_by_field_name("parameters") else {
        return String::new();
    };
    let mut c = ps.walk();
    let types: Vec<String> = ps
        .named_children(&mut c)
        .filter_map(|p| match p.kind() {
            "formal_parameter" => {
                // `int a[]` is an `int[]`.
                let dims = p.child_by_field_name("dimensions").map(|d| w.text(d));
                let t = w.text(p.child_by_field_name("type")?);
                Some(t + &dims.unwrap_or_default())
            }
            // `int... a`: the type is the first part that isn't a modifier.
            "spread_parameter" => {
                let mut c = p.walk();
                let t = p.named_children(&mut c).find(|n| n.kind() != "modifiers")?;
                Some(w.text(t) + "...")
            }
            _ => None,
        })
        .collect();
    types.join(", ")
}

/// A Java declaration's text without the annotations it starts with.
pub(super) fn without_annotations(w: &Walker, node: Node) -> String {
    let mut text = w.text(node);
    let mut c = node.walk();
    let Some(mods) = node
        .named_children(&mut c)
        .find(|n| n.kind() == "modifiers")
    else {
        return text;
    };
    let mut c = mods.walk();
    let spans: Vec<_> = mods
        .named_children(&mut c)
        .filter(|n| matches!(n.kind(), "annotation" | "marker_annotation"))
        .map(|n| n.start_byte() - node.start_byte()..n.end_byte() - node.start_byte())
        .collect();
    for s in spans.into_iter().rev() {
        text.replace_range(s, "");
    }
    text
}
