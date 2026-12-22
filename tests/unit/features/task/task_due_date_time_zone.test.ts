/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../../helpers/svelte_client_runtime";
import {
  clear_mock_app_context,
  set_mock_app_context,
} from "../../helpers/mock_app_context";
import { TEST_TIME_ZONES, use_time_zone } from "../../helpers/time_zone";
import { make_base_row } from "../../helpers/bases_fixtures";
import type { Component } from "svelte";
import type { AppContext } from "$lib/app/di/create_app_context";
import type { Task, TaskStatus } from "$lib/features/task";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../helpers/mock_app_context"),
);

import TaskListItem from "$lib/features/task/ui/task_list_item.svelte";
import ScheduleView from "$lib/features/task/ui/schedule_view.svelte";
import BasesTable from "$lib/features/bases/ui/bases_table.svelte";

const YESTERDAY = "2026-12-21";
const TODAY = "2026-12-22";
const TOMORROW = "2026-12-23";
const OVERDUE_CLASS = "text-destructive";

const TIMES_OF_DAY = [
  ["just after midnight", 0, 5],
  ["at noon", 12, 0],
  ["in the late evening", 23, 55],
] as const;

let app: ReturnType<typeof mount> | null = null;

function render<Props extends Record<string, unknown>>(
  component: Component<Props>,
  props: Props,
): HTMLElement {
  const target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(component, { target, props });
  flushSync();
  return target;
}

function make_task(due_date: string, status: TaskStatus = "todo"): Task {
  return {
    id: `t-${due_date}`,
    path: "a.md",
    text: "Pay rent",
    status,
    due_date,
    line_number: 1,
    section: null,
  };
}

function innermost_with_text(target: HTMLElement, text: string): HTMLElement {
  const matches = [...target.querySelectorAll<HTMLElement>("*")].filter(
    (element) => element.textContent.trim() === text,
  );
  const found = matches.at(-1);
  if (!found) throw new Error(`no element with the text ${text}`);
  return found;
}

function is_overdue_in_list(task: Task): boolean {
  const target = render(TaskListItem, { task });
  return innermost_with_text(target, String(task.due_date)).classList.contains(
    OVERDUE_CLASS,
  );
}

function is_overdue_in_bases_table(due_date: string): boolean {
  const row = make_base_row("a.md");
  row.stats.task_count = 1;
  row.stats.next_due_date = due_date;
  const target = render(BasesTable, { rows: [row], on_note_click: vi.fn() });
  return innermost_with_text(target, due_date).classList.contains(
    OVERDUE_CLASS,
  );
}

function schedule_group(due_date: string) {
  const target = render(ScheduleView, { tasks: [make_task(due_date)] });
  const heading = target.querySelector("h3");
  return {
    heading: heading?.textContent.trim() ?? "",
    badge: heading?.nextElementSibling?.textContent.trim() ?? null,
  };
}

beforeEach(() => {
  set_mock_app_context({
    services: { task: {} },
    action_registry: { execute: vi.fn() },
  } as unknown as Partial<AppContext>);
});

afterEach(() => {
  if (app) void unmount(app);
  app = null;
  document.body.innerHTML = "";
  clear_mock_app_context();
  vi.useRealTimers();
});

describe.each(TEST_TIME_ZONES)("task due dates in %s", (time_zone) => {
  use_time_zone(time_zone);

  describe.each(TIMES_OF_DAY)("%s", (_label, hour, minute) => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 11, 22, hour, minute));
    });

    it("the task list marks only an earlier day as overdue", () => {
      expect(is_overdue_in_list(make_task(YESTERDAY))).toBe(true);
      expect(is_overdue_in_list(make_task(TODAY))).toBe(false);
      expect(is_overdue_in_list(make_task(TOMORROW))).toBe(false);
    });

    it("the bases table marks only an earlier day as overdue", () => {
      expect(is_overdue_in_bases_table(YESTERDAY)).toBe(true);
      expect(is_overdue_in_bases_table(TODAY)).toBe(false);
      expect(is_overdue_in_bases_table(TOMORROW)).toBe(false);
    });

    it("the schedule gives each day its mark", () => {
      expect(schedule_group(YESTERDAY).badge).toBe("Overdue");
      expect(schedule_group(TODAY).badge).toBe("Today");
      expect(schedule_group(TOMORROW).badge).toBeNull();
    });
  });

  it("the schedule heading names the day of the due date", () => {
    const { heading } = schedule_group(TODAY);
    expect(heading).toBe(
      new Date(2026, 11, 22).toLocaleDateString(undefined, {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
      }),
    );
  });

  it("a done task is not marked as overdue", () => {
    expect(is_overdue_in_list(make_task("2020-01-01", "done"))).toBe(false);
  });

  it("the schedule shows a due date that is not a calendar day as it is", () => {
    expect(schedule_group("2026-02-31").heading).toBe("2026-02-31");
  });
});
