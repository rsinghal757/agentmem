import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SETTINGS_NAV_LINKS, SettingsNavPresentation } from "./SettingsNav";

describe("Settings UX", () => {
  test("SETTINGS_NAV_LINKS covers MVP subsystems", () => {
    const hrefs = SETTINGS_NAV_LINKS.map((link) => link.href);
    expect(hrefs).toEqual([
      "/settings",
      "/settings/inference",
      "/settings/agent",
      "/settings/portability",
    ]);
  });

  test("SettingsNav renders portability route without router hook", () => {
    const html = renderToStaticMarkup(
      createElement(SettingsNavPresentation, { pathname: "/settings/portability" }),
    );
    expect(html).toContain("Portability");
    expect(html).toContain('href="/settings/portability"');
  });
});