import { describe, expect, test } from "bun:test";
import {
  OFFLINE_SHELL_URL,
  OFFLINE_WORKSPACE_URL,
  offlineNavigationShellUrl,
  offlineWorkspaceShellCacheQuery,
} from "./cache-policy";

describe("service worker offline navigation routing", () => {
  test("prefers the functional offline workspace over the text fallback", () => {
    expect(offlineNavigationShellUrl()).toBe(OFFLINE_WORKSPACE_URL);
    expect(OFFLINE_SHELL_URL).not.toBe(OFFLINE_WORKSPACE_URL);
  });

  test("matches precached offline shell for navigations with note query params", () => {
    expect(offlineWorkspaceShellCacheQuery()).toEqual({ ignoreSearch: true });
    const withNote = `${OFFLINE_WORKSPACE_URL}?note=notes%2Fidea.md`;
    expect(withNote.startsWith(OFFLINE_WORKSPACE_URL)).toBe(true);
  });
});