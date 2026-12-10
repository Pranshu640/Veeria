//! The plugin builds into an app and starts the engine (setup runs, state is managed).
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri::Manager;

#[test]
fn plugin_starts_the_engine() {
    let app = mock_builder()
        .plugin(tauri_plugin_veeria::init())
        .build(mock_context(noop_assets()))
        .unwrap();
    let engine = app.state::<veeria_engine::Engine>();
    let _events = engine.subscribe();
    // Commands are plain engine calls; an unknown id gives a readable error.
    let err = engine
        .hunk_decide("nope", veeria_protocol::HunkDecision::Accepted, None, None)
        .unwrap_err();
    assert!(err.to_string().contains("unknown hunk"));
}
