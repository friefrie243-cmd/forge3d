// Forge3D desktop shell. The UI is the same frontend as the website; generation happens on the remote
// Hugging Face GPU Space, never on this computer.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .run(tauri::generate_context!())
        .expect("error while running Forge3D");
}
