use serde::Serialize;

const APP_NAME: &str = "Nala Infr";

/// Minimal, non-sensitive application metadata exposed to the renderer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppInfo {
    pub name: &'static str,
    pub version: &'static str,
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        name: APP_NAME,
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![app_info])
        .run(tauri::generate_context!())
        .expect("error while running Nala Infr");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_info_returns_static_metadata() {
        let info = app_info();
        assert_eq!(info.name, "Nala Infr");
        assert_eq!(info.version, "0.1.0-dev");
    }
}
