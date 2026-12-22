import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeSwitch } from "./ThemeSwitch";

test("ships one icon per mode, so the style sheet can pick before scripts run", () => {
  const html = renderToStaticMarkup(<ThemeSwitch />);
  expect(html.match(/class="theme-icon-dark"/g)).toHaveLength(1);
  expect(html.match(/class="theme-icon-light"/g)).toHaveLength(1);
});

test("says which mode the page opens in, before scripts run", () => {
  expect(renderToStaticMarkup(<ThemeSwitch />)).toContain('aria-pressed="true"');
  expect(renderToStaticMarkup(<ThemeSwitch opens="light" />)).toContain('aria-pressed="false"');
});
