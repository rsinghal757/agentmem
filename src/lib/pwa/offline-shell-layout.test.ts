import { describe, expect, test } from "bun:test";
import {
  resolveOfflineMobileLayout,
  shouldShowOfflineMobileRail,
} from "./offline-shell-layout";

describe("offline shell mobile layout", () => {
  test("shows full-width rail when no note is selected", () => {
    const layout = resolveOfflineMobileLayout(undefined, true);
    expect(layout).toBe("rail");
    expect(shouldShowOfflineMobileRail(layout)).toBe(true);
  });

  test("shows editor with menu when a note is selected and rail is closed", () => {
    const layout = resolveOfflineMobileLayout("notes/idea.md", false);
    expect(layout).toBe("editor");
    expect(shouldShowOfflineMobileRail(layout)).toBe(false);
  });

  test("shows drawer rail when a note is open and user opens the list", () => {
    const layout = resolveOfflineMobileLayout("notes/idea.md", true);
    expect(layout).toBe("rail-drawer");
    expect(shouldShowOfflineMobileRail(layout)).toBe(true);
  });

  test("graph view uses editor pane and optional rail drawer", () => {
    expect(resolveOfflineMobileLayout(undefined, false, "graph")).toBe("editor");
    expect(resolveOfflineMobileLayout(undefined, true, "graph")).toBe("rail-drawer");
  });
});