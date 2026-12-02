// The one command the pages call; it hands the call to the Swift plugin in ios/ (see src/lib.rs).
const COMMANDS: &[&str] = &["native"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).ios_path("ios").build();
}
