//! The built-in agent: the Synara sidecar's supervisor (`synara`) and the
//! custom model endpoint it may use (`model_endpoint`).

use super::{run_blocking, scoped_root};
use crate::app_state::AppState;
use crate::bib_turn_guard::{self, HeldChange};
use crate::model_endpoint::{self, Endpoint, EndpointStatus, KeyUpdate, ProbeReport};
use crate::synara::{
    EnvironmentReport, GuardOptions, GuardOptionsReport, SynaraRuntime, SynaraRuntimeInfo,
};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State, Window};
use tauri_plugin_opener::OpenerExt;

/// Start the agent service for the window's project, `workspace_root`, when
/// it has one open: the bibliography guard has to cover that folder too.
#[tauri::command]
pub async fn synara_ensure_ready(
    app: AppHandle, workspace_root: Option<String>,
) -> Result<SynaraRuntimeInfo, String> {
    // Process launch, sandbox verification and health polling can take seconds.
    // A synchronous command occupies the native event loop before the WebView
    // can paint the loading surface that requested it.
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<SynaraRuntime>();
        match workspace_root.filter(|root| !root.is_empty()) {
            Some(root) => runtime.ensure_ready_for(std::path::Path::new(&root)),
            None => runtime.ensure_ready(),
        }
    })
    .await
    .map_err(|error| format!("Agent startup worker failed: {error}"))?
}

/// Where the bibliography turn guard keeps what it remembers (`bib_turn_guard`).
fn bib_guard_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|error| error.to_string())
}

/// A turn a quit or crash cut short is put back before anything is sent to
/// a sync, whether or not the window has asked yet.
pub(super) async fn settle_cut_off_turn(app: &AppHandle, root: PathBuf) -> Result<(), String> {
    let data_dir = bib_guard_dir(app)?;
    run_blocking("The bibliography guard", move || bib_turn_guard::pending(&data_dir, &root))
        .await
        .map(|_| ())
}

/// A turn is starting in the project: when the agent runs without the
/// sandbox that refuses `.bib` writes, remember what each bibliography
/// holds. `false` is a project whose bibliographies the sandbox keeps, where
/// nothing is guarded and the turn needs no review.
#[tauri::command(rename_all = "camelCase")]
pub async fn agent_bib_guard_begin(
    app: AppHandle, state: State<'_, AppState>, window: Window, project_root: String,
) -> Result<bool, String> {
    let root = scoped_root(&state, &window, &project_root)?;
    let data_dir = bib_guard_dir(&app)?;
    run_blocking("The bibliography guard", move || {
        if !app.state::<SynaraRuntime>().reviews_bibliographies(&root) {
            return Ok(false);
        }
        bib_turn_guard::begin(&data_dir, &root).map(|()| true)
    })
    .await
}

/// A turn on the project reported idle. Once the agent service names no live
/// turn on it, put back what the agent changed in the bibliographies on its
/// own and answer everything now held for the writer's review; `None` while a
/// turn still runs.
#[tauri::command(rename_all = "camelCase")]
pub async fn agent_bib_guard_end(
    app: AppHandle, state: State<'_, AppState>, window: Window, project_root: String,
) -> Result<Option<Vec<HeldChange>>, String> {
    // A turn can outlive the writer's switch to another project, so a root
    // with an open guard is accepted: only a pinned `begin` opens one.
    let root = PathBuf::from(&project_root);
    let root = if bib_turn_guard::guarding(&root) {
        root
    } else {
        scoped_root(&state, &window, &project_root)?
    };
    let data_dir = bib_guard_dir(&app)?;
    run_blocking("The bibliography guard", move || {
        // A service that cannot be asked ends the guard, rather than leave the
        // changes unreviewed for as long as it cannot answer. A turn on a
        // thread the panel does not show reports no new start, so what it
        // writes after this is not guarded.
        if bib_turn_guard::guarding(&root)
            && app.state::<SynaraRuntime>().has_live_turn(&root).unwrap_or_else(|error| {
                eprintln!("{error}");
                false
            })
        {
            return Ok(None);
        }
        bib_turn_guard::end(&data_dir, &root).map(Some)
    })
    .await
}

/// What is held for the project's writer, from an earlier turn included.
#[tauri::command(rename_all = "camelCase")]
pub async fn agent_bib_guard_pending(
    app: AppHandle, state: State<'_, AppState>, window: Window, project_root: String,
) -> Result<Vec<HeldChange>, String> {
    let root = scoped_root(&state, &window, &project_root)?;
    let data_dir = bib_guard_dir(&app)?;
    run_blocking("The bibliography guard", move || bib_turn_guard::pending(&data_dir, &root)).await
}

/// The writer accepted or discarded the agent's changes `ids`.
#[tauri::command(rename_all = "camelCase")]
pub async fn agent_bib_guard_resolve(
    app: AppHandle, state: State<'_, AppState>, window: Window, project_root: String,
    ids: Vec<String>,
) -> Result<Vec<HeldChange>, String> {
    let root = scoped_root(&state, &window, &project_root)?;
    let data_dir = bib_guard_dir(&app)?;
    run_blocking("The bibliography guard", move || bib_turn_guard::resolve(&data_dir, &root, &ids))
        .await
}

#[tauri::command]
pub fn synara_open_skills_folder(app: AppHandle) -> Result<(), String> {
    crate::browser_host::require_desktop()?;
    let skills_dir =
        app.path().app_data_dir().map_err(|error| error.to_string())?.join("synara").join("skills");
    std::fs::create_dir_all(&skills_dir).map_err(|error| error.to_string())?;
    app.opener()
        .open_path(skills_dir.to_string_lossy().into_owned(), None::<String>)
        .map_err(|error| error.to_string())
}

/// Reveal the sidecar logs a startup failure quotes from. Nothing is created:
/// a runtime that failed before writing any has no folder to show, which is
/// `Ok(false)` so the surface can tell it apart from a failed open.
#[tauri::command]
pub fn synara_open_log_folder(
    app: AppHandle, state: State<'_, SynaraRuntime>,
) -> Result<bool, String> {
    let log_dir = state.sidecar_log_dir();
    if !log_dir.is_dir() {
        return Ok(false);
    }
    crate::browser_host::require_desktop()?;
    app.opener()
        .open_path(log_dir.to_string_lossy().into_owned(), None::<String>)
        .map_err(|error| error.to_string())?;
    Ok(true)
}

/// [`SynaraRuntime::agent_environment`], off the main thread.
#[tauri::command]
pub async fn synara_agent_environment(app: AppHandle) -> Result<EnvironmentReport, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<SynaraRuntime>().agent_environment())
        .await
        .map_err(|error| format!("Agent environment worker failed: {error}"))
}

/// [`SynaraRuntime::guard_options`], off the main thread: asking whether the
/// kernel can scope the sandbox looks bubblewrap up on disk.
#[tauri::command]
pub async fn synara_guard_options(app: AppHandle) -> Result<GuardOptionsReport, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<SynaraRuntime>().guard_options())
        .await
        .map_err(|error| format!("Agent settings worker failed: {error}"))
}

/// [`SynaraRuntime::set_guard_options`], off the main thread.
#[tauri::command]
pub async fn synara_set_guard_options(
    app: AppHandle, options: GuardOptions,
) -> Result<GuardOptionsReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<SynaraRuntime>().set_guard_options(options)
    })
    .await
    .map_err(|error| format!("Agent settings worker failed: {error}"))?
}

/// [`SynaraRuntime::restart`], off the main thread.
#[tauri::command]
pub async fn synara_restart(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<SynaraRuntime>().restart())
        .await
        .map_err(|error| format!("Agent restart worker failed: {error}"))
}

/// The agent's home, where its `models.json` lives.
fn agent_home(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|error| error.to_string())?.join("synara"))
}

#[tauri::command]
pub async fn get_model_endpoint(app: AppHandle) -> Result<EndpointStatus, String> {
    model_endpoint::get_model_endpoint(agent_home(&app)?).await
}

#[tauri::command]
pub async fn save_model_endpoint(
    app: AppHandle, endpoint: Endpoint, key: KeyUpdate, id: Option<String>, name: Option<String>,
) -> Result<EndpointStatus, String> {
    let home = agent_home(&app)?;
    model_endpoint::save_model_endpoint_profile(home, id, name, endpoint, key).await
}

#[tauri::command]
pub async fn remove_model_endpoint(
    app: AppHandle, id: Option<String>,
) -> Result<EndpointStatus, String> {
    let home = agent_home(&app)?;
    match id {
        Some(id) => model_endpoint::remove_model_endpoint_profile(home, id).await,
        None => model_endpoint::remove_model_endpoint(home).await,
    }
}

#[tauri::command]
pub async fn test_model_endpoint(
    app: AppHandle, endpoint: Endpoint, key: Option<String>, endpoint_id: Option<String>,
) -> Result<ProbeReport, String> {
    let home = agent_home(&app)?;
    model_endpoint::test_model_endpoint_profile(endpoint, key, endpoint_id, home).await
}
