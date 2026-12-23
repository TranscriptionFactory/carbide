use crate::features::tasks::types::{
    FilterExpr, Task, TaskFilter, TaskQuery, TaskSort, TaskStatus,
};
use crate::shared::io_utils;
use crate::shared::note_lock::lock_note;
use lazy_static::lazy_static;
use regex::Regex;
use rusqlite::{params, Connection};
use std::path::Path;

lazy_static! {
    static ref TASK_REGEX: Regex = Regex::new(r"(?m)^(\s*)[-*+]\s+\[(.)\]\s+(.*)$").unwrap();
    static ref DUE_DATE_REGEX: Regex =
        Regex::new(r"📅\s*(\d{4}-\d{2}-\d{2})|due:\s*(\d{4}-\d{2}-\d{2})|@(\d{4}-\d{2}-\d{2})")
            .unwrap();
}

pub fn extract_tasks(path: &str, markdown: &str) -> Vec<Task> {
    let mut tasks = Vec::new();
    // Stack of (heading depth, heading text). The current task's section is the
    // slash-joined ancestry, so `section LIKE 'A/%' OR section = 'A'` finds
    // tasks under any descendant of A.
    let mut heading_stack: Vec<(usize, String)> = Vec::new();

    for (index, line) in markdown.lines().enumerate() {
        let line_number = index + 1;

        if let Some(depth) = heading_depth(line) {
            let text = line.trim_start_matches('#').trim().to_string();
            while heading_stack
                .last()
                .map(|(d, _)| *d >= depth)
                .unwrap_or(false)
            {
                heading_stack.pop();
            }
            heading_stack.push((depth, text));
            continue;
        }

        if let Some(caps) = TASK_REGEX.captures(line) {
            let status_char = caps.get(2).map(|m: regex::Match| m.as_str()).unwrap_or(" ");
            let status = match status_char {
                "x" | "X" => TaskStatus::Done,
                "/" | "-" => TaskStatus::Doing,
                _ => TaskStatus::Todo,
            };
            let text = caps.get(3).map(|m: regex::Match| m.as_str()).unwrap_or("");

            let due_date = DUE_DATE_REGEX
                .captures(text)
                .and_then(|c: regex::Captures| {
                    c.get(1)
                        .or(c.get(2))
                        .or(c.get(3))
                        .map(|m: regex::Match| m.as_str().to_string())
                });

            let section = if heading_stack.is_empty() {
                None
            } else {
                Some(
                    heading_stack
                        .iter()
                        .map(|(_, t)| t.as_str())
                        .collect::<Vec<_>>()
                        .join("/"),
                )
            };

            tasks.push(Task {
                id: format!("{}:{}", path, line_number),
                path: path.to_string(),
                text: text.to_string(),
                status,
                due_date,
                line_number,
                section,
            });
        }
    }

    tasks
}

fn heading_depth(line: &str) -> Option<usize> {
    let bytes = line.as_bytes();
    let mut depth = 0;
    while depth < bytes.len() && bytes[depth] == b'#' {
        depth += 1;
    }
    if depth == 0 || depth > 6 {
        return None;
    }
    // ATX heading requires whitespace or end-of-line after the hashes.
    match bytes.get(depth) {
        None => Some(depth),
        Some(b' ') | Some(b'\t') => Some(depth),
        _ => None,
    }
}

fn task_row(task: &Task) -> (&str, &str, TaskStatus, Option<&str>, usize, Option<&str>) {
    (
        &task.id,
        &task.text,
        task.status,
        task.due_date.as_deref(),
        task.line_number,
        task.section.as_deref(),
    )
}

/// Every caller re-saves a whole file's tasks to change one of them, so ticking
/// a single box would otherwise delete and reinsert every other row in the note.
pub fn save_tasks(conn: &Connection, path: &str, tasks: &[Task]) -> Result<(), String> {
    let stored = get_tasks_for_path(conn, path)?;
    if stored.iter().map(task_row).eq(tasks.iter().map(task_row)) {
        return Ok(());
    }

    conn.execute("DELETE FROM tasks WHERE path = ?1", params![path])
        .map_err(|e| e.to_string())?;

    for task in tasks {
        let status_str = match task.status {
            TaskStatus::Todo => "todo",
            TaskStatus::Doing => "doing",
            TaskStatus::Done => "done",
        };

        conn.execute(
            "INSERT INTO tasks (id, path, text, status, due_date, line_number, section) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                task.id,
                task.path,
                task.text,
                status_str,
                task.due_date,
                task.line_number,
                task.section
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

pub fn get_tasks_for_path(conn: &Connection, path: &str) -> Result<Vec<Task>, String> {
    let mut stmt = conn
        .prepare("SELECT id, path, text, status, due_date, line_number, section FROM tasks WHERE path = ?1 ORDER BY line_number")
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![path], |row| {
            let status_str: String = row.get(3)?;
            let status = match status_str.as_str() {
                "doing" => TaskStatus::Doing,
                "done" => TaskStatus::Done,
                _ => TaskStatus::Todo,
            };

            Ok(Task {
                id: row.get(0)?,
                path: row.get(1)?,
                text: row.get(2)?,
                status,
                due_date: row.get(4)?,
                line_number: row.get(5)?,
                section: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut tasks = Vec::new();
    for row in rows {
        tasks.push(row.map_err(|e| e.to_string())?);
    }
    Ok(tasks)
}

fn build_atom_sql(
    q: &TaskFilter,
    params_vec: &mut Vec<Box<dyn rusqlite::ToSql>>,
) -> Option<String> {
    let col = match q.property.as_str() {
        "status" => "status",
        "due_date" => "due_date",
        "path" => "path",
        "text" => "text",
        "section" => "section",
        _ => return None,
    };

    let resolve_value = |val: &str| -> String {
        match val {
            "__today__" => "date('now', 'localtime')".to_string(),
            "__week_start__" => "date('now', 'localtime', 'weekday 0', '-6 days')".to_string(),
            "__week_end__" => "date('now', 'localtime', 'weekday 0')".to_string(),
            "__last_week_start__" => {
                "date('now', 'localtime', 'weekday 0', '-13 days')".to_string()
            }
            "__last_week_end__" => {
                "date('now', 'localtime', 'weekday 0', '-7 days')".to_string()
            }
            s if s.starts_with("__today_plus_") && s.ends_with("__") => {
                let n = &s[13..s.len() - 2];
                format!("date('now', 'localtime', '+{} days')", n)
            }
            _ => String::new(),
        }
    };

    let sentinel = resolve_value(&q.value);
    if !sentinel.is_empty() {
        let clause = match q.operator.as_str() {
            "eq" => format!("{} = {}", col, sentinel),
            "neq" => format!("{} != {}", col, sentinel),
            "gt" => format!("{} > {}", col, sentinel),
            "lt" => format!("{} < {}", col, sentinel),
            "gte" => format!("{} >= {}", col, sentinel),
            "lte" => format!("{} <= {}", col, sentinel),
            _ => return None,
        };
        return Some(clause);
    }

    let idx = params_vec.len() + 1;
    let clause = match q.operator.as_str() {
        "eq" => {
            params_vec.push(Box::new(q.value.clone()));
            format!("{} = ?{}", col, idx)
        }
        "neq" => {
            params_vec.push(Box::new(q.value.clone()));
            format!("{} != ?{}", col, idx)
        }
        "under" => {
            params_vec.push(Box::new(q.value.clone()));
            params_vec.push(Box::new(format!("{}/%", q.value)));
            format!("({} = ?{} OR {} LIKE ?{})", col, idx, col, idx + 1)
        }
        "contains" => {
            params_vec.push(Box::new(format!("%{}%", q.value)));
            format!("{} LIKE ?{}", col, idx)
        }
        "gt" => {
            params_vec.push(Box::new(q.value.clone()));
            format!("{} > ?{}", col, idx)
        }
        "lt" => {
            params_vec.push(Box::new(q.value.clone()));
            format!("{} < ?{}", col, idx)
        }
        "gte" => {
            params_vec.push(Box::new(q.value.clone()));
            format!("{} >= ?{}", col, idx)
        }
        "lte" => {
            params_vec.push(Box::new(q.value.clone()));
            format!("{} <= ?{}", col, idx)
        }
        "starts_with" => {
            params_vec.push(Box::new(format!("{}%", q.value)));
            format!("{} LIKE ?{}", col, idx)
        }
        _ => return None,
    };
    Some(clause)
}

fn build_filter_sql(
    expr: &FilterExpr,
    params: &mut Vec<Box<dyn rusqlite::ToSql>>,
) -> Option<String> {
    match expr {
        FilterExpr::Atom { filter } => build_atom_sql(filter, params),
        FilterExpr::And { operands } => {
            let parts: Vec<_> = operands
                .iter()
                .filter_map(|e| build_filter_sql(e, params))
                .collect();
            if parts.is_empty() {
                None
            } else {
                Some(format!("({})", parts.join(" AND ")))
            }
        }
        FilterExpr::Or { operands } => {
            let parts: Vec<_> = operands
                .iter()
                .filter_map(|e| build_filter_sql(e, params))
                .collect();
            if parts.is_empty() {
                None
            } else {
                Some(format!("({})", parts.join(" OR ")))
            }
        }
        FilterExpr::Not { operand } => {
            build_filter_sql(operand, params).map(|s| format!("NOT ({})", s))
        }
    }
}

fn build_order_clause(sort: &[TaskSort]) -> String {
    if sort.is_empty() {
        return " ORDER BY path, line_number".to_string();
    }
    let parts: Vec<String> = sort
        .iter()
        .filter_map(|s| {
            let col = match s.property.as_str() {
                "status" => "status",
                "due_date" => "due_date",
                "path" => "path",
                "text" => "text",
                "line_number" => "line_number",
                _ => return None,
            };
            Some(format!(
                "{} {}",
                col,
                if s.descending { "DESC" } else { "ASC" }
            ))
        })
        .collect();
    if parts.is_empty() {
        " ORDER BY path, line_number".to_string()
    } else {
        format!(" ORDER BY {}", parts.join(", "))
    }
}

pub fn query_tasks(conn: &Connection, task_query: TaskQuery) -> Result<Vec<Task>, String> {
    let mut sql =
        "SELECT id, path, text, status, due_date, line_number, section FROM tasks".to_string();
    let mut params_vec: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(ref filter_expr) = task_query.filter {
        if let Some(where_sql) = build_filter_sql(filter_expr, &mut params_vec) {
            sql.push_str(" WHERE ");
            sql.push_str(&where_sql);
        }
    }
    sql.push_str(&build_order_clause(&task_query.sort));
    if task_query.limit > 0 {
        sql.push_str(&format!(
            " LIMIT {} OFFSET {}",
            task_query.limit, task_query.offset
        ));
    }

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(rusqlite::params_from_iter(params_vec.iter()), |row| {
            let status_str: String = row.get(3)?;
            let status = match status_str.as_str() {
                "doing" => TaskStatus::Doing,
                "done" => TaskStatus::Done,
                _ => TaskStatus::Todo,
            };

            Ok(Task {
                id: row.get(0)?,
                path: row.get(1)?,
                text: row.get(2)?,
                status,
                due_date: row.get(4)?,
                line_number: row.get(5)?,
                section: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut tasks = Vec::new();
    for row in rows {
        tasks.push(row.map_err(|e| e.to_string())?);
    }
    Ok(tasks)
}

pub fn add_task_to_file(abs_path: &Path, text: &str) -> Result<(), String> {
    let _lock = lock_note(abs_path);
    let mut content = if abs_path.exists() {
        io_utils::read_file_to_string(abs_path)?
    } else {
        String::new()
    };

    if !content.is_empty() && !content.ends_with('\n') {
        content.push('\n');
    }

    content.push_str(&format!("- [ ] {}\n", text));

    io_utils::atomic_write(abs_path, content.as_bytes())
}

pub fn update_task_state_in_file(
    abs_path: &Path,
    line_number: usize,
    status: TaskStatus,
) -> Result<(), String> {
    let _lock = lock_note(abs_path);
    let content = io_utils::read_file_to_string(abs_path)?;
    let mut lines: Vec<String> = content.lines().map(|s| s.to_string()).collect();

    if line_number == 0 || line_number > lines.len() {
        return Err(format!("Invalid line number: {}", line_number));
    }

    let line = &mut lines[line_number - 1];
    if let Some(caps) = TASK_REGEX.captures(line) {
        let indent = caps.get(1).map(|m: regex::Match| m.as_str()).unwrap_or("");
        let text = caps.get(3).map(|m: regex::Match| m.as_str()).unwrap_or("");

        let status_char = match status {
            TaskStatus::Todo => " ",
            TaskStatus::Doing => "-",
            TaskStatus::Done => "x",
        };

        let original_bullet = line.trim_start().chars().next().unwrap_or('-');
        *line = format!("{}{} [{}] {}", indent, original_bullet, status_char, text);
    } else {
        return Err(format!("Line {} is not a task", line_number));
    }

    let new_content = lines.join("\n");
    let final_content = if content.ends_with('\n') && !new_content.ends_with('\n') {
        format!("{}\n", new_content)
    } else {
        new_content
    };

    io_utils::atomic_write(abs_path, final_content.as_bytes())
}

pub fn update_task_due_date_in_file(
    abs_path: &Path,
    line_number: usize,
    new_due_date: Option<&str>,
) -> Result<(), String> {
    let _lock = lock_note(abs_path);
    let content = io_utils::read_file_to_string(abs_path)?;
    let mut lines: Vec<String> = content.lines().map(|s| s.to_string()).collect();

    if line_number == 0 || line_number > lines.len() {
        return Err(format!("Invalid line number: {}", line_number));
    }

    let line = &mut lines[line_number - 1];
    if TASK_REGEX.captures(line).is_none() {
        return Err(format!("Line {} is not a task", line_number));
    }

    let cleaned = DUE_DATE_REGEX.replace_all(line, "").trim().to_string();

    *line = if let Some(date) = new_due_date {
        format!("{} @{}", cleaned, date)
    } else {
        cleaned
    };

    let new_content = lines.join("\n");
    let final_content = if content.ends_with('\n') && !new_content.ends_with('\n') {
        format!("{}\n", new_content)
    } else {
        new_content
    };

    io_utils::atomic_write(abs_path, final_content.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_tasks() {
        let markdown = r#"
# Project A
- [ ] Task 1
- [x] Task 2 @2023-10-27
- [-] Task 3 in progress
* [ ] Task 4 due: 2023-12-25
+ [ ] Task 5 📅 2024-01-01

## Subproject B
- [ ] Task 6
"#;
        let tasks = extract_tasks("test.md", markdown);
        assert_eq!(tasks.len(), 6);

        assert_eq!(tasks[0].text, "Task 1");
        assert_eq!(tasks[0].status, TaskStatus::Todo);
        assert_eq!(tasks[0].section, Some("Project A".to_string()));

        assert_eq!(tasks[1].text, "Task 2 @2023-10-27");
        assert_eq!(tasks[1].status, TaskStatus::Done);

        assert_eq!(tasks[2].text, "Task 3 in progress");
        assert_eq!(tasks[2].status, TaskStatus::Doing);

        assert_eq!(tasks[4].due_date, Some("2024-01-01".to_string()));

        assert_eq!(tasks[5].text, "Task 6");
        assert_eq!(
            tasks[5].section,
            Some("Project A/Subproject B".to_string()),
            "subheading should be appended to parent for hierarchical scoping"
        );
    }

    #[test]
    fn test_extract_tasks_heading_stack_pops_to_parent() {
        let markdown = r#"
# A
- [ ] In A
## B
- [ ] In A/B
### C
- [ ] In A/B/C
## D
- [ ] In A/D
# E
- [ ] In E
"#;
        let tasks = extract_tasks("test.md", markdown);
        assert_eq!(tasks.len(), 5);
        assert_eq!(tasks[0].section.as_deref(), Some("A"));
        assert_eq!(tasks[1].section.as_deref(), Some("A/B"));
        assert_eq!(tasks[2].section.as_deref(), Some("A/B/C"));
        assert_eq!(tasks[3].section.as_deref(), Some("A/D"));
        assert_eq!(tasks[4].section.as_deref(), Some("E"));
    }

    #[test]
    fn test_build_atom_sql_under_walks_subtree() {
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let expr = make_atom("section", "under", "Project A");
        let sql = build_filter_sql(&expr, &mut params);
        assert_eq!(
            sql,
            Some("(section = ?1 OR section LIKE ?2)".to_string()),
            "under should match exact and descendants under the heading subtree"
        );
        assert_eq!(params.len(), 2);
    }

    fn make_atom(property: &str, operator: &str, value: &str) -> FilterExpr {
        FilterExpr::Atom {
            filter: TaskFilter {
                property: property.to_string(),
                operator: operator.to_string(),
                value: value.to_string(),
            },
        }
    }

    #[test]
    fn test_build_filter_sql_atom() {
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let expr = make_atom("status", "eq", "todo");
        let sql = build_filter_sql(&expr, &mut params);
        assert_eq!(sql, Some("status = ?1".to_string()));
        assert_eq!(params.len(), 1);
    }

    #[test]
    fn test_build_filter_sql_and() {
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let expr = FilterExpr::And {
            operands: vec![
                make_atom("status", "eq", "todo"),
                make_atom("path", "contains", "daily"),
            ],
        };
        let sql = build_filter_sql(&expr, &mut params);
        assert_eq!(sql, Some("(status = ?1 AND path LIKE ?2)".to_string()));
        assert_eq!(params.len(), 2);
    }

    #[test]
    fn test_build_filter_sql_or() {
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let expr = FilterExpr::Or {
            operands: vec![
                make_atom("section", "contains", "urgent"),
                make_atom("section", "contains", "reminders"),
            ],
        };
        let sql = build_filter_sql(&expr, &mut params);
        assert_eq!(
            sql,
            Some("(section LIKE ?1 OR section LIKE ?2)".to_string())
        );
        assert_eq!(params.len(), 2);
    }

    #[test]
    fn test_build_filter_sql_not() {
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let expr = FilterExpr::Not {
            operand: Box::new(make_atom("status", "eq", "done")),
        };
        let sql = build_filter_sql(&expr, &mut params);
        assert_eq!(sql, Some("NOT (status = ?1)".to_string()));
        assert_eq!(params.len(), 1);
    }

    #[test]
    fn test_build_filter_sql_nested() {
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let expr = FilterExpr::Or {
            operands: vec![
                FilterExpr::And {
                    operands: vec![
                        make_atom("status", "eq", "todo"),
                        make_atom("path", "contains", "projects"),
                    ],
                },
                make_atom("section", "contains", "urgent"),
            ],
        };
        let sql = build_filter_sql(&expr, &mut params);
        assert_eq!(
            sql,
            Some("((status = ?1 AND path LIKE ?2) OR section LIKE ?3)".to_string())
        );
        assert_eq!(params.len(), 3);
    }

    #[test]
    fn test_build_atom_sql_starts_with() {
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let expr = make_atom("path", "starts_with", "projects/");
        let sql = build_filter_sql(&expr, &mut params);
        assert_eq!(sql, Some("path LIKE ?1".to_string()));
        assert_eq!(params.len(), 1);
    }

    #[test]
    fn test_build_atom_sql_today_sentinel() {
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let expr = make_atom("due_date", "eq", "__today__");
        let sql = build_filter_sql(&expr, &mut params);
        assert_eq!(
            sql,
            Some("due_date = date('now', 'localtime')".to_string())
        );
        assert_eq!(params.len(), 0);
    }

    #[test]
    fn test_build_atom_sql_week_start_sentinel() {
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let expr = make_atom("due_date", "gte", "__week_start__");
        let sql = build_filter_sql(&expr, &mut params);
        assert_eq!(
            sql,
            Some("due_date >= date('now', 'localtime', 'weekday 0', '-6 days')".to_string())
        );
        assert_eq!(params.len(), 0);
    }

    #[test]
    fn test_build_atom_sql_today_plus_n_sentinel() {
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let expr = make_atom("due_date", "lte", "__today_plus_7__");
        let sql = build_filter_sql(&expr, &mut params);
        assert_eq!(
            sql,
            Some("due_date <= date('now', 'localtime', '+7 days')".to_string())
        );
        assert_eq!(params.len(), 0);
    }

    // `tasks.path` carries a foreign key onto `notes.path`, so a task row can
    // only exist for a note the index already knows about.
    fn conn_with_note(path: &str) -> (tempfile::TempDir, Connection) {
        let tmp = tempfile::TempDir::new().expect("temp dir should be created");
        let conn = crate::features::search::db::open_search_db_at_path(&tmp.path().join("t.db"))
            .expect("db should open");
        let meta = crate::features::search::model::IndexNoteMeta {
            id: path.to_string(),
            path: path.to_string(),
            title: "A".to_string(),
            name: "a".to_string(),
            mtime_ms: 100,
            ctime_ms: 50,
            size_bytes: 10,
            blurb: String::new(),
            file_type: None,
            source: None,
        };
        crate::features::search::db::upsert_note(&conn, &meta, "seed\n").expect("note should index");
        (tmp, conn)
    }

    // The marquee plugin builds these exact filters (`plugins/marquee/marquee_logic.js`).
    // A drift in the wire shape silently empties the panel, so pin the JSON itself.
    #[test]
    fn test_plugin_default_query_json_excludes_done_tasks() {
        let (_tmp, conn) = conn_with_note("notes/alpha.md");
        let markdown =
            "# Alpha\n- [ ] pay invoice 📅 2026-09-16\n- [ ] overdue item 📅 2026-09-15\n- [x] done item\n";
        save_tasks(
            &conn,
            "notes/alpha.md",
            &extract_tasks("notes/alpha.md", markdown),
        )
        .expect("seed tasks");

        let query: TaskQuery = serde_json::from_str(
            r#"{"filter":{"type":"atom","filter":{"property":"status","operator":"neq","value":"done"}},"sort":[],"limit":200,"offset":0}"#,
        )
        .expect("plugin default query should deserialize");

        let tasks = query_tasks(&conn, query).expect("query should run");
        assert_eq!(tasks.len(), 2, "only the open pool");
        assert!(tasks.iter().all(|task| task.status != TaskStatus::Done));
    }

    #[test]
    fn test_plugin_seven_day_query_json_matches_the_due_window() {
        let (_tmp, conn) = conn_with_note("notes/beta.md");
        let today: String = conn
            .query_row("SELECT date('now', 'localtime')", [], |row| row.get(0))
            .expect("today should resolve");
        let markdown = format!(
            "# Beta\n- [ ] invoice due today 📅 {today}\n- [ ] invoice due far away 📅 2999-01-01\n- [ ] unrelated chore 📅 {today}\n"
        );
        save_tasks(
            &conn,
            "notes/beta.md",
            &extract_tasks("notes/beta.md", &markdown),
        )
        .expect("seed tasks");

        let query: TaskQuery = serde_json::from_str(
            r#"{"filter":{"type":"and","operands":[{"type":"atom","filter":{"property":"status","operator":"eq","value":"todo"}},{"type":"atom","filter":{"property":"text","operator":"contains","value":"invoice"}},{"type":"and","operands":[{"type":"atom","filter":{"property":"due_date","operator":"gte","value":"__today__"}},{"type":"atom","filter":{"property":"due_date","operator":"lte","value":"__today_plus_7__"}}]}]},"sort":[],"limit":200,"offset":0}"#,
        )
        .expect("plugin seven-day query should deserialize");

        let tasks = query_tasks(&conn, query).expect("query should run");
        assert_eq!(
            tasks.len(),
            1,
            "the text filter and the due window must both bite"
        );
        assert_eq!(tasks[0].text, format!("invoice due today 📅 {today}"));
    }

    #[test]
    fn save_tasks_writes_nothing_when_the_stored_rows_already_match() {
        let (_tmp, conn) = conn_with_note("a.md");
        let markdown = "- [ ] alpha\n- [x] beta 📅 2026-01-01\n";
        let tasks = extract_tasks("a.md", markdown);

        save_tasks(&conn, "a.md", &tasks).expect("first save");
        let after_first = conn.total_changes();

        save_tasks(&conn, "a.md", &tasks).expect("identical save");
        assert_eq!(
            conn.total_changes(),
            after_first,
            "an unchanged note must not churn the tasks table"
        );

        let toggled = extract_tasks("a.md", "- [x] alpha\n- [x] beta 📅 2026-01-01\n");
        save_tasks(&conn, "a.md", &toggled).expect("changed save");
        assert!(
            conn.total_changes() > after_first,
            "a changed note must still write, or the guard above proves nothing"
        );
    }

    #[test]
    fn save_tasks_replaces_rows_when_only_the_section_changes() {
        let (_tmp, conn) = conn_with_note("a.md");
        save_tasks(&conn, "a.md", &extract_tasks("a.md", "# One\n- [ ] alpha\n"))
            .expect("first save");
        save_tasks(&conn, "a.md", &extract_tasks("a.md", "# Two\n- [ ] alpha\n"))
            .expect("second save");

        let stored = get_tasks_for_path(&conn, "a.md").expect("read back");
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].section.as_deref(), Some("Two"));
    }
}
