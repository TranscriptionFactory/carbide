use crate::app::menu::{
    MenuAccelerators, MenuKeys, NativeRole, PlannedItem, PlannedSubmenu, QUIT_MENU_ID,
};
use std::collections::BTreeMap;

fn accelerators() -> MenuAccelerators {
    [
        ("tab.close", "CmdOrCtrl+W"),
        ("document.export_pdf", "CmdOrCtrl+Shift+E"),
        ("ui.open_vault_dashboard", "CmdOrCtrl+Shift+D"),
    ]
    .map(|(id, key)| (id.to_string(), key.to_string()))
    .into()
}

fn items(menu: &[PlannedSubmenu]) -> impl Iterator<Item = &PlannedItem> {
    menu.iter().flat_map(|submenu| &submenu.items)
}

fn custom_accelerators(menu: &[PlannedSubmenu]) -> BTreeMap<&str, &str> {
    items(menu)
        .filter_map(|item| match item {
            PlannedItem::Custom {
                id,
                accelerator: Some(accelerator),
                ..
            } => Some((id.as_str(), accelerator.as_str())),
            _ => None,
        })
        .collect()
}

fn native_roles_with_keys(menu: &[PlannedSubmenu]) -> Vec<NativeRole> {
    items(menu)
        .filter_map(|item| match item {
            PlannedItem::Native(role) if role.has_fixed_accelerator() => Some(*role),
            _ => None,
        })
        .collect()
}

fn assert_no_accelerators(keys: &MenuKeys) {
    let menu = keys.menu();
    assert_eq!(custom_accelerators(&menu), BTreeMap::new());
    assert_eq!(native_roles_with_keys(&menu), vec![]);
}

fn assert_all_accelerators(keys: &MenuKeys) {
    let menu = keys.menu();
    assert_eq!(
        custom_accelerators(&menu),
        BTreeMap::from([
            (QUIT_MENU_ID, "CmdOrCtrl+Q"),
            ("tab.close", "CmdOrCtrl+W"),
            ("document.export_pdf", "CmdOrCtrl+Shift+E"),
            ("ui.open_vault_dashboard", "CmdOrCtrl+Shift+D"),
        ])
    );
    assert!(native_roles_with_keys(&menu).contains(&NativeRole::CloseWindow));
}

#[test]
fn the_menu_has_no_accelerator_while_a_window_records_and_all_after_it() {
    let mut keys = MenuKeys::default();
    keys.update("main", accelerators(), false);
    let before = keys.menu();
    assert_all_accelerators(&keys);

    keys.update("main", accelerators(), true);
    assert_no_accelerators(&keys);

    keys.update("main", accelerators(), false);
    assert_all_accelerators(&keys);
    assert_eq!(keys.menu(), before);
}

#[test]
fn each_action_and_quit_stay_in_the_menu_while_a_window_records() {
    let ids = |keys: &MenuKeys| -> Vec<String> {
        items(&keys.menu())
            .filter_map(|item| match item {
                PlannedItem::Custom { id, .. } => Some(id.clone()),
                _ => None,
            })
            .collect()
    };
    let mut keys = MenuKeys::default();
    let before = ids(&keys);
    keys.update("main", accelerators(), true);
    assert_eq!(ids(&keys), before);
    assert!(before.iter().any(|id| id == QUIT_MENU_ID));
}

#[test]
fn a_window_that_closes_while_it_records_gives_the_accelerators_back() {
    let mut keys = MenuKeys::default();
    keys.update("second", accelerators(), true);

    assert!(!keys.release_window("main"));
    assert_no_accelerators(&keys);

    assert!(keys.release_window("second"));
    assert_all_accelerators(&keys);
}

#[test]
fn a_sync_from_a_different_window_does_not_end_a_recording() {
    let mut keys = MenuKeys::default();
    keys.update("main", MenuAccelerators::new(), true);

    keys.update("second", accelerators(), false);
    assert_no_accelerators(&keys);

    keys.update("main", accelerators(), false);
    assert_all_accelerators(&keys);
}
