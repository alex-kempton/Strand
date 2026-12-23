//! Thin layer that lets the interface call `strand-core`.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use strand_core::*;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

#[derive(Default)]
struct App {
    project: Option<Project>,
    /// The file being imported, until its text is frozen or abandoned.
    pending_original: Option<Vec<u8>>,
    /// Sign-in details, kept in memory only.
    creds: Option<Credentials>,
}

type Shared<'a> = State<'a, Mutex<App>>;

#[derive(Serialize)]
struct Failure {
    kind: &'static str,
    message: String,
}

impl From<Error> for Failure {
    fn from(e: Error) -> Self {
        let kind = if matches!(e, Error::AuthRequired) { "auth" } else { "error" };
        Failure { kind, message: e.to_string() }
    }
}

fn failure(message: &str) -> Failure {
    Failure { kind: "error", message: message.into() }
}

type Reply<T> = std::result::Result<T, Failure>;

fn lock<'a>(app: &'a Shared<'_>) -> MutexGuard<'a, App> {
    app.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl App {
    fn project(&self) -> Reply<&Project> {
        self.project.as_ref().ok_or_else(|| failure("No project is open."))
    }

    fn opened(&mut self, project: Project) -> Reply<Snapshot> {
        let snapshot = project.snapshot()?;
        self.project = Some(project);
        self.pending_original = None;
        // Sign-in details belong to one project's server.
        self.creds = None;
        Ok(snapshot)
    }
}

/// iPad apps can't let people choose folders freely, so there Strand keeps the
/// projects itself. Debug builds can try this out on a computer too.
fn keeps_projects() -> bool {
    cfg!(mobile)
        || (cfg!(debug_assertions) && std::env::var_os("STRAND_KEEPS_PROJECTS").is_some())
}

fn projects_dir(handle: &AppHandle) -> Reply<PathBuf> {
    match handle.path().app_data_dir() {
        Ok(dir) => Ok(dir.join("projects")),
        Err(_) => Err(failure("Could not find where to keep projects.")),
    }
}

/// Where to put a new project.
fn new_folder(handle: &AppHandle, path: &str) -> Reply<PathBuf> {
    if keeps_projects() {
        return Ok(projects_dir(handle)?.join(Uuid::new_v4().to_string()));
    }
    chosen_folder(path)
}

fn chosen_folder(path: &str) -> Reply<PathBuf> {
    let path = PathBuf::from(path.trim());
    if path.is_absolute() {
        Ok(path)
    } else {
        Err(failure("Choose a folder, or type its full path."))
    }
}

#[derive(Serialize)]
struct Kept {
    path: String,
    name: String,
    /// Work here that exists nowhere else.
    unshared: bool,
}

// `(async)` runs these off the main thread so the window never freezes.

/// The projects Strand keeps itself, or `None` where people choose folders.
#[tauri::command(async)]
fn kept_projects(handle: AppHandle) -> Reply<Option<Vec<Kept>>> {
    if !keeps_projects() {
        return Ok(None);
    }
    let mut kept = Vec::new();
    let Ok(entries) = std::fs::read_dir(projects_dir(&handle)?) else {
        return Ok(Some(kept));
    };
    for entry in entries.flatten() {
        let Ok(project) = Project::open(&entry.path()) else { continue };
        kept.push(Kept {
            path: entry.path().display().to_string(),
            name: project.info()?.name,
            unshared: project.has_unshared_work()?,
        });
    }
    kept.sort_by_key(|k| k.name.to_lowercase());
    Ok(Some(kept))
}

/// Delete Strand's own copy of a project. Never touches folders people chose.
#[tauri::command(async)]
fn remove_kept_project(handle: AppHandle, path: String) -> Reply<()> {
    let path = Path::new(&path);
    let is_ours = keeps_projects()
        && path.parent() == Some(&projects_dir(&handle)?)
        && path.file_name().is_some_and(|n| Uuid::parse_str(&n.to_string_lossy()).is_ok());
    if !is_ours {
        return Err(failure("That project can't be removed here."));
    }
    std::fs::remove_dir_all(path).map_err(|e| Error::from(e).into())
}

#[tauri::command(async)]
fn create_project(
    handle: AppHandle,
    app: Shared,
    path: String,
    name: String,
    coder: String,
) -> Reply<Snapshot> {
    let project = Project::create(&new_folder(&handle, &path)?, &name, &coder)?;
    lock(&app).opened(project)
}

#[tauri::command(async)]
fn open_project(app: Shared, path: String) -> Reply<Snapshot> {
    let project = Project::open(&chosen_folder(&path)?)?;
    lock(&app).opened(project)
}

#[tauri::command(async)]
fn clone_project(
    handle: AppHandle,
    app: Shared,
    url: String,
    path: String,
    creds: Option<Credentials>,
) -> Reply<Snapshot> {
    let project = Project::clone_from(&url, &new_folder(&handle, &path)?, creds.as_ref())?;
    let mut app = lock(&app);
    let snapshot = app.opened(project)?;
    app.creds = creds;
    Ok(snapshot)
}

#[tauri::command(async)]
fn close_project(app: Shared) {
    *lock(&app) = App::default();
}

#[tauri::command(async)]
fn join_as_new(app: Shared, name: String) -> Reply<Snapshot> {
    let app = lock(&app);
    app.project()?.join_as_new(&name)?;
    Ok(app.project()?.snapshot()?)
}

#[tauri::command(async)]
fn join_as_existing(app: Shared, id: Uuid) -> Reply<Snapshot> {
    let app = lock(&app);
    app.project()?.join_as_existing(id)?;
    Ok(app.project()?.snapshot()?)
}

#[tauri::command(async)]
fn source_text(app: Shared, id: Uuid) -> Reply<String> {
    Ok(lock(&app).project()?.source_text(id)?)
}

#[tauri::command(async)]
fn restore_sources(app: Shared) -> Reply<()> {
    Ok(lock(&app).project()?.restore_sources()?)
}

/// Receives the original file as raw bytes, which is far quicker than JSON.
#[tauri::command(async)]
fn hold_original(app: Shared, request: Request) -> Reply<()> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(failure("Expected a file."));
    };
    lock(&app).pending_original = Some(bytes.clone());
    Ok(())
}

#[tauri::command(async)]
fn freeze_source(app: Shared, source: NewSource) -> Reply<(Uuid, Snapshot)> {
    let mut app = lock(&app);
    let added = app.project()?.add_source(source, app.pending_original.as_deref())?;
    app.pending_original = None;
    Ok((added.id, app.project()?.snapshot()?))
}

#[tauri::command(async)]
fn add_code(
    app: Shared,
    name: String,
    colour: String,
    parent: Option<Uuid>,
) -> Reply<(Uuid, Snapshot)> {
    let app = lock(&app);
    let code = app.project()?.add_code(&name, &colour, parent)?;
    Ok((code.id, app.project()?.snapshot()?))
}

#[tauri::command(async)]
fn update_code(app: Shared, code: Code) -> Reply<Snapshot> {
    let app = lock(&app);
    app.project()?.update_code(code)?;
    Ok(app.project()?.snapshot()?)
}

#[tauri::command(async)]
fn delete_code(app: Shared, id: Uuid) -> Reply<Snapshot> {
    let app = lock(&app);
    app.project()?.delete_code(id)?;
    Ok(app.project()?.snapshot()?)
}

#[tauri::command(async)]
fn add_coding(
    app: Shared,
    source: Uuid,
    code: Uuid,
    start: usize,
    end: usize,
    quote: String,
) -> Reply<Snapshot> {
    let app = lock(&app);
    app.project()?.add_coding(source, code, start, end, &quote)?;
    Ok(app.project()?.snapshot()?)
}

#[tauri::command(async)]
fn remove_coding(app: Shared, source: Uuid, id: Uuid) -> Reply<Snapshot> {
    let app = lock(&app);
    app.project()?.remove_coding(source, id)?;
    Ok(app.project()?.snapshot()?)
}

#[tauri::command(async)]
fn add_reading(
    app: Shared,
    source: Uuid,
    start: usize,
    end: usize,
    quote: String,
    text: String,
) -> Reply<Snapshot> {
    let app = lock(&app);
    app.project()?.add_reading(source, start, end, &quote, &text)?;
    Ok(app.project()?.snapshot()?)
}

#[tauri::command(async)]
fn remove_reading(app: Shared, source: Uuid, id: Uuid) -> Reply<Snapshot> {
    let app = lock(&app);
    app.project()?.remove_reading(source, id)?;
    Ok(app.project()?.snapshot()?)
}

#[tauri::command(async)]
fn add_memo(app: Shared, title: String, text: String) -> Reply<(Uuid, Snapshot)> {
    let app = lock(&app);
    let memo = app.project()?.add_memo(&title, &text)?;
    Ok((memo.info.id, app.project()?.snapshot()?))
}

#[tauri::command(async)]
fn update_memo(
    app: Shared,
    id: Uuid,
    title: String,
    text: String,
    before: String,
) -> Reply<Snapshot> {
    let app = lock(&app);
    app.project()?.update_memo(id, &title, &text, &before)?;
    Ok(app.project()?.snapshot()?)
}

#[tauri::command(async)]
fn delete_memo(app: Shared, id: Uuid) -> Reply<Snapshot> {
    let app = lock(&app);
    app.project()?.delete_memo(id)?;
    Ok(app.project()?.snapshot()?)
}

#[tauri::command(async)]
fn history(app: Shared, item: Option<Uuid>) -> Reply<Vec<HistoryEntry>> {
    Ok(lock(&app).project()?.history(item, 300)?)
}

#[tauri::command(async)]
fn connect(app: Shared, target: String) -> Reply<Snapshot> {
    let mut app = lock(&app);
    app.project()?.connect(&target)?;
    app.creds = None;
    Ok(app.project()?.snapshot()?)
}

#[tauri::command(async)]
fn sync(
    app: Shared,
    creds: Option<Credentials>,
    resolutions: Vec<Resolution>,
) -> Reply<(SyncOutcome, Snapshot)> {
    let mut app = lock(&app);
    if creds.is_some() {
        app.creds = creds;
    }
    let result = app.project()?.sync(app.creds.as_ref(), &resolutions);
    if matches!(result, Err(Error::AuthRequired)) {
        app.creds = None;
    }
    Ok((result?, app.project()?.snapshot()?))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Mutex::new(App::default()))
        .invoke_handler(tauri::generate_handler![
            kept_projects,
            remove_kept_project,
            create_project,
            open_project,
            clone_project,
            close_project,
            join_as_new,
            join_as_existing,
            source_text,
            restore_sources,
            hold_original,
            freeze_source,
            add_code,
            update_code,
            delete_code,
            add_coding,
            remove_coding,
            add_reading,
            remove_reading,
            add_memo,
            update_memo,
            delete_memo,
            history,
            connect,
            sync
        ])
        .run(tauri::generate_context!())
        .expect("could not start Strand");
}
