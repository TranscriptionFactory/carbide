import {
  flushSync,
  mount as svelte_mount,
  unmount as svelte_unmount,
} from "svelte";
import { afterAll } from "vitest";
import { track_pending_timers } from "./pending_timers";

export { flushSync };

const mounted = new Set<Record<string, unknown>>();
const timers = track_pending_timers();

export const mount: typeof svelte_mount = (component, options) => {
  const app = svelte_mount(component, options);
  mounted.add(app);
  return app;
};

export const unmount: typeof svelte_unmount = (app, options) => {
  mounted.delete(app);
  return svelte_unmount(app, options);
};

// bits-ui restores the body style in a timer that starts when a dialog goes
// away. That timer needs the document, which Vitest removes after this hook.
afterAll(async () => {
  await Promise.all([...mounted].map((app) => unmount(app)));
  timers.run_pending();
});
