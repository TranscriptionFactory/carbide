use serde::Deserialize;
use std::collections::HashMap;
use tauri::menu::{
    Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder,
};
use tauri::{AppHandle, Emitter, Manager, Wry};

pub const QUIT_MENU_ID: &str = "app.quit";
const QUIT_ACCELERATOR: &str = "CmdOrCtrl+Q";
const MENU_ACTION_EVENT: &str = "menu-action";
const MAIN_WINDOW_LABEL: &str = "main";

// The frontend reads the same file: it is the only definition of the menu's
// labels, placement and action ids. Accelerators are absent from it because
// they come from the frontend's effective hotkey bindings.
const APP_MENU_JSON: &str =
    include_str!("../../../src/lib/features/hotkey/domain/app_menu.json");

pub type MenuAccelerators = HashMap<String, String>;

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

fn append_item<'m>(
    app: &'m AppHandle,
    submenu: SubmenuBuilder<'m, Wry, AppHandle>,
    item: &MenuItemSpec,
    accelerators: &MenuAccelerators,
) -> tauri::Result<SubmenuBuilder<'m, Wry, AppHandle>> {
    match item {
        MenuItemSpec::Separator => Ok(submenu.separator()),
        // Not PredefinedMenuItem::quit: that terminates natively, skipping the
        // ExitRequested guard that protects unsaved changes.
        MenuItemSpec::Native {
            role: NativeRole::Quit,
        } => {
            let quit = MenuItemBuilder::new("Quit Carbide")
                .id(QUIT_MENU_ID)
                .accelerator(QUIT_ACCELERATOR)
                .build(app)?;
            Ok(submenu.item(&quit))
        }
        MenuItemSpec::Native { role } => Ok(submenu.item(&native_item(app, *role)?)),
        MenuItemSpec::Action { id, label } => {
            let mut builder = MenuItemBuilder::new(label).id(id.as_str());
            if let Some(accelerator) = accelerators.get(id) {
                builder = builder.accelerator(accelerator);
            }
            Ok(submenu.item(&builder.build(app)?))
        }
    }
}

pub fn build_menu(app: &AppHandle, accelerators: &MenuAccelerators) -> tauri::Result<Menu<Wry>> {
    let mut menu = MenuBuilder::new(app);
    for submenu_spec in app_menu_spec() {
        let mut submenu = SubmenuBuilder::new(app, &submenu_spec.label);
        for item in &submenu_spec.items {
            submenu = append_item(app, submenu, item, accelerators)?;
        }
        menu = menu.item(&submenu.build()?);
    }
    menu.build()
}

pub fn install_menu(app: &AppHandle, accelerators: &MenuAccelerators) -> tauri::Result<()> {
    app.set_menu(build_menu(app, accelerators)?)?;
    Ok(())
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
    app: AppHandle,
    accelerators: MenuAccelerators,
) -> Result<(), String> {
    install_menu(&app, &accelerators).map_err(|e| format!("set_menu_accelerators: {e}"))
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
