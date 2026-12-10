//! Walkthrough paths: an ordered tour over the call graph, starting from a
//! function, a route or a whole file, visiting each function once in the order
//! the code calls them (depth first, calls in source order).

use super::{node_id, symbols::Symbol, ProjectIndex};
use std::collections::{HashMap, HashSet};
use veeria_protocol::NodeKind;

/// Tours stop here so a note per stop stays readable.
pub const MAX_STOPS: usize = 24;

#[derive(Debug, Clone, PartialEq)]
pub struct Stop {
    pub id: String,
    pub file: String,
    pub symbol: Symbol,
    /// Ids of the next stops this one calls (within the tour).
    pub calls: Vec<String>,
    /// How deep in the call chain (the entry is 0).
    pub depth: u32,
}

/// Finds where a tour starts: a node id (`file::Qualified.name`), a project
/// file, or a function/route name (first-class languages first).
pub fn entry_points(index: &ProjectIndex, entry: &str) -> Vec<String> {
    let entry = entry.trim();
    if let Some((file, q)) = entry.split_once("::") {
        if index
            .file(file)
            .is_some_and(|f| f.symbols.iter().any(|s| s.qualified == q))
        {
            return vec![entry.to_string()];
        }
    }
    let as_file = entry.trim_start_matches("./");
    if let Some(fs) = index.file(as_file) {
        // A file: start from what nothing else in the file calls, in source order.
        let called: HashSet<String> = fs
            .symbols
            .iter()
            .flat_map(|s| index.resolve_calls(as_file, s))
            .map(|(id, _)| id)
            .collect();
        let mut roots: Vec<&Symbol> = fs
            .symbols
            .iter()
            .filter(|s| s.kind != NodeKind::Class)
            .filter(|s| !called.contains(&node_id(as_file, &s.qualified)))
            .collect();
        roots.sort_by_key(|s| s.start_line);
        return roots
            .iter()
            .map(|s| node_id(as_file, &s.qualified))
            .collect();
    }
    let mut hits: Vec<(bool, String)> = vec![];
    for (f, fs) in index.files() {
        for s in &fs.symbols {
            if s.kind != NodeKind::Class && (s.short == entry || s.qualified == entry) {
                let first = super::lang::Lang::from_path(f).is_some_and(|l| l.is_first_class());
                hits.push((!first, node_id(f, &s.qualified)));
            }
        }
    }
    hits.sort();
    hits.into_iter().take(1).map(|(_, id)| id).collect()
}

pub fn path(index: &ProjectIndex, entry: &str) -> Vec<Stop> {
    let mut by_id: HashMap<String, (String, &Symbol)> = HashMap::new();
    for (f, fs) in index.files() {
        for s in &fs.symbols {
            by_id.insert(node_id(f, &s.qualified), (f.clone(), s));
        }
    }
    let mut out: Vec<Stop> = vec![];
    let mut seen: HashSet<String> = HashSet::new();
    // Explicit stack (id, depth); children pushed in reverse so they pop in call order.
    let mut stack: Vec<(String, u32)> = entry_points(index, entry)
        .into_iter()
        .rev()
        .map(|id| (id, 0))
        .collect();
    while let Some((id, depth)) = stack.pop() {
        if out.len() >= MAX_STOPS {
            break;
        }
        if !seen.insert(id.clone()) {
            continue;
        }
        let Some((file, sym)) = by_id.get(&id) else {
            continue;
        };
        let mut calls_sorted = sym.calls.clone();
        calls_sorted.sort_by_key(|c| c.line);
        let mut sorted_sym = (*sym).clone();
        sorted_sym.calls = calls_sorted;
        let next: Vec<String> = index
            .resolve_calls(file, &sorted_sym)
            .into_iter()
            // Ambiguous calls only when they stay in the same file.
            .filter(|(t, certain)| *certain || t.starts_with(&format!("{file}::")))
            .map(|(t, _)| t)
            .filter(|t| t != &id && by_id.contains_key(t))
            .collect();
        for t in next.iter().rev() {
            if !seen.contains(t) {
                stack.push((t.clone(), depth + 1));
            }
        }
        out.push(Stop {
            id,
            file: file.clone(),
            symbol: (*sym).clone(),
            calls: next,
            depth,
        });
    }
    // Only keep links to stops that made it into the tour.
    let kept: HashSet<String> = out.iter().map(|s| s.id.clone()).collect();
    for s in out.iter_mut() {
        s.calls.retain(|c| kept.contains(c));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index(files: &[(&str, &str)]) -> ProjectIndex {
        let mut ix = ProjectIndex::new("/nowhere");
        for (f, src) in files {
            ix.set_file(f, src);
        }
        ix
    }

    #[test]
    fn tours_calls_depth_first_in_call_order() {
        let ix = index(&[
            (
                "app/cart.py",
                "from app.pricing import unit_price\nfrom app.discounts import apply_discount\n\ndef cart_total(items, code=None):\n    total = 0\n    for item in items:\n        total += unit_price(item['sku']) * item['qty']\n    if code:\n        total = apply_discount(total, code)\n    return total\n",
            ),
            ("app/pricing.py", "PRICES = {}\n\ndef unit_price(sku):\n    return lookup(sku)\n\ndef lookup(sku):\n    return PRICES[sku]\n"),
            ("app/discounts.py", "def apply_discount(total, code):\n    return total * rate(code)\n\ndef rate(code):\n    return 0.9\n"),
        ]);
        let p = path(&ix, "cart_total");
        let names: Vec<_> = p
            .iter()
            .map(|s| (s.symbol.short.as_str(), s.depth))
            .collect();
        assert_eq!(
            names,
            vec![
                ("cart_total", 0),
                ("unit_price", 1),
                ("lookup", 2),
                ("apply_discount", 1),
                ("rate", 2)
            ]
        );
        assert_eq!(
            p[0].calls,
            vec![
                "app/pricing.py::unit_price",
                "app/discounts.py::apply_discount"
            ]
        );

        // A file starts from its entry points.
        let p = path(&ix, "app/pricing.py");
        assert_eq!(
            p.iter()
                .map(|s| s.symbol.short.as_str())
                .collect::<Vec<_>>(),
            vec!["unit_price", "lookup"]
        );

        // A node id, and unknown entries.
        assert_eq!(path(&ix, "app/discounts.py::rate").len(), 1);
        assert!(path(&ix, "nope").is_empty());
    }

    #[test]
    fn cycles_are_visited_once() {
        let ix = index(&[(
            "a.py",
            "def ping(n):\n    return pong(n)\n\ndef pong(n):\n    return ping(n - 1)\n",
        )]);
        let p = path(&ix, "ping");
        assert_eq!(p.len(), 2);
        assert_eq!(p[1].calls, vec!["a.py::ping"]);
    }
}
