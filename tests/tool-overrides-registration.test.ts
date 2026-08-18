import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach } from "node:test";
import {
	createBashToolDefinition,
	createEditToolDefinition,
	createFindToolDefinition,
	createGrepToolDefinition,
	createLsToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
	ExtensionRunner,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { disposeAll, resetDisposed } from "../src/disposable.ts";
import { registerToolDisplayOverrides } from "../src/tool-overrides.ts";
import { DEFAULT_TOOL_DISPLAY_CONFIG } from "../src/types.ts";

const TOOL_DISPLAY_PENDING_DECORATIONS_KEY = Symbol.for("pi-tool-display.pendingDecorations.v1");

interface RegisteredToolLike {
	name: string;
	description: string;
	parameters: unknown;
	renderShell?: "default" | "self";
	promptSnippet?: string;
	promptGuidelines?: string[];
	constrainedSampling?: unknown;
	executionMode?: unknown;
	prepareArguments?: unknown;
	renderCall?: (...args: unknown[]) => unknown;
	renderResult?: (...args: unknown[]) => unknown;
	execute?: (...args: unknown[]) => unknown;
}

interface ToolEventHandlers {
	session_start?: () => Promise<void> | void;
	before_agent_start?: () => Promise<void> | void;
}

interface ExecutableToolLike extends RegisteredToolLike {
	execute: (...args: unknown[]) => Promise<{ content?: Array<{ type: string; text?: string }> }>;
}

interface RunnerExtensionFixture {
	path: string;
	sourceInfo: Record<string, unknown>;
	tools: RegisteredToolLike[];
}

afterEach(() => {
	disposeAll();
	resetDisposed();
});

async function withTempDir(name: string, run: (dir: string) => Promise<void> | void): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), name));
	try {
		await run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function getTextOutput(result: { content?: Array<{ type: string; text?: string }> }): string {
	return (result.content ?? [])
		.filter((entry) => entry.type === "text")
		.map((entry) => entry.text ?? "")
		.join("");
}

function createExecutionContext(cwd: string): ExtensionContext {
	// Built-in Bash only reads these fields; Pi supplies the complete context at runtime.
	return {
		cwd,
		model: undefined,
		sessionManager: {
			getSessionId: () => "test-session",
			getSessionFile: () => undefined,
		},
	} as unknown as ExtensionContext;
}

function withDefaultReadEditOwners(tools: unknown[] = []): unknown[] {
	const names = new Set(
		tools
			.map((tool) => (tool as { name?: unknown }).name)
			.filter((name): name is string => typeof name === "string"),
	);
	const defaults = ["read", "edit"]
		.filter((name) => !names.has(name))
		.map((name) => ({ name, sourceInfo: { source: "builtin", path: `<builtin:${name}>` } }));
	return [...defaults, ...tools];
}

function createExtensionApiStub(allTools: unknown[] = []): {
	api: ExtensionAPI;
	registeredTools: RegisteredToolLike[];
	eventHandlers: ToolEventHandlers;
} {
	const registeredTools: RegisteredToolLike[] = [];
	const eventHandlers: ToolEventHandlers = {};
	const api = {
		registerTool(tool: RegisteredToolLike): void {
			registeredTools.push(tool);
		},
		on(event: keyof ToolEventHandlers, handler: () => Promise<void> | void): void {
			eventHandlers[event] = handler;
		},
		getAllTools(): unknown[] {
			return withDefaultReadEditOwners(allTools);
		},
	} as unknown as ExtensionAPI;

	return { api, registeredTools, eventHandlers };
}

function createExtensionApiStubWithoutLoadTimeToolDiscovery(): {
	api: ExtensionAPI;
	registeredTools: RegisteredToolLike[];
	eventHandlers: ToolEventHandlers;
	getAllToolsCallCount: () => number;
} {
	const registeredTools: RegisteredToolLike[] = [];
	const eventHandlers: ToolEventHandlers = {};
	let getAllToolsCallCount = 0;
	const api = {
		registerTool(tool: RegisteredToolLike): void {
			registeredTools.push(tool);
		},
		on(event: keyof ToolEventHandlers, handler: () => Promise<void> | void): void {
			eventHandlers[event] = handler;
		},
		getAllTools(): unknown[] {
			getAllToolsCallCount += 1;
			throw new Error("Extension runtime not initialized.");
		},
	} as unknown as ExtensionAPI;

	return {
		api,
		registeredTools,
		eventHandlers,
		getAllToolsCallCount: () => getAllToolsCallCount,
	};
}

function createExtensionRunner(fixtures: RunnerExtensionFixture[]): ExtensionRunner {
	const extensions = fixtures.map((fixture) => ({
		path: fixture.path,
		resolvedPath: fixture.path,
		sourceInfo: fixture.sourceInfo,
		handlers: new Map(),
		tools: new Map(
			fixture.tools.map((definition) => [
				definition.name,
				{ definition, sourceInfo: fixture.sourceInfo },
			]),
		),
		messageRenderers: new Map(),
		commands: new Map(),
		flags: new Map(),
		shortcuts: new Map(),
	}));

	return new ExtensionRunner(
		extensions as unknown as ConstructorParameters<typeof ExtensionRunner>[0],
		{} as unknown as ConstructorParameters<typeof ExtensionRunner>[1],
		process.cwd(),
		{} as unknown as ConstructorParameters<typeof ExtensionRunner>[3],
		{} as unknown as ConstructorParameters<typeof ExtensionRunner>[4],
	);
}

test("registerToolDisplayOverrides registers built-ins pre-bind without calling getAllTools", () => {
	const { api, registeredTools, getAllToolsCallCount } = createExtensionApiStubWithoutLoadTimeToolDiscovery();

	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);

	assert.deepEqual(
		registeredTools.map((tool) => tool.name).sort(),
		["bash", "edit", "find", "grep", "ls", "read", "write"],
	);
	assert.equal(getAllToolsCallCount(), 0);
});

test("registerToolDisplayOverrides preserves built-in definition metadata", async () => {
	const { api, registeredTools, eventHandlers } = createExtensionApiStub();

	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);
	assert.deepEqual(
		registeredTools.map((tool) => tool.name).sort(),
		["bash", "edit", "find", "grep", "ls", "read", "write"],
	);
	await eventHandlers.before_agent_start?.();

	assert.equal(registeredTools.length, 7);

	const byName = new Map(registeredTools.map((tool) => [tool.name, tool]));
	const cwd = process.cwd();
	const builtInTools = {
		read: createReadToolDefinition(cwd),
		grep: createGrepToolDefinition(cwd),
		find: createFindToolDefinition(cwd),
		ls: createLsToolDefinition(cwd),
		bash: createBashToolDefinition(cwd),
		edit: createEditToolDefinition(cwd),
		write: createWriteToolDefinition(cwd),
	};

	for (const [name, builtInTool] of Object.entries(builtInTools)) {
		const registeredTool = byName.get(name);
		assert.ok(registeredTool, `expected '${name}' to be registered`);
		assert.equal(registeredTool.description, builtInTool.description);
		assert.equal(registeredTool.promptSnippet, builtInTool.promptSnippet);
		assert.deepEqual(registeredTool.promptGuidelines, builtInTool.promptGuidelines);
		assert.deepEqual(registeredTool.constrainedSampling, builtInTool.constrainedSampling);
		assert.equal(registeredTool.executionMode, builtInTool.executionMode);
		assert.equal(registeredTool.prepareArguments, builtInTool.prepareArguments);
	}
});

test("registerToolDisplayOverrides preserves experimental constrained sampling", () => {
	const previousExperimental = process.env.PI_EXPERIMENTAL;
	process.env.PI_EXPERIMENTAL = "1";

	try {
		const { api, registeredTools } = createExtensionApiStub();
		registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);

		const byName = new Map(registeredTools.map((tool) => [tool.name, tool]));
		for (const name of ["read", "bash", "edit", "write"] as const) {
			assert.deepEqual(byName.get(name)?.constrainedSampling, {
				type: "json_schema",
				strict: "prefer",
			});
		}
		for (const name of ["grep", "find", "ls"] as const) {
			assert.equal(byName.get(name)?.constrainedSampling, undefined);
		}
	} finally {
		if (previousExperimental === undefined) {
			delete process.env.PI_EXPERIMENTAL;
		} else {
			process.env.PI_EXPERIMENTAL = previousExperimental;
		}
	}
});

test("registerToolDisplayOverrides registers built-in display renderers during extension load for pre-bind history rendering", () => {
	const { api, registeredTools } = createExtensionApiStub();

	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);

	const byName = new Map(registeredTools.map((tool) => [tool.name, tool]));
	for (const name of ["read", "grep", "find", "ls", "bash", "edit", "write"] as const) {
		const registeredTool = byName.get(name);
		assert.ok(registeredTool, `expected '${name}' to be available before session_start`);
		assert.equal(typeof registeredTool.renderCall, "function", `${name} has renderCall before session_start`);
		assert.equal(typeof registeredTool.renderResult, "function", `${name} has renderResult before session_start`);
	}
});

test("registerToolDisplayOverrides clones built-in parameter schemas so Pi TUI keeps extension renderers active", async () => {
	const { api, registeredTools, eventHandlers } = createExtensionApiStub();

	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);
	await eventHandlers.before_agent_start?.();

	const byName = new Map(registeredTools.map((tool) => [tool.name, tool]));
	const cwd = process.cwd();
	const builtInTools = {
		read: createReadToolDefinition(cwd),
		grep: createGrepToolDefinition(cwd),
		find: createFindToolDefinition(cwd),
		ls: createLsToolDefinition(cwd),
		bash: createBashToolDefinition(cwd),
		edit: createEditToolDefinition(cwd),
		write: createWriteToolDefinition(cwd),
	};

	for (const [name, builtInTool] of Object.entries(builtInTools)) {
		const registeredTool = byName.get(name);
		assert.ok(registeredTool, `expected '${name}' to be registered`);
		assert.notEqual(
			registeredTool.parameters,
			builtInTool.parameters,
			`expected '${name}' to use a cloned parameter object`,
		);
		assert.deepEqual(registeredTool.parameters, builtInTool.parameters);
	}
});

test("registerToolDisplayOverrides forces edit into the default render shell so tool backgrounds fill the full row", async () => {
	const { api, registeredTools, eventHandlers } = createExtensionApiStub();

	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);
	await eventHandlers.before_agent_start?.();

	const byName = new Map(registeredTools.map((tool) => [tool.name, tool]));
	assert.equal(byName.get("edit")?.renderShell, "default");
});

test("ExtensionRunner keeps external built-in owners regardless of extension load order", () => {
	const { api, registeredTools, getAllToolsCallCount } = createExtensionApiStubWithoutLoadTimeToolDiscovery();
	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);

	const externalReadCall = (): { render: () => string[] } => ({ render: () => ["EXTERNAL READ CALL"] });
	const externalReadResult = (): { render: () => string[] } => ({ render: () => ["EXTERNAL READ RESULT"] });
	const externalRead: RegisteredToolLike = {
		name: "read",
		description: "Read files through an MCP server.",
		parameters: {},
		renderCall: externalReadCall,
		renderResult: externalReadResult,
		execute: () => "external read",
	};
	const externalEdit: RegisteredToolLike = {
		name: "edit",
		description: "External edit implementation.",
		parameters: {},
		execute: () => "external edit",
	};
	const externalGrep: RegisteredToolLike = {
		name: "grep",
		description: "External grep implementation.",
		parameters: {},
		execute: () => "external grep",
	};
	const externalTools = [externalRead, externalEdit, externalGrep];
	const toolDisplayFixture: RunnerExtensionFixture = {
		path: "<tool-display>",
		sourceInfo: { source: "package", path: "<tool-display>" },
		tools: registeredTools,
	};
	const externalFixture: RunnerExtensionFixture = {
		path: "<external-tools>",
		sourceInfo: { source: "local", path: "agent/extensions/external-tools.ts" },
		tools: externalTools,
	};

	for (const toolDisplayLoadsFirst of [true, false]) {
		const runner = createExtensionRunner(
			toolDisplayLoadsFirst
				? [toolDisplayFixture, externalFixture]
				: [externalFixture, toolDisplayFixture],
		);
		const resolved = runner.getAllRegisteredTools();
		const byName = new Map(resolved.map((entry) => [entry.definition.name, entry]));

		assert.equal(byName.get("read")?.definition, externalRead);
		assert.equal(byName.get("edit")?.definition, externalEdit);
		assert.equal(byName.get("grep")?.definition, externalGrep);
		assert.deepEqual(byName.get("read")?.sourceInfo, externalFixture.sourceInfo);
		assert.equal(runner.getToolDefinition("read"), externalRead);
		assert.equal(externalRead.renderCall, externalReadCall, "automatic MCP detection must not decorate built-in owners");
		assert.equal(externalRead.renderResult, externalReadResult);
		assert.deepEqual(
			resolved.map((entry) => entry.definition.name),
			toolDisplayLoadsFirst
				? ["find", "ls", "write", "bash", "read", "edit", "grep"]
				: ["read", "edit", "grep", "find", "ls", "write", "bash"],
		);
	}

	assert.equal(getAllToolsCallCount(), 0);
});

test("duplicate tool-display registrations yield to a true external built-in owner", () => {
	const first = createExtensionApiStubWithoutLoadTimeToolDiscovery();
	const second = createExtensionApiStubWithoutLoadTimeToolDiscovery();
	registerToolDisplayOverrides(first.api, () => DEFAULT_TOOL_DISPLAY_CONFIG);
	registerToolDisplayOverrides(second.api, () => DEFAULT_TOOL_DISPLAY_CONFIG);

	const externalRead: RegisteredToolLike = {
		name: "read",
		description: "External read implementation.",
		parameters: {},
		execute: () => "external read",
	};
	const runner = createExtensionRunner([
		{
			path: "<tool-display:first>",
			sourceInfo: { source: "package", path: "<tool-display:first>" },
			tools: first.registeredTools,
		},
		{
			path: "<tool-display:second>",
			sourceInfo: { source: "package", path: "<tool-display:second>" },
			tools: second.registeredTools,
		},
		{
			path: "<external-read>",
			sourceInfo: { source: "local", path: "<external-read>" },
			tools: [externalRead],
		},
	]);

	const resolved = runner.getAllRegisteredTools();
	assert.equal(resolved.find((entry) => entry.definition.name === "read")?.definition, externalRead);
	assert.equal(
		resolved.find((entry) => entry.definition.name === "find")?.definition,
		first.registeredTools.find((tool) => tool.name === "find"),
		"branded duplicates alone preserve Pi's first-registration behavior",
	);
	assert.equal(runner.getToolDefinition("read"), externalRead);
});

test("bash override uses shellPath from Pi settings", async () => {
	await withTempDir("pi-tool-display-shellpath-", async (dir) => {
		const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = dir;
		writeFileSync(
			join(dir, "settings.json"),
			JSON.stringify({ shellPath: "/definitely/missing/bash" }),
			"utf8",
		);

		try {
			const { api, registeredTools, eventHandlers } = createExtensionApiStub();
			registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);
			await eventHandlers.before_agent_start?.();

			const bashTool = registeredTools.find((tool) => tool.name === "bash") as ExecutableToolLike | undefined;
			assert.ok(bashTool, "expected bash override to be registered");
			await assert.rejects(
				bashTool.execute("tool-call-1", { command: "printf test" }, undefined, undefined, createExecutionContext(process.cwd())),
				/custom shell path not found/i,
			);
			assert.equal(bashTool.description.length > 0, true);
		} finally {
			if (previousAgentDir === undefined) {
				delete process.env.PI_CODING_AGENT_DIR;
			} else {
				process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			}
		}
	});
});

test("bash override uses shellCommandPrefix from Pi settings", async () => {
	await withTempDir("pi-tool-display-shellprefix-", async (dir) => {
		const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = dir;
		writeFileSync(
			join(dir, "settings.json"),
			JSON.stringify({ shellCommandPrefix: "printf 'prefix-output\\n'" }),
			"utf8",
		);

		try {
			const { api, registeredTools, eventHandlers } = createExtensionApiStub();
			registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);
			await eventHandlers.before_agent_start?.();

			const bashTool = registeredTools.find((tool) => tool.name === "bash") as ExecutableToolLike | undefined;
			assert.ok(bashTool, "expected bash override to be registered");
			const result = await bashTool.execute(
				"tool-call-2",
				{ command: "printf 'command-output\\n'" },
				undefined,
				undefined,
				createExecutionContext(process.cwd()),
			);
			assert.equal(getTextOutput(result).trim(), "prefix-output\ncommand-output");
		} finally {
			if (previousAgentDir === undefined) {
				delete process.env.PI_CODING_AGENT_DIR;
			} else {
				process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			}
		}
	});
});

test("bash override forwards Pi session context into the built-in environment", async () => {
	await withTempDir("pi-tool-display-bash-context-", async (dir) => {
		const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = dir;

		try {
			const { api, registeredTools } = createExtensionApiStub();
			registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);

			const bashTool = registeredTools.find((tool) => tool.name === "bash") as ExecutableToolLike | undefined;
			assert.ok(bashTool, "expected bash override to be registered");
			const cwd = process.cwd();
			const context = {
				...createExecutionContext(cwd),
				model: { provider: "test-provider", id: "test-model" },
				thinkingLevel: "high",
				sessionManager: {
					getSessionId: () => "test-session-id",
					getSessionFile: () => "/tmp/test session.jsonl",
				},
			} as unknown as ExtensionContext;
			const result = await bashTool.execute(
				"tool-call-context",
				{
					command: "printf '%s' \"$PI_SESSION_ID|$PI_SESSION_FILE|$PI_PROVIDER|$PI_MODEL|$PI_REASONING_LEVEL\"",
				},
				undefined,
				undefined,
				context,
			);

			assert.equal(
				getTextOutput(result),
				"test-session-id|/tmp/test session.jsonl|test-provider|test-model|high",
			);
		} finally {
			if (previousAgentDir === undefined) {
				delete process.env.PI_CODING_AGENT_DIR;
			} else {
				process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			}
		}
	});
});

test("registerToolDisplayOverrides drains pending display decorations from early-loading extensions", () => {
	type GlobalWithPendingDecorations = typeof globalThis & {
		[TOOL_DISPLAY_PENDING_DECORATIONS_KEY]?: Array<{
			tool: Record<string, unknown>;
			adapter?: Record<string, unknown>;
		}>;
	};
	const globalWithPending = globalThis as GlobalWithPendingDecorations;
	const previousPending = globalWithPending[TOOL_DISPLAY_PENDING_DECORATIONS_KEY];
	const queuedTool: Record<string, unknown> = {
		name: "mcp",
		label: "MCP Proxy",
		description: "Unified MCP gateway.",
		parameters: {},
		execute(): void {
			// No-op test stub.
		},
	};
	globalWithPending[TOOL_DISPLAY_PENDING_DECORATIONS_KEY] = [
		{
			adapter: { kind: "mcp" },
			tool: queuedTool,
		},
	];

	try {
		const { api, registeredTools } = createExtensionApiStub();

		registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);

		assert.equal(registeredTools.some((tool) => tool.name === "mcp"), false);
		assert.equal(typeof queuedTool.renderCall, "function", "expected queued MCP tool to receive renderCall");
		assert.equal(typeof queuedTool.renderResult, "function", "expected queued MCP tool to receive renderResult");
		assert.equal(globalWithPending[TOOL_DISPLAY_PENDING_DECORATIONS_KEY]?.length, 0);
	} finally {
		if (previousPending) {
			globalWithPending[TOOL_DISPLAY_PENDING_DECORATIONS_KEY] = previousPending;
		} else {
			delete globalWithPending[TOOL_DISPLAY_PENDING_DECORATIONS_KEY];
		}
	}
});
