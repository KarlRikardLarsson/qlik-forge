import { existsSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { SpaceItem } from "../src/extension/views/spacesAppsProvider";

vi.mock("vscode", () => ({
  TreeItem: class {},
  TreeItemCollapsibleState: { Collapsed: 1 },
  ThemeIcon: class {
    constructor(readonly id: string) {}
  },
  Uri: { file: (fsPath: string) => ({ fsPath }) },
}));

function iconOf(type: string): unknown {
  return new SpaceItem({ id: "1", name: "Space", type }, []).iconPath;
}

it.each(["personal", "shared", "data", "managed"])("has light and dark icons for a %s space", (type) => {
  const icon = iconOf(type) as { light: { fsPath: string }; dark: { fsPath: string } };
  expect(icon.light.fsPath).toContain(`${type}-light.svg`);
  expect(existsSync(icon.light.fsPath)).toBe(true);
  expect(existsSync(icon.dark.fsPath)).toBe(true);
});

it("falls back to a folder for an unknown space type", () => {
  expect(iconOf("unknown")).toEqual({ id: "folder" });
});
