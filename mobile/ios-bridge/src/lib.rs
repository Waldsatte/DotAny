//! The iPhone side of DotAny's phone app. The pages (`lib/app.js`) call one command, `native`, with the name of a method
//! of the Swift plugin in `ios/` and its arguments; the call is handed to Swift and the answer comes back as JSON. On
//! Android the plugin is not registered: the pages talk to `MainActivity.kt` instead, and `native` says so.

use serde_json::Value;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::Runtime;

#[cfg(target_os = "ios")]
use tauri::Manager;

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_dotany);

#[cfg(target_os = "ios")]
struct Native<R: Runtime>(tauri::plugin::PluginHandle<R>);

#[tauri::command]
async fn native<R: Runtime>(app: tauri::AppHandle<R>, method: String, args: Option<Value>) -> Result<Value, String> {
    #[cfg(target_os = "ios")]
    {
        let args = args.unwrap_or_else(|| Value::Object(Default::default()));
        let native = app.state::<Native<R>>();
        native.0.run_mobile_plugin_async::<Value>(method, args).await.map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, args);
        Err(format!("{method}: only on iPhone"))
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("dotany")
        .invoke_handler(tauri::generate_handler![native])
        .setup(|_app, _api| {
            #[cfg(target_os = "ios")]
            {
                let handle = _api.register_ios_plugin(init_plugin_dotany)?;
                _app.manage(Native(handle));
            }
            Ok(())
        })
        .build()
}
