// Forge3D desktop shell. Two ways to generate:
//  - Cloud: the remote Hugging Face GPU Space (same as the website).
//  - This PC: Tencent Hunyuan3D 2.1 shape generation on the local NVIDIA GPU. The Python generator
//    process is started only when the user generates and is stopped afterwards (or when the app closes),
//    so the GPU is not used at any other time.

mod local;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(local::LocalState::default())
        .invoke_handler(tauri::generate_handler![
            local::local_info,
            local::local_setup,
            local::local_setup_cancel,
            local::local_start,
            local::local_stop,
            local::local_open_folder,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Forge3D");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            let state = handle.state::<local::LocalState>();
            local::kill_all(&state);
        }
    });
}
