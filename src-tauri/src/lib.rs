//! Thin layer that lets the interface call `strand-core`.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use strand_core::*;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
struct App {
    project: Option<Project>,
    /// The PDF being looked at, until it is added or abandoned.
    pending_pdf: Option<Vec<u8>>,
}

type Shared<'a> = State<'a, Mutex<App>>;

#[derive(Serialize)]
struct Failure {
    message: String,
}

impl From<Error> for Failure {
    fn from(e: Error) -> Self {
        Failure { message: e.to_string() }
    }
}

fn failure(message: &str) -> Failure {
    Failure { message: message.into() }
}

type Reply<T> = std::result::Result<T, Failure>;

fn lock<'a>(app: &'a Shared<'_>) -> MutexGuard<'a, App> {
    app.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl App {
    fn project(&mut self) -> Reply<&mut Project> {
        self.project.as_mut().ok_or_else(|| failure("No project is open."))
    }

    fn opened(&mut self, project: Project) -> Reply<Snapshot> {
        let snapshot = project.snapshot()?;
        self.project = Some(project);
        self.pending_pdf = None;
        Ok(snapshot)
    }

    /// Do something, and show what the project looks like afterwards.
    fn change<T>(&mut self, work: impl FnOnce(&mut Project) -> Result<T>) -> Reply<(T, Snapshot)> {
        let project = self.project()?;
        let result = work(project)?;
        Ok((result, project.snapshot()?))
    }
}

/// An iPad app can't use a folder that OneDrive or Nextcloud keep up to date.
/// Debug builds can try out on a computer what that is like.
fn can_share() -> bool {
    !(cfg!(mobile) || (cfg!(debug_assertions) && std::env::var_os("STRAND_LIKE_IPAD").is_some()))
}

fn data_dir(handle: &AppHandle) -> Reply<PathBuf> {
    handle.path().app_data_dir().map_err(|_| failure("Could not find where to keep projects."))
}

/// Strand keeps projects itself, so that none can end up in a synced folder.
fn projects_dir(handle: &AppHandle) -> Reply<PathBuf> {
    Ok(data_dir(handle)?.join("projects"))
}

fn new_project(handle: &AppHandle) -> Reply<PathBuf> {
    let dir = projects_dir(handle)?;
    std::fs::create_dir_all(&dir).map_err(Error::from)?;
    Ok(dir.join(random_name()))
}

/// Where backups go on iPad: the part of Strand that the Files app shows.
fn backups_dir(handle: &AppHandle) -> Reply<PathBuf> {
    if cfg!(mobile) {
        handle.path().document_dir().map_err(|_| failure("Could not find where to keep backups."))
    } else {
        Ok(data_dir(handle)?.join("backups"))
    }
}

fn full_path(path: &str) -> Reply<PathBuf> {
    let path = PathBuf::from(path.trim());
    if path.is_absolute() {
        Ok(path)
    } else {
        Err(failure("Choose a place, or type its full path."))
    }
}

#[derive(Serialize)]
struct Kept {
    path: String,
    name: String,
    unshared: usize,
    private_memos: usize,
    has_folder: bool,
    /// Only an earlier Strand can open it.
    old: bool,
}

#[derive(Serialize)]
struct Home {
    projects: Vec<Kept>,
    can_share: bool,
    /// Names of backups that can be restored without choosing a file.
    backups: Vec<String>,
}

// `(async)` runs these off the main thread so the window never freezes.

#[tauri::command(async)]
fn home(handle: AppHandle) -> Reply<Home> {
    let mut projects = Vec::new();
    for entry in std::fs::read_dir(projects_dir(&handle)?).into_iter().flatten().flatten() {
        let path = entry.path();
        let shown = path.display().to_string();
        if let Ok(glance) = Project::glance(&path) {
            projects.push(Kept {
                path: shown,
                name: glance.name,
                unshared: glance.unshared,
                private_memos: glance.private_memos,
                has_folder: glance.has_folder,
                old: false,
            });
        } else if let Some(name) = old_project(&path) {
            projects.push(Kept {
                path: shown,
                name,
                unshared: 0,
                private_memos: 0,
                has_folder: false,
                old: true,
            });
        }
    }
    projects.sort_by_key(|k| (k.old, k.name.to_lowercase(), k.path.clone()));
    let mut backups = Vec::new();
    if !can_share() {
        for entry in std::fs::read_dir(backups_dir(&handle)?).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.ends_with(".strandbackup") {
                backups.push(name);
            }
        }
        backups.sort();
    }
    Ok(Home { projects, can_share: can_share(), backups })
}

/// Delete Strand's own copy of a project. Never one from an earlier version.
#[tauri::command(async)]
fn remove_project(handle: AppHandle, path: String) -> Reply<()> {
    let path = Path::new(&path);
    if path.parent() != Some(&projects_dir(&handle)?) || path.file_name().is_none() {
        return Err(failure("That project can't be removed here."));
    }
    Project::glance(path)?;
    // Refuses if another window has it open.
    drop(Project::open(path)?);
    std::fs::remove_dir_all(path).map_err(|e| Error::from(e).into())
}

#[tauri::command(async)]
fn create_project(handle: AppHandle, app: Shared, name: String, coder: String) -> Reply<Snapshot> {
    let project = Project::create(&new_project(&handle)?, &name, &coder)?;
    lock(&app).opened(project)
}

#[tauri::command(async)]
fn open_project(app: Shared, path: String) -> Reply<Snapshot> {
    // It may be this very project that is still open.
    close_project(app.clone());
    let project = Project::open(&full_path(&path)?)?;
    lock(&app).opened(project)
}

#[tauri::command(async)]
fn join_project(handle: AppHandle, app: Shared, folder: String) -> Reply<Snapshot> {
    let folder = full_path(&folder)?;
    let project = Project::join(&folder.to_string_lossy(), &new_project(&handle)?)?;
    lock(&app).opened(project)
}

#[tauri::command(async)]
fn restore_backup(handle: AppHandle, app: Shared, path: String) -> Reply<Snapshot> {
    let file = if can_share() {
        full_path(&path)?
    } else {
        // Only a name from the list.
        let name = Path::new(&path).file_name().ok_or_else(|| failure("Choose a backup."))?;
        backups_dir(&handle)?.join(name)
    };
    let project = Project::restore(&file, &new_project(&handle)?)?;
    lock(&app).opened(project)
}

/// Returns where the backup went.
#[tauri::command(async)]
fn back_up(handle: AppHandle, app: Shared, path: Option<String>) -> Reply<String> {
    let mut app = lock(&app);
    let project = app.project()?;
    let target = match path {
        Some(path) if can_share() => full_path(&path)?,
        _ => {
            let dir = backups_dir(&handle)?;
            std::fs::create_dir_all(&dir).map_err(Error::from)?;
            let name: String = project
                .state()
                .name
                .chars()
                .map(|c| if c.is_alphanumeric() { c } else { ' ' })
                .take(60)
                .collect();
            // Never over an earlier backup.
            (1..)
                .map(|n| dir.join(format!("{} {n}.strandbackup", name.trim())))
                .find(|p| !p.exists())
                .expect("some number is free")
        }
    };
    project.back_up(&target)?;
    Ok(target.file_name().unwrap_or_default().to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn close_project(app: Shared) {
    *lock(&app) = App::default();
}

#[tauri::command(async)]
fn join_as_new(app: Shared, name: String) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.join_as_new(&name))?.1)
}

#[tauri::command(async)]
fn join_as_existing(app: Shared, id: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.join_as_existing(id))?.1)
}

#[tauri::command(async)]
fn source_text(app: Shared, id: Id) -> Reply<String> {
    Ok(lock(&app).project()?.source_text(id)?)
}

/// PDFs go to and from the interface as raw bytes, which is far quicker than JSON.
#[tauri::command(async)]
fn source_pdf(app: Shared, id: Id) -> Reply<Response> {
    Ok(Response::new(lock(&app).project()?.source_pdf(id)?))
}

#[tauri::command(async)]
fn hold_pdf(app: Shared, request: Request) -> Reply<()> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(failure("Expected a file."));
    };
    lock(&app).pending_pdf = Some(bytes.clone());
    Ok(())
}

#[tauri::command(async)]
fn add_source(app: Shared, source: NewSource) -> Reply<(Id, Snapshot)> {
    let mut app = lock(&app);
    let Some(pdf) = app.pending_pdf.take() else {
        return Err(failure("Choose a PDF first."));
    };
    let added = app.change(|p| p.add_source(source, &pdf));
    if added.is_err() {
        app.pending_pdf = Some(pdf);
    }
    added
}

#[tauri::command(async)]
fn remove_source(app: Shared, id: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.remove_source(id))?.1)
}

#[tauri::command(async)]
fn add_code(app: Shared, name: String, colour: String, parent: Option<Id>) -> Reply<(Id, Snapshot)> {
    lock(&app).change(|p| p.add_code(&name, &colour, parent))
}

#[tauri::command(async)]
fn update_code(app: Shared, id: Id, edit: CodeEdit, before: CodeEdit, heads: Heads) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.update_code(id, edit, &before, &heads))?.1)
}

#[tauri::command(async)]
fn delete_code(app: Shared, id: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.delete_code(id))?.1)
}

/// Keep a code, memo or explanation that a colleague deleted.
#[tauri::command(async)]
fn keep(app: Shared, id: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.keep(id))?.1)
}

#[tauri::command(async)]
fn decide(app: Shared, item: Id, field: Field, seen: Vec<Id>, value: serde_json::Value) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.decide(item, field, &seen, value))?.1)
}

#[tauri::command(async)]
fn add_coding(app: Shared, source: Id, code: Id, start: usize, end: usize, quote: String) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.add_coding(source, code, start, end, &quote))?.1)
}

#[tauri::command(async)]
fn remove_coding(app: Shared, id: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.remove_coding(id))?.1)
}

#[tauri::command(async)]
fn add_reading(
    app: Shared,
    source: Id,
    start: usize,
    end: usize,
    quote: String,
    text: String,
) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.add_reading(source, start, end, &quote, &text))?.1)
}

#[tauri::command(async)]
fn remove_reading(app: Shared, id: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.remove_reading(id))?.1)
}

#[tauri::command(async)]
fn add_explanation(app: Shared, statement: String, rival_of: Option<Id>) -> Reply<(Id, Snapshot)> {
    lock(&app).change(|p| p.add_explanation(&statement, rival_of))
}

#[tauri::command(async)]
fn update_explanation(
    app: Shared,
    id: Id,
    edit: ExplanationEdit,
    before: ExplanationEdit,
    heads: Heads,
) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.update_explanation(id, edit, &before, &heads))?.1)
}

#[tauri::command(async)]
fn delete_explanation(app: Shared, id: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.delete_explanation(id))?.1)
}

#[tauri::command(async)]
fn add_rival(app: Shared, one: Id, other: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.add_rival(one, other))?.1)
}

#[tauri::command(async)]
fn remove_rival(app: Shared, id: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.remove_rival(id))?.1)
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn add_evidence(
    app: Shared,
    explanation: Id,
    source: Id,
    start: usize,
    end: usize,
    quote: String,
    bearing: Bearing,
    why: String,
) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.add_evidence(explanation, source, start, end, &quote, bearing, &why))?.1)
}

#[tauri::command(async)]
fn remove_evidence(app: Shared, id: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.remove_evidence(id))?.1)
}

#[tauri::command(async)]
fn add_puzzle(
    app: Shared,
    source: Id,
    start: usize,
    end: usize,
    quote: String,
    text: String,
) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.add_puzzle(source, start, end, &quote, &text))?.1)
}

#[tauri::command(async)]
fn answer_puzzle(app: Shared, id: Id, answer: Option<String>, heads: Heads) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.answer_puzzle(id, answer.as_deref(), &heads))?.1)
}

#[tauri::command(async)]
fn remove_puzzle(app: Shared, id: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.remove_puzzle(id))?.1)
}

#[tauri::command(async)]
fn add_memo(app: Shared, title: String, text: String) -> Reply<(Id, Snapshot)> {
    lock(&app).change(|p| p.add_memo(&title, &text, false))
}

#[tauri::command(async)]
fn update_memo(
    app: Shared,
    id: Id,
    title: String,
    text: String,
    before: MemoBefore,
) -> Reply<(Heads, Snapshot)> {
    lock(&app).change(|p| p.update_memo(id, &title, &text, &before))
}

#[tauri::command(async)]
fn set_private(app: Shared, id: Id, private: bool) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.set_private(id, private))?.1)
}

#[tauri::command(async)]
fn delete_memo(app: Shared, id: Id) -> Reply<Snapshot> {
    Ok(lock(&app).change(|p| p.delete_memo(id))?.1)
}

#[tauri::command(async)]
fn history(app: Shared, item: Option<Id>) -> Reply<Vec<HistoryEntry>> {
    Ok(lock(&app).project()?.history(item, 300)?)
}

#[tauri::command(async)]
fn connect(app: Shared, folder: String) -> Reply<Snapshot> {
    if !can_share() {
        return Err(failure("Sharing isn't possible on iPad yet."));
    }
    Ok(lock(&app).change(|p| p.connect(&folder))?.1)
}

#[tauri::command(async)]
fn share(app: Shared, note: String) -> Reply<(usize, Snapshot)> {
    lock(&app).change(|p| p.share(&note))
}

#[tauri::command(async)]
fn share_again(app: Shared) -> Reply<(usize, Snapshot)> {
    lock(&app).change(|p| p.share_again())
}

/// Look for colleagues' work. `None` if nothing changed.
#[tauri::command(async)]
fn receive(app: Shared) -> Reply<Option<Snapshot>> {
    let search = match lock(&app).project.as_ref() {
        Some(project) => project.search()?,
        None => None,
    };
    let Some(search) = search else { return Ok(None) };
    // Files may first have to be downloaded, so others can go on meanwhile.
    let found = search.run();
    let mut app = lock(&app);
    let Some(project) = app.project.as_mut() else { return Ok(None) };
    Ok(if project.take_in(found)? { Some(project.snapshot()?) } else { None })
}

/// On a Mac, Quit ends the app without asking windows whether they can close.
/// This makes it close the window instead, which reminds of unshared changes.
#[cfg(desktop)]
fn menu(handle: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};
    let menu = Menu::default(handle)?;
    if let Some(MenuItemKind::Submenu(first)) = menu.items()?.into_iter().next() {
        let count = first.items()?.len();
        if count > 0 {
            first.remove_at(count - 1)?;
            first.append(&MenuItem::with_id(handle, "quit", "Quit Strand", true, Some("CmdOrCtrl+Q"))?)?;
        }
    }
    Ok(menu)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = if cfg!(target_os = "macos") {
        builder.menu(menu).on_menu_event(|handle, event| {
            if event.id().as_ref() == "quit" {
                match handle.get_webview_window("main") {
                    Some(window) => drop(window.close()),
                    None => handle.exit(0),
                }
            }
        })
    } else {
        builder
    };
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(Mutex::new(App::default()))
        .invoke_handler(tauri::generate_handler![
            home,
            remove_project,
            create_project,
            open_project,
            join_project,
            restore_backup,
            back_up,
            close_project,
            join_as_new,
            join_as_existing,
            source_text,
            source_pdf,
            hold_pdf,
            add_source,
            remove_source,
            add_code,
            update_code,
            delete_code,
            keep,
            decide,
            add_coding,
            remove_coding,
            add_reading,
            remove_reading,
            add_explanation,
            update_explanation,
            delete_explanation,
            add_rival,
            remove_rival,
            add_evidence,
            remove_evidence,
            add_puzzle,
            answer_puzzle,
            remove_puzzle,
            add_memo,
            update_memo,
            set_private,
            delete_memo,
            history,
            connect,
            share,
            share_again,
            receive
        ])
        .run(tauri::generate_context!())
        .expect("could not start Strand");
}
