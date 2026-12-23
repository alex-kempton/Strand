// Don't open a console window behind the app on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Thin layer that lets the interface call `strand-core`.

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use strand_core::*;
use tauri::ipc::{InvokeBody, Request};
use tauri::State;
use uuid::Uuid;

#[derive(Default)]
struct App {
    project: Option<Project>,
    /// The PDF being imported, until its text is frozen or abandoned.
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

fn folder(path: &str) -> Reply<PathBuf> {
    let path = PathBuf::from(path.trim());
    if path.is_absolute() {
        Ok(path)
    } else {
        Err(failure("Choose a folder, or type its full path."))
    }
}

// `(async)` runs these off the main thread so the window never freezes.

#[tauri::command(async)]
fn create_project(
    app: Shared,
    path: String,
    name: String,
    coder: String,
    share_originals: bool,
) -> Reply<Snapshot> {
    let project = Project::create(&folder(&path)?, &name, &coder, share_originals)?;
    lock(&app).opened(project)
}

#[tauri::command(async)]
fn open_project(app: Shared, path: String) -> Reply<Snapshot> {
    let project = Project::open(&folder(&path)?)?;
    lock(&app).opened(project)
}

#[tauri::command(async)]
fn clone_project(
    app: Shared,
    url: String,
    path: String,
    creds: Option<Credentials>,
) -> Reply<Snapshot> {
    let project = Project::clone_from(&url, &folder(&path)?, creds.as_ref())?;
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

/// Receives the PDF as raw bytes, which is far quicker than JSON.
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
fn history(app: Shared, code: Option<Uuid>) -> Reply<Vec<HistoryEntry>> {
    Ok(lock(&app).project()?.history(code, 300)?)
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

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Mutex::new(App::default()))
        .invoke_handler(tauri::generate_handler![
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
            history,
            connect,
            sync
        ])
        .run(tauri::generate_context!())
        .expect("could not start Strand");
}
