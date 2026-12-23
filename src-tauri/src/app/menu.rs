use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use tauri::menu::{
    Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder,
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, Window, WindowEvent, Wry};

pub const QUIT_MENU_ID: &str = "app.quit";
const QUIT_LABEL: &str = "Quit Carbide";
const QUIT_ACCELERATOR: &str = "CmdOrCtrl+Q";
const MENU_ACTION_EVENT: &str = "menu-action";
const MAIN_WINDOW_LABEL: &str = "main";

// The frontend reads the same file: it is the only definition of the menu's
// labels, placement and action ids. Accelerators are absent from it because
// they come from the frontend's effective hotkey bindings.
const APP_MENU_JSON: &str =
    include_str!("../../../src/lib/features/hotkey/domain/app_menu.json");

pub type MenuAccelerators = HashMap<String, String>;

#[derive(Debug, Default)]
pub struct MenuKeys {
    accelerators: MenuAccelerators,
    recording_windows: HashSet<String>,
}

impl MenuKeys {
    pub fn update(&mut self, window: &str, accelerators: MenuAccelerators, recording: bool) {
        self.accelerators = accelerators;
        if recording {
            self.recording_windows.insert(window.to_string());
        } else {
            self.recording_windows.remove(window);
        }
    }

    pub fn release_window(&mut self, window: &str) -> bool {
        self.recording_windows.remove(window)
    }

    fn active(&self) -> Option<&MenuAccelerators> {
        self.recording_windows
            .is_empty()
            .then_some(&self.accelerators)
    }

    pub fn menu(&self) -> Vec<PlannedSubmenu> {
        plan_menu(app_menu_spec(), self.active())
    }
}

#[derive(Default)]
pub struct MenuState(Mutex<MenuKeys>);

impl MenuState {
    fn with_keys<T>(&self, f: impl FnOnce(&mut MenuKeys) -> T) -> T {
        f(&mut self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeRole {
    About,
    Hide,
    HideOthers,
    ShowAll,
    Quit,
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
    Minimize,
    Maximize,
    CloseWindow,
}

impl NativeRole {
    // muda gives these roles a fixed accelerator that cannot be removed.
    pub fn has_fixed_accelerator(self) -> bool {
        match self {
            NativeRole::About | NativeRole::ShowAll | NativeRole::Maximize => false,
            NativeRole::Hide
            | NativeRole::HideOthers
            | NativeRole::Quit
            | NativeRole::Undo
            | NativeRole::Redo
            | NativeRole::Cut
            | NativeRole::Copy
            | NativeRole::Paste
            | NativeRole::SelectAll
            | NativeRole::Minimize
            | NativeRole::CloseWindow => true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum MenuItemSpec {
    Action { id: String, label: String },
    Separator,
    Native { role: NativeRole },
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SubmenuSpec {
    pub label: String,
    pub items: Vec<MenuItemSpec>,
}

pub fn app_menu_spec() -> Vec<SubmenuSpec> {
    serde_json::from_str(APP_MENU_JSON).expect("app_menu.json must match the menu schema")
}

fn native_item(app: &AppHandle, role: NativeRole) -> tauri::Result<PredefinedMenuItem<Wry>> {
    match role {
        NativeRole::About => PredefinedMenuItem::about(app, None, None),
        NativeRole::Hide => PredefinedMenuItem::hide(app, None),
        NativeRole::HideOthers => PredefinedMenuItem::hide_others(app, None),
        NativeRole::ShowAll => PredefinedMenuItem::show_all(app, None),
        NativeRole::Undo => PredefinedMenuItem::undo(app, None),
        NativeRole::Redo => PredefinedMenuItem::redo(app, None),
        NativeRole::Cut => PredefinedMenuItem::cut(app, None),
        NativeRole::Copy => PredefinedMenuItem::copy(app, None),
        NativeRole::Paste => PredefinedMenuItem::paste(app, None),
        NativeRole::SelectAll => PredefinedMenuItem::select_all(app, None),
        NativeRole::Minimize => PredefinedMenuItem::minimize(app, None),
        NativeRole::Maximize => PredefinedMenuItem::maximize(app, None),
        NativeRole::CloseWindow => PredefinedMenuItem::close_window(app, None),
        NativeRole::Quit => unreachable!("quit is built as a custom item"),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlannedItem {
    Separator,
    Native(NativeRole),
    Custom {
        id: String,
        label: String,
        accelerator: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlannedSubmenu {
    pub label: String,
    pub items: Vec<PlannedItem>,
}

fn plan_item(item: MenuItemSpec, keys: Option<&MenuAccelerators>) -> Option<PlannedItem> {
    match item {
        MenuItemSpec::Separator => Some(PlannedItem::Separator),
        // Not PredefinedMenuItem::quit: that terminates natively, skipping the
        // ExitRequested guard that protects unsaved changes.
        MenuItemSpec::Native {
            role: NativeRole::Quit,
        } => Some(PlannedItem::Custom {
            id: QUIT_MENU_ID.to_string(),
            label: QUIT_LABEL.to_string(),
            accelerator: keys.map(|_| QUIT_ACCELERATOR.to_string()),
        }),
        MenuItemSpec::Native { role } => {
            (keys.is_some() || !role.has_fixed_accelerator()).then_some(PlannedItem::Native(role))
        }
        MenuItemSpec::Action { id, label } => Some(PlannedItem::Custom {
            accelerator: keys.and_then(|keys| keys.get(&id).cloned()),
            id,
            label,
        }),
    }
}

// Without keys the plan holds no accelerator at all, so the webview gets each
// key combination.
fn plan_menu(spec: Vec<SubmenuSpec>, keys: Option<&MenuAccelerators>) -> Vec<PlannedSubmenu> {
    spec.into_iter()
        .map(|submenu| PlannedSubmenu {
            label: submenu.label,
            items: submenu
                .items
                .into_iter()
                .filter_map(|item| plan_item(item, keys))
                .collect(),
        })
        .collect()
}

fn append_item<'m>(
    app: &'m AppHandle,
    submenu: SubmenuBuilder<'m, Wry, AppHandle>,
    item: &PlannedItem,
) -> tauri::Result<SubmenuBuilder<'m, Wry, AppHandle>> {
    match item {
        PlannedItem::Separator => Ok(submenu.separator()),
        PlannedItem::Native(role) => Ok(submenu.item(&native_item(app, *role)?)),
        PlannedItem::Custom {
            id,
            label,
            accelerator,
        } => {
            let mut builder = MenuItemBuilder::new(label).id(id.as_str());
            if let Some(accelerator) = accelerator {
                builder = builder.accelerator(accelerator);
            }
            Ok(submenu.item(&builder.build(app)?))
        }
    }
}

fn build_menu(app: &AppHandle, plan: &[PlannedSubmenu]) -> tauri::Result<Menu<Wry>> {
    let mut menu = MenuBuilder::new(app);
    for planned in plan {
        let mut submenu = SubmenuBuilder::new(app, &planned.label);
        for item in &planned.items {
            submenu = append_item(app, submenu, item)?;
        }
        menu = menu.item(&submenu.build()?);
    }
    menu.build()
}

pub fn install_menu(app: &AppHandle) -> tauri::Result<()> {
    let plan = app.state::<MenuState>().with_keys(|keys| keys.menu());
    app.set_menu(build_menu(app, &plan)?)?;
    Ok(())
}

// The main thread reads the state when it installs the menu, so the last
// install always shows the newest state, whatever the order of the callers.
async fn reinstall_menu(app: AppHandle) -> Result<(), String> {
    let (done, installed) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = done.send(install_menu(&handle));
    })
    .map_err(|e| format!("reinstall_menu: {e}"))?;
    installed
        .await
        .map_err(|e| format!("reinstall_menu: {e}"))?
        .map_err(|e| format!("reinstall_menu: {e}"))
}

// A window that closes with its recorder open cannot report the close itself.
pub fn handle_window_event(window: &Window, event: &WindowEvent) {
    if !matches!(event, WindowEvent::Destroyed) {
        return;
    }
    let app = window.app_handle();
    let was_recording = app
        .state::<MenuState>()
        .with_keys(|keys| keys.release_window(window.label()));
    if !was_recording {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = reinstall_menu(app).await {
            log::error!("Restore menu accelerators failed: {error}");
        }
    });
}

fn menu_event_target(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|window| window.is_focused().unwrap_or(false))
        .cloned()
        .or_else(|| windows.get(MAIN_WINDOW_LABEL).cloned())
}

pub fn handle_menu_event(app: &AppHandle, id: &str) {
    if id == QUIT_MENU_ID {
        app.exit(0);
        return;
    }
    if let Some(window) = menu_event_target(app) {
        let _ = window.emit_to(window.label(), MENU_ACTION_EVENT, id);
    }
}

#[tauri::command]
#[specta::specta]
pub async fn set_menu_accelerators(
    window: WebviewWindow,
    state: State<'_, MenuState>,
    accelerators: MenuAccelerators,
    recording: bool,
) -> Result<(), String> {
    state.with_keys(|keys| keys.update(window.label(), accelerators, recording));
    reinstall_menu(window.app_handle().clone()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn action_ids(spec: &[SubmenuSpec]) -> Vec<String> {
        spec.iter()
            .flat_map(|submenu| &submenu.items)
            .filter_map(|item| match item {
                MenuItemSpec::Action { id, .. } => Some(id.clone()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn app_menu_json_matches_the_schema() {
        let spec = app_menu_spec();
        assert!(spec.iter().all(|submenu| !submenu.items.is_empty()));
    }

    #[test]
    fn action_ids_are_unique_and_never_shadow_quit() {
        let ids = action_ids(&app_menu_spec());
        let unique: HashSet<&String> = ids.iter().collect();
        assert_eq!(unique.len(), ids.len(), "duplicate menu action id");
        assert!(!ids.iter().any(|id| id == QUIT_MENU_ID));
    }

    #[test]
    fn quit_appears_exactly_once() {
        let quit_count = app_menu_spec()
            .iter()
            .flat_map(|submenu| &submenu.items)
            .filter(|item| {
                matches!(
                    item,
                    MenuItemSpec::Native {
                        role: NativeRole::Quit
                    }
                )
            })
            .count();
        assert_eq!(quit_count, 1);
    }
}
