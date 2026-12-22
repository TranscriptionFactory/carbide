import { afterEach, beforeEach, vi } from "vitest";

export const TEST_TIME_ZONES = [
  "America/New_York",
  "UTC",
  "Asia/Tokyo",
] as const;

// vi.stubEnv reaches the environment of Node. The Vite config replaces
// `process` in test files with a browser polyfill that has an empty env.
function set_time_zone(time_zone: string) {
  vi.stubEnv("TZ", time_zone);
  const active = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (active !== time_zone) {
    throw new Error(`time zone is ${active}, expected ${time_zone}`);
  }
}

export function use_time_zone(time_zone: string) {
  beforeEach(() => {
    set_time_zone(time_zone);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });
}
