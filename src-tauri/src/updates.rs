//! In-app updates through `tauri-plugin-updater`.
//!
//! The renderer never talks to the plugin directly: `updates_check`,
//! `updates_install` and `updates_restart` wrap it, so the endpoint and the
//! public key stay in `tauri.conf.json` and the capability only has to allow
//! these three commands.
//!
//! Only the bundles the updater can replace install themselves: an AppImage on
//! Linux, the NSIS installer on Windows, the `.app` bundle on macOS. A `.deb`,
//! `.rpm` or `.msi` copy gets the new version announced but has to be replaced
//! by hand, which is what `installable` tells the renderer.

use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;

/// How often a download reports its progress, in milliseconds.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

/// Whether this copy of the application can replace itself.
fn installable() -> bool {
    #[cfg(target_os = "linux")]
    {
        // The updater rewrites the AppImage file itself; a package-managed
        // copy would be replaced in the wrong place.
        std::env::var_os("APPIMAGE").is_some()
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

fn current_version(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

fn failure(error: impl ToString) -> Value {
    json!({ "available": false, "error": error.to_string() })
}

/// Asks the configured endpoint for a newer version. Network errors are
/// reported in `error` rather than as an `Err`, so the renderer can show one
/// message whichever way the check failed.
#[tauri::command]
pub async fn updates_check(app: AppHandle) -> Value {
    let version = current_version(&app);
    let updater = match app.updater() {
        Ok(updater) => updater,
        Err(error) => return failure(error),
    };
    match updater.check().await {
        Ok(Some(update)) => json!({
            "available": true,
            "version": update.version,
            "currentVersion": version,
            "notes": update.body,
            "publishedAt": update.date.map(|date| date.unix_timestamp()),
            "installable": installable(),
        }),
        Ok(None) => json!({
            "available": false,
            "currentVersion": version,
            "installable": installable(),
        }),
        Err(error) => failure(error),
    }
}

/// Downloads, verifies and installs the update announced by the endpoint.
/// Progress goes to the renderer as `update-progress` events. On Windows the
/// installer closes the application, so this only returns on the other
/// systems, where `updates_restart` loads the new files.
#[tauri::command]
pub async fn updates_install(app: AppHandle) -> Value {
    let updater = match app.updater() {
        Ok(updater) => updater,
        Err(error) => return failure(error),
    };
    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => {
            return json!({ "installed": false, "error": "No update is available" });
        }
        Err(error) => return failure(error),
    };

    let handle = app.clone();
    let mut downloaded: u64 = 0;
    let mut last_report = Instant::now();
    let result = update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                if last_report.elapsed() < PROGRESS_INTERVAL {
                    return;
                }
                last_report = Instant::now();
                let _ = handle.emit(
                    "update-progress",
                    json!({ "downloaded": downloaded, "total": total }),
                );
            },
            || {},
        )
        .await;

    match result {
        Ok(()) => {
            let _ = app.emit("update-progress", json!({ "installed": true }));
            json!({ "installed": true })
        }
        Err(error) => json!({ "installed": false, "error": error.to_string() }),
    }
}

/// Relaunches the application on the files the updater just installed.
#[tauri::command]
pub fn updates_restart(app: AppHandle) {
    app.restart();
}
