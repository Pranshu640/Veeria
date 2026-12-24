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
        name.clone(),
        name.clone(),
        NodeKind::Class,
        ctx.class.clone(),
    );
    next.class = Some(name);
    next.owner = Some(i);
}

pub(super) fn visit_go(w: &mut Walker, node: Node, kind: &str, ctx: &Ctx, next: &mut Ctx) {
    match kind {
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

pub(super) fn visit_rust(w: &mut Walker, node: Node, kind: &str, ctx: &Ctx, next: &mut Ctx) {
    match kind {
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
        "function_item" => {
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
                "identifier" => w.record_call(ctx, call(w.text(f), None, node)),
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
                    // `crate::config::load` is "load" on "config"; `Self::load` is a self call.
                    let on = f
                        .child_by_field_name("path")
                        .map(|p| w.text(p))
                        .and_then(|p| {
                            // `Vec::<u8>::new`: the type arguments are not part of the name.
                            let plain = p.split('<').next().unwrap_or(&p);
                            let last = plain.trim_end_matches("::").rsplit("::").next();
                            let last = last.unwrap_or_default().trim();
                            match last {
                                "Self" => Some(SELF.to_string()),
                                // A path relative to this module says nothing about which one.
                                "" | "crate" | "super" => None,
                                "self" => None,
                                // "::" marks a type or module, not a value.
                                other => Some(format!("{other}::")),
                            }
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
        .filter_map(|p| p.child_by_field_name("type"))
        .map(|t| w.text(t))
        .collect();
    types.join(", ")
}
