import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { ExtensionRunner } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { disposeAll, resetDisposed } from "../src/disposable.ts";
import { isMcpToolCandidate } from "../src/tool-metadata.ts";
import { registerToolDisplayOverrides } from "../src/tool-overrides.ts";
import { DEFAULT_TOOL_DISPLAY_CONFIG, type ToolDisplayConfig } from "../src/types.ts";
import { configureTestUi, stripAnsi } from "./test-ui.ts";

configureTestUi();

interface RenderThemeLike {
	fg(color: string, value: string): string;
	bold(value: string): string;
}

interface RuntimeTool extends Record<string, unknown> {
	name: string;
	description?: string;
	parameters?: unknown;
	execute?: (...args: unknown[]) => unknown;
	renderCall?: (...args: unknown[]) => unknown;
	renderResult?: (...args: unknown[]) => unknown;
	renderShell?: "default" | "self";
	promptSnippet?: string;
	promptGuidelines?: string[];
	label?: string;
}

interface ToolEventHandlers {
	session_start?: () => Promise<void> | void;
	before_agent_start?: () => Promise<void> | void;
}

const EXTENSION_RUNNER_INTERCEPTOR_KEY = Symbol.for("pi-tool-display.extensionRunnerInterceptor.v1");
type PatchableExtensionRunnerPrototype = {
	getAllRegisteredTools: (...args: unknown[]) => unknown;
	[EXTENSION_RUNNER_INTERCEPTOR_KEY]?: unknown;
};

afterEach(() => {
	disposeAll();
	resetDisposed();
});

function buildConfig(overrides: Partial<ToolDisplayConfig>): ToolDisplayConfig {
	return {
		...DEFAULT_TOOL_DISPLAY_CONFIG,
		...overrides,
		registerToolOverrides: {
			...DEFAULT_TOOL_DISPLAY_CONFIG.registerToolOverrides,
			...overrides.registerToolOverrides,
		},
	};
}

function createTheme(): RenderThemeLike {
	return {
		fg: (_color: string, value: string): string => value,
		bold: (value: string): string => value,
	};
}

function renderToText(component: unknown): string {
	return (component as { render(width: number): string[] })
		.render(120)
		.map((line) => stripAnsi(line).trimEnd())
		.join("\n")
		.trim();
}

function createExtensionApiStub(metadataTools: readonly RuntimeTool[] = []): {
	api: ExtensionAPI;
	capturedTools: RuntimeTool[];
	eventHandlers: ToolEventHandlers;
} {
	const capturedTools: RuntimeTool[] = [];
	const eventHandlers: ToolEventHandlers = {};
	const api = {
		registerTool(tool: RuntimeTool): void {
			// Pi may capture or clone a definition synchronously during registration.
			capturedTools.push({ ...tool });
		},
		on(event: keyof ToolEventHandlers, handler: () => Promise<void> | void): void {
			eventHandlers[event] = handler;
		},
		getAllTools(): RuntimeTool[] {
			return [
				{ name: "read", sourceInfo: { source: "builtin", path: "<builtin:read>" } },
				{ name: "edit", sourceInfo: { source: "builtin", path: "<builtin:edit>" } },
				...metadataTools,
			];
		},
	} as unknown as ExtensionAPI;
	return { api, capturedTools, eventHandlers };
}

function createExtensionRunnerWithTools(
	tools: Array<{ definition: RuntimeTool; sourceInfo?: unknown }>,
): ExtensionRunner {
	const extension = {
		path: "<test-extension>",
		resolvedPath: "<test-extension>",
		sourceInfo: { source: "local", path: "<test-extension>" },
		handlers: new Map(),
		tools: new Map(
			tools.map(({ definition, sourceInfo }) => [
				definition.name,
				{
					definition,
					sourceInfo: sourceInfo ?? { source: "local", path: `<test:${definition.name}>` },
				},
			]),
		),
		messageRenderers: new Map(),
		commands: new Map(),
		flags: new Map(),
		shortcuts: new Map(),
	};

	return new ExtensionRunner(
		[extension] as unknown as ConstructorParameters<typeof ExtensionRunner>[0],
		{} as unknown as ConstructorParameters<typeof ExtensionRunner>[1],
		process.cwd(),
		{} as unknown as ConstructorParameters<typeof ExtensionRunner>[3],
		{} as unknown as ConstructorParameters<typeof ExtensionRunner>[4],
	);
}

test("isMcpToolCandidate recognizes supported MCP metadata shapes", () => {
	assert.equal(isMcpToolCandidate({ name: "mcp", description: "unified gateway" }), true);
	assert.equal(isMcpToolCandidate({ name: "web_search", description: "An MCP-based search" }), true);
	assert.equal(isMcpToolCandidate({ name: "some_tool", description: "McPherson's tool" }), false);
	assert.equal(isMcpToolCandidate({ name: "mcpify", description: "Tool to mcpify code" }), false);
	assert.equal(
		isMcpToolCandidate({ name: "workspace:search", description: "Search an indexed workspace." }),
		false,
		"a namespace separator alone is not MCP evidence",
	);
	assert.equal(
		isMcpToolCandidate({
			name: "agent_launch",
			label: "Launch agents",
			description: [
				"Launch one or more named agents in owned Pi RPC child processes.",
				"",
				"Available agent definitions:",
				"- researcher: Read-only research. tools=read,ffgrep,fffind,mcp",
			].join("\n"),
		}),
		false,
		"MCP appearing only in appended reference metadata is not tool identity evidence",
	);
	assert.equal(
		isMcpToolCandidate({
			name: "xcodebuild_list_sims",
			description: "List available iOS simulators.",
			sourceInfo: {
				source: "local",
				path: "C:/Users/Administrator/.pi/agent/extensions/pi-mcp-adapter/index.ts",
			},
		}),
		true,
	);
	for (const candidate of [null, undefined, "mcp", { name: "random_tool" }, { name: "random_tool", description: "" }]) {
		assert.equal(isMcpToolCandidate(candidate), false);
	}
});

test("current Pi ToolInfo metadata from getAllTools remains untouched through lifecycle", async () => {
	const metadata = Object.freeze({
		name: "mcp",
		label: "Metadata MCP",
		description: "Unified MCP gateway metadata.",
		sourceInfo: Object.freeze({ source: "local", path: "<metadata:mcp>" }),
	});
	const originalKeys = Reflect.ownKeys(metadata);
	const { api, eventHandlers } = createExtensionApiStub([metadata]);

	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);
	await eventHandlers.session_start?.();
	await eventHandlers.before_agent_start?.();
	await new Promise((resolve) => setTimeout(resolve, 100));

	assert.deepEqual(Reflect.ownKeys(metadata), originalKeys);
	assert.equal("renderCall" in metadata, false);
	assert.equal("renderResult" in metadata, false);
	assert.equal("promptSnippet" in metadata, false);
	assert.equal(metadata.label, "Metadata MCP");
});

test("registerTool decorates MCP definitions before capture and tracks definition identity", () => {
	const { api, capturedTools } = createExtensionApiStub();
	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);

	const first: RuntimeTool = { name: "mcp", description: "First MCP definition.", execute: () => "first" };
	const second: RuntimeTool = { name: "mcp", description: "Replacement MCP definition.", execute: () => "second" };
	api.registerTool(first as never);
	api.registerTool(second as never);

	const captured = capturedTools.filter((tool) => tool.name === "mcp");
	assert.equal(captured.length, 2);
	assert.equal(typeof captured[0]?.renderCall, "function", "renderer must exist on the host's first clone");
	assert.equal(typeof captured[1]?.renderResult, "function", "fresh same-name definition must also decorate");
	assert.equal(typeof first.renderResult, "function");
	assert.equal(typeof second.renderCall, "function");
	assert.notEqual(first.renderCall, second.renderCall);
	assert.equal(first.execute?.(), "first");
	assert.equal(second.execute?.(), "second");

	const firstRenderCall = first.renderCall;
	api.registerTool(first as never);
	assert.equal(first.renderCall, firstRenderCall, "the same live definition is not wrapped twice");
});

test("namespaced non-MCP tools retain their native display renderers", () => {
	const genericTool: RuntimeTool = {
		name: "workspace:search",
		description: "Search an indexed workspace.",
		parameters: {},
		renderCall: () => ({ render: () => ["NATIVE WORKSPACE CALL"] }),
		renderResult: () => ({ render: () => ["NATIVE WORKSPACE RESULT"] }),
	};
	const originalRenderCall = genericTool.renderCall;
	const originalRenderResult = genericTool.renderResult;
	const { api } = createExtensionApiStub();
	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);

	api.registerTool(genericTool as never);

	assert.equal(genericTool.renderCall, originalRenderCall);
	assert.equal(genericTool.renderResult, originalRenderResult);
	assert.equal(renderToText(genericTool.renderCall?.({}, createTheme())), "NATIVE WORKSPACE CALL");
	assert.equal(genericTool.label, undefined);
});

test("agent_launch keeps its native renderer when only its appended roster mentions MCP", () => {
	const agentLaunchTool: RuntimeTool = {
		name: "agent_launch",
		label: "Launch agents",
		description: [
			"Launch one or more named agents in owned Pi RPC child processes.",
			"",
			"Available agent definitions:",
			"- researcher: Read-only research. tools=read,ffgrep,fffind,mcp",
		].join("\n"),
		parameters: {},
		renderCall: () => ({ render: () => ["AGENT LAUNCH wait"] }),
		renderResult: () => ({ render: () => ["AGENT RESULT"] }),
	};
	const originalRenderCall = agentLaunchTool.renderCall;
	const originalRenderResult = agentLaunchTool.renderResult;
	const { api } = createExtensionApiStub();
	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);

	api.registerTool(agentLaunchTool as never);

	assert.equal(agentLaunchTool.renderCall, originalRenderCall);
	assert.equal(agentLaunchTool.renderResult, originalRenderResult);
	assert.equal(renderToText(agentLaunchTool.renderCall?.({}, createTheme())), "AGENT LAUNCH wait");
	assert.equal(agentLaunchTool.label, "Launch agents");
});

test("ExtensionRunner interception decorates live definitions using isolated source metadata", () => {
	const directTool: RuntimeTool = {
		name: "xcodebuild_list_sims",
		description: "List available iOS simulators.",
		parameters: {},
	};
	const { api } = createExtensionApiStub();
	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);

	const registered = createExtensionRunnerWithTools([
		{
			definition: directTool,
			sourceInfo: {
				source: "local",
				path: "/home/test/.pi/agent/extensions/pi-mcp-adapter/index.ts",
			},
		},
	]).getAllRegisteredTools();

	assert.equal(registered[0]?.definition, directTool);
	assert.equal(typeof directTool.renderCall, "function");
	assert.equal(typeof directTool.renderResult, "function");
	assert.equal(directTool.label, "MCP xcodebuild_list_sims");
});

test("MCP live decoration overrides renderers and restores the default boxed shell", () => {
	const config = buildConfig({ mcpOutputMode: "summary" });
	const mcpTool: RuntimeTool = {
		name: "mcp",
		label: "MCP",
		description: "MCP gateway - connect to MCP servers and call their tools",
		parameters: {},
		execute: () => "executed",
		renderCall: () => ({ render: () => ["RAW MCP CALL"] }),
		renderResult: () => ({ render: () => ["RAW MCP RESULT"] }),
		renderShell: "self",
	};
	const { api } = createExtensionApiStub();
	registerToolDisplayOverrides(api, () => config);
	api.registerTool(mcpTool as never);

	assert.equal(
		renderToText(mcpTool.renderCall?.({ tool: "read_file", server: "filesystem" }, createTheme())),
		"MCP call filesystem:read_file (2 args)",
	);
	assert.equal(
		renderToText(
			mcpTool.renderResult?.(
				{ content: [{ type: "text", text: "line 1\nline 2" }] },
				{ expanded: false, isPartial: false },
				createTheme(),
				{ isError: false },
			),
		),
		"│ 2 lines returned • ctrl+o to expand",
	);
	assert.equal(mcpTool.renderShell, "default");
	assert.equal(mcpTool.promptSnippet, "Discover, inspect, and call MCP tools across configured servers");
	assert.deepEqual(mcpTool.promptGuidelines, [
		"Use mcp for MCP discovery first: search by capability, describe one exact tool, then call it.",
	]);
	assert.equal(mcpTool.execute?.(), "executed");
});

test("multiple non-proxy MCP definitions decorate independently of built-in ownership", () => {
	const config = buildConfig({
		registerToolOverrides: {
			read: false,
			grep: false,
			find: false,
			ls: false,
			bash: false,
			edit: false,
			write: false,
		},
	});
	const tools: RuntimeTool[] = [
		{
			name: "filesystem_list",
			description: "List files via an MCP server.",
		},
		{
			name: "database_query",
			description: "Query a database through an MCP tool.",
			parameters: {},
		},
	];
	const { api } = createExtensionApiStub();
	registerToolDisplayOverrides(api, () => config);

	for (const tool of tools) {
		api.registerTool(tool as never);
		assert.equal(typeof tool.renderCall, "function", `${tool.name} renderCall`);
		assert.equal(typeof tool.renderResult, "function", `${tool.name} renderResult`);
		assert.match(tool.promptSnippet ?? "", /^(List files|Query a database)/);
		assert.equal(tool.promptGuidelines, undefined);
	}
});

test("ExtensionRunner interceptor does not stack beneath a later delegating wrapper", () => {
	const prototype = ExtensionRunner.prototype as unknown as PatchableExtensionRunnerPrototype;
	const original = prototype.getAllRegisteredTools;

	try {
		const first = createExtensionApiStub();
		registerToolDisplayOverrides(first.api, () => DEFAULT_TOOL_DISPLAY_CONFIG);
		const inner = prototype.getAllRegisteredTools;
		assert.notEqual(inner, original);

		let outerCallCount = 0;
		const outer = function outerRegisteredToolsWrapper(
			this: unknown,
			...args: unknown[]
		): unknown {
			outerCallCount += 1;
			return inner.apply(this, args);
		};
		prototype.getAllRegisteredTools = outer;

		disposeAll();
		resetDisposed();
		assert.equal(prototype.getAllRegisteredTools, outer);
		assert.notEqual(prototype[EXTENSION_RUNNER_INTERCEPTOR_KEY], undefined);

		const second = createExtensionApiStub();
		registerToolDisplayOverrides(second.api, () => DEFAULT_TOOL_DISPLAY_CONFIG);
		assert.equal(
			prototype.getAllRegisteredTools,
			outer,
			"reload reuses the inner dispatcher instead of wrapping the outer interceptor",
		);

		const mcpTool: RuntimeTool = {
			name: "mcp_composed_wrapper_test",
			description: "MCP tool used to verify composed interception.",
			parameters: {},
		};
		createExtensionRunnerWithTools([{ definition: mcpTool }]).getAllRegisteredTools();
		assert.equal(outerCallCount, 1);
		assert.equal(typeof mcpTool.renderCall, "function");

		disposeAll();
		resetDisposed();
		prototype.getAllRegisteredTools = inner;
		createExtensionRunnerWithTools([]).getAllRegisteredTools();
		assert.equal(prototype.getAllRegisteredTools, original, "idle dispatcher retires after becoming top-level");
		assert.equal(prototype[EXTENSION_RUNNER_INTERCEPTOR_KEY], undefined);
	} finally {
		disposeAll();
		resetDisposed();
		prototype.getAllRegisteredTools = original;
		delete prototype[EXTENSION_RUNNER_INTERCEPTOR_KEY];
	}
});

test("getAllTools failures remain non-fatal for lifecycle handling", async () => {
	const { api, eventHandlers } = createExtensionApiStub();
	(api as unknown as { getAllTools(): unknown[] }).getAllTools = () => {
		throw new Error("getAllTools failed");
	};

	registerToolDisplayOverrides(api, () => DEFAULT_TOOL_DISPLAY_CONFIG);
	await eventHandlers.session_start?.();
	await eventHandlers.before_agent_start?.();
});
