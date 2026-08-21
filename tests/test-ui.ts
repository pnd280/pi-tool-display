import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { initTheme } from "@earendil-works/pi-coding-agent";
import type { KeybindingDefinitions } from "@earendil-works/pi-tui";

const codingAgentEntry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
const nestedTuiEntry = resolve(
  dirname(codingAgentEntry),
  "..",
  "node_modules/@earendil-works/pi-tui/dist/index.js",
);
const codingAgentTui = await import(
  existsSync(nestedTuiEntry)
    ? pathToFileURL(nestedTuiEntry).href
    : import.meta.resolve("@earendil-works/pi-tui")
) as typeof import("@earendil-works/pi-tui");

const TEST_KEYBINDINGS = {
  ...codingAgentTui.TUI_KEYBINDINGS,
  "app.tools.expand": {
    defaultKeys: "ctrl+o",
    description: "Toggle tool output",
  },
} satisfies KeybindingDefinitions;

export type TestExpandKey = "ctrl+o" | "ctrl+e";

export function configureTestUi(expandKey: TestExpandKey = "ctrl+o"): void {
  initTheme("dark");
  codingAgentTui.setKeybindings(
    new codingAgentTui.KeybindingsManager(TEST_KEYBINDINGS, {
      "app.tools.expand": expandKey,
    }),
  );
}

export function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}
