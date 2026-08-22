import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Box, type Component } from "@earendil-works/pi-tui";
import { renderEditDiffResult } from "../src/diff-renderer.ts";
import { configureTestUi } from "./test-ui.ts";

configureTestUi();

const theme = {
	fg: (_color: string, text: string): string => text,
	bold: (text: string): string => text,
};

const diffConfig = {
	diffViewMode: "auto" as const,
	diffSplitMinWidth: 80,
	diffCollapsedLines: 24,
	diffWordWrap: false,
	diffIndicatorMode: "bars" as const,
	expandedPreviewMaxLines: 32,
};

function renderInsideToolBox(component: Component, width: number): string[] {
	const box = new Box(1, 1);
	box.addChild(component);
	return box.render(width);
}

function buildLargeUnifiedDiff(changeCount: number): string {
	const lines = [
		"--- a/large.txt",
		"+++ b/large.txt",
		`@@ -1,${changeCount} +1,${changeCount} @@`,
	];
	for (let lineNumber = 1; lineNumber <= changeCount; lineNumber++) {
		lines.push(`-old line ${lineNumber}`);
		lines.push(`+new line ${lineNumber}`);
	}
	return lines.join("\n");
}

test("issue #23: expanded large diffs stay bounded for small tmux panes", () => {
	const component = renderEditDiffResult(
		{ diff: buildLargeUnifiedDiff(80) },
		{ expanded: true, filePath: "large.txt" },
		diffConfig as any,
		theme,
		"",
	);

	const lines = renderInsideToolBox(component, 100);
	assert.ok(
		lines.length <= diffConfig.expandedPreviewMaxLines + 8,
		`expected expanded large diff to stay bounded near ${diffConfig.expandedPreviewMaxLines} lines, rendered ${lines.length}`,
	);
	assert.ok(
		lines.some((line) => /remaining|omitted|collapsed|more/i.test(line)),
		"expected a visible truncation hint for omitted large-diff content",
	);
});

test("collapsed diff stops styling hidden wraps from one oversized physical line", () => {
	let themeCalls = 0;
	const countingTheme = {
		fg: (_color: string, text: string): string => {
			themeCalls++;
			return text;
		},
		bold: (text: string): string => {
			themeCalls++;
			return text;
		},
	};
	const longOldLine = `const oldValue = "${" ".repeat(50_000)}${"x".repeat(50_000)}";`;
	const longNewLine = `const newValue = "${" ".repeat(50_000)}${"y".repeat(50_000)}";`;
	const diff = [
		"--- a/large.ts",
		"+++ b/large.ts",
		"@@ -1 +1 @@",
		`-${longOldLine}`,
		`+${longNewLine}`,
	].join("\n");
	const component = renderEditDiffResult(
		{ diff },
		{ expanded: false, filePath: "large.ts" },
		{ ...diffConfig, diffWordWrap: true } as any,
		countingTheme,
		"",
	);

	const lines = component.render(100);
	assert.ok(lines.some((line) => /remaining|omitted|collapsed|more/i.test(line)));
	assert.ok(
		themeCalls <= lines.length * 4,
		`expected styling work to stay proportional to ${lines.length} visible rows, observed ${themeCalls} theme calls`,
	);
});

test("oversized Unicode diff uses a bounded nonnumeric remainder hint", () => {
	const unicodeLine = "漢".repeat(30_000);
	const diff = [
		"--- a/large.txt",
		"+++ b/large.txt",
		"@@ -1 +1 @@",
		`-${unicodeLine}`,
		`+${unicodeLine}後`,
	].join("\n");
	const component = renderEditDiffResult(
		{ diff },
		{ expanded: false, filePath: "large.txt" },
		{ ...diffConfig, diffWordWrap: true } as any,
		theme,
		"",
	);

	const lines = component.render(100);
	assert.ok(
		lines.some((line) => line.includes("more diff content")),
		"expected an honest generic hint when exact Unicode wrap counting is intentionally bounded",
	);
});

test("PR #24: lockfile uses patched esbuild 0.28.1", () => {
	const lockfile = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8")) as {
		packages?: Record<string, { version?: string }>;
	};
	assert.equal(lockfile.packages?.["node_modules/esbuild"]?.version, "0.28.1");
});
