//! Prints the project map the agent would get for a message, or a `veeria_map` lookup.
//!
//!   cargo run --release -p veeria-engine --example map -- /path/to/project "fix the login redirect"
//!   cargo run --release -p veeria-engine --example map -- /path/to/project --lookup createUser

use std::time::Instant;
use veeria_engine::{graph::ProjectIndex, map};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (root, lookup, text) = match args.as_slice() {
        [root, flag, t] if flag == "--lookup" => (root, true, t.as_str()),
        [root, t] => (root, false, t.as_str()),
        _ => {
            eprintln!("usage: map <project folder> [--lookup] <text>");
            std::process::exit(2);
        }
    };
    let mut index = ProjectIndex::new(root);
    index.refresh();
    let t = Instant::now();
    let out = if lookup {
        map::lookup(&index, text)
    } else {
        map::overview(&index, text, &[], map::OVERVIEW_CHARS)
    };
    println!("{out}");
    eprintln!(
        "{} characters in {:.1} ms",
        out.len(),
        t.elapsed().as_secs_f64() * 1000.0
    );
}
