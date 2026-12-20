//! Times the engine's project-wide work on a real checkout: building the call-graph
//! index, text search, a Flow view delta for a ~50-function change, the module graph
//! and a walkthrough. Compare runs on the same machine before and after a change.
//!
//!   cargo run --release -p veeria-engine --example graph_bench -- /path/to/project
//!
//! The project is only read. Large open-source checkouts make good inputs.

use std::collections::HashMap;
use std::path::Path;
use std::time::{Duration, Instant};
use veeria_engine::graph::{self, FileChange, ProjectIndex};
use veeria_engine::protocol::GraphScope;

fn time<T>(label: &str, f: impl FnOnce() -> T) -> T {
    let t = Instant::now();
    let out = f();
    println!("{label:<36} {}", ms(t.elapsed()));
    out
}

fn ms(d: Duration) -> String {
    format!("{:>9.1} ms", d.as_secs_f64() * 1000.0)
}

fn main() {
    let Some(root) = std::env::args().nth(1) else {
        eprintln!("usage: graph_bench <project folder>");
        std::process::exit(2);
    };
    let root = Path::new(&root);

    let mut idx = ProjectIndex::new(root);
    time("index, cold", || idx.refresh());
    let symbols: usize = idx.files().map(|(_, f)| f.symbols.len()).sum();
    println!(
        "{:<36} {} files, {symbols} symbols",
        "",
        idx.files().count()
    );
    time("index, unchanged", || idx.refresh());

    for (q, regex) in [
        ("function", false),
        ("no-such-text-anywhere", false),
        (r"export\s+class\s+\w+", true),
    ] {
        let r = time(&format!("search {q:?}"), || {
            veeria_engine::search::run(
                root,
                q,
                regex,
                false,
                None,
                veeria_engine::search::SEARCH_CAP,
            )
        });
        if let Ok(r) = r {
            println!("{:<36} {} hits", "", r.hits.len());
        }
    }

    // A change that adds every function of the indexed file closest to 50 functions.
    let Some(file) = idx
        .files()
        .min_by_key(|(_, f)| f.symbols.len().abs_diff(50))
        .map(|(f, _)| f.clone())
    else {
        println!("no supported source files");
        return;
    };
    let after = std::fs::read_to_string(root.join(&file)).unwrap_or_default();
    let delta = time("flow delta", || {
        graph::build_delta(
            &idx,
            &[FileChange {
                file: &file,
                before: "",
                after: &after,
            }],
            &HashMap::new(),
            GraphScope::Step,
            None,
        )
    });
    println!(
        "{:<36} {file}: {} nodes, {} edges",
        "",
        delta.nodes.len(),
        delta.edges.len()
    );
    let pairs = time("module graph (file calls)", || idx.file_calls().len());
    println!("{:<36} {pairs} file pairs", "");
    let stops = time("walkthrough path", || graph::walk::path(&idx, &file).len());
    println!("{:<36} {stops} stops", "");
}
