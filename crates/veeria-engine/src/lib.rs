//! veeria core engine. See engine::Engine for the API the Tauri plugin exposes.

pub mod agents;
pub mod attach;
pub mod bridge;
pub mod checks;
pub mod commands;
pub mod engine;
pub mod gate;
pub mod graph;
pub mod hunks;
pub mod keys;
pub mod learn;
pub mod lsp;
pub mod opencode;
pub mod risk;
pub mod search;
pub mod store;
pub mod watch;

pub use engine::{Engine, EngineConfig};
pub use veeria_protocol as protocol;
