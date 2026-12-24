//! veeria core engine. See engine::Engine for the API the Tauri plugin exposes.

pub mod agents;
pub mod attach;
pub mod bridge;
pub mod checks;
pub mod commands;
pub mod engine;
pub mod gate;
pub mod graph;
pub mod history;
pub mod hunks;
pub mod keys;
pub mod knowledge;
pub mod learn;
pub mod lsp;
pub mod map;
pub mod metrics;
pub mod opencode;
pub mod pasted;
pub mod proc;
pub mod risk;
pub mod rules;
pub mod search;
pub mod store;
pub mod watch;

pub use engine::{Engine, EngineConfig};
pub use veeria_protocol as protocol;

/// Locks a mutex even if a thread panicked while holding it. One panic (a bug in one
/// request) must not turn every later call into a panic too: the data is still usable.
pub(crate) trait LockExt<T: ?Sized> {
    fn lk(&self) -> std::sync::MutexGuard<'_, T>;
}

impl<T: ?Sized> LockExt<T> for std::sync::Mutex<T> {
    // The one place `lock()` is allowed (clippy.toml): it recovers a poisoned lock.
    #[allow(clippy::disallowed_methods)]
    fn lk(&self) -> std::sync::MutexGuard<'_, T> {
        self.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}
