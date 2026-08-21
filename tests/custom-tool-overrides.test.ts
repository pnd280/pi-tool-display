import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { ExtensionRunner } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { normalizeToolDisplayConfig } from "../src/config-store.ts";
import { disposeAll, resetDisposed } from "../src/disposable.ts";
import { registerToolDisplayOverrides } from "../src/tool-overrides.ts";
import { DEFAULT_TOOL_DISPLAY_CONFIG, type ToolDisplayConfig } from "../src/types.ts";
import { configureTestUi, stripAnsi } from "./test-ui.ts";

configureTestUi();

interface NormalizedCustomToolOverride {
	enabled: boolean;
	kind: "generic" | "mcp";
	outputMode: "hidden" | "summary" | "preview";
	argsDisplay: "auto" | "count" | "details";
}

interface ToolDisplayConfigWithCustomOverrides extends ToolDisplayConfig {
	customToolOverrides: Record<string, NormalizedCustomToolOverride>;
}

interface RenderThemeLike {
	fg(color: string, value: string): string;
	bold(value: string): string;
}

interface RenderComponentLike {
	render(width: number): string[];
}

interface RuntimeTool extends Record<string, unknown> {
	name: string;
	description?: string;
	parameters?: unknown;
	renderCall?: (...args: unknown[]) => RenderComponentLike;
	renderResult?: (...args: unknown[]) => RenderComponentLike;
	execute?: (...args: unknown[]) => unknown;
}

interface ToolEventHandlers {
	session_start?: () => Promise<void> | void;
	before_agent_start?: () => Promise<void> | void;
}

afterEach(() => {
	disposeAll();
	resetDisposed();
});

function buildConfigWithCustomOverrides(
	customToolOverrides: Record<string, unknown>,
	overrides: Partial<ToolDisplayConfig> = {},
): ToolDisplayConfig {
	return {
		...DEFAULT_TOOL_DISPLAY_CONFIG,
		...overrides,
		registerToolOverrides: {
			...DEFAULT_TOOL_DISPLAY_CONFIG.registerToolOverrides,
			...overrides.registerToolOverrides,
		},
		customToolOverrides,
	} as ToolDisplayConfig;
}

function createExtensionApiStub(allTools: RuntimeTool[] = []): {
	api: ExtensionAPI;
	registeredTools: RuntimeTool[];
	runtimeTools: RuntimeTool[];
	eventHandlers: ToolEventHandlers;
} {
	const registeredTools: RuntimeTool[] = [];
	const eventHandlers: ToolEventHandlers = {};
	const api = {
		registerTool(tool: RuntimeTool): void {
			registeredTools.push(tool);
		},
		on(event: keyof ToolEventHandlers, handler: () => Promise<void> | void): void {
			eventHandlers[event] = async () => {
				createExtensionRunnerWithTools(allTools).getAllRegisteredTools();
				await handler();
			};
		},
		getAllTools(): RuntimeTool[] {
			const names = new Set(allTools.map((tool) => tool.name));
			const defaultBuiltIns: RuntimeTool[] = ["read", "edit"]
				.filter((name) => !names.has(name))
				.map((name) => ({
					name,
					description: `Built-in ${name} tool`,
					sourceInfo: { source: "builtin", path: `<builtin:${name}>` },
				}));
			const metadata = allTools.map((tool) => ({
				name: tool.name,
				description: tool.description,
				sourceInfo: tool.sourceInfo,
			}));
			return [...defaultBuiltIns, ...metadata];
		},
	} as unknown as ExtensionAPI;

	return { api, registeredTools, runtimeTools: allTools, eventHandlers };
}

function createExtensionRunnerWithTools(tools: RuntimeTool[]): ExtensionRunner {
	const extension = {
		path: "<test-extension>",
		resolvedPath: "<test-extension>",
		sourceInfo: { source: "local", path: "<test-extension>" },
		handlers: new Map(),
		tools: new Map(
			tools.map((tool) => [
				tool.name,
				{
					definition: tool,
					sourceInfo: { source: "local", path: `<test:${tool.name}>` },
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

async function runLifecycle(eventHandlers: ToolEventHandlers): Promise<void> {
	await eventHandlers.session_start?.();
	await eventHandlers.before_agent_start?.();
}

function createTheme(): RenderThemeLike {
	return {
		fg: (_color: string, value: string): string => value,
		bold: (value: string): string => value,
	};
}

function renderToText(component: unknown): string {
	const render = component && typeof component === "object"
		? (component as { render?: unknown }).render
		: undefined;
	assert.equal(typeof render, "function", "expected a renderable component");
	return (component as RenderComponentLike)
		.render(120)
		.map((line) => stripAnsi(line).trimEnd())
		.join("\n")
		.trim();
}

function renderToolCall(tool: RuntimeTool, args: unknown, context: Record<string, unknown> = {}): string {
	assert.equal(typeof tool.renderCall, "function", `expected ${tool.name} to have renderCall`);
	return renderToText(
		tool.renderCall(
			args,
			createTheme(),
			{ expanded: false, isPartial: true, argsComplete: true, state: {}, ...context },
		),
	);
}

function renderToolResult(tool: RuntimeTool, text: string, options: Record<string, unknown> = {}): string {
	return renderToolRawResult(
		tool,
		{ content: [{ type: "text", text }], details: {} },
		options,
	);
}

function renderToolRawResult(
	tool: RuntimeTool,
	result: Record<string, unknown>,
	options: Record<string, unknown> = {},
): string {
	assert.equal(typeof tool.renderResult, "function", `expected ${tool.name} to have renderResult`);
	return renderToText(
		tool.renderResult(
			result,
			{ expanded: false, isPartial: false, ...options },
			createTheme(),
		),
	);
}

test("normalizeToolDisplayConfig defaults customToolOverrides to an empty opt-in map", () => {
	const config = normalizeToolDisplayConfig({}) as ToolDisplayConfigWithCustomOverrides;

	assert.deepEqual(config.customToolOverrides, {});
});

test("normalizeToolDisplayConfig normalizes custom tool override shorthand, defaults, and invalid entries", () => {
	const config = normalizeToolDisplayConfig({
		customToolOverrides: {
			ide_find_symbol: true,
			" agent_gateway ": { outputMode: "preview", argsDisplay: "count" },
			mcp_gateway: { enabled: true, kind: "mcp", outputMode: "hidden", argsDisplay: "details" },
			disabled_tool: false,
			invalid_kind: { enabled: true, kind: "terminal", outputMode: "verbose", argsDisplay: "inline" },
			read: { enabled: true, kind: "mcp", outputMode: "summary" },
			"": { enabled: true },
			"   ": true,
		},
	}) as ToolDisplayConfigWithCustomOverrides;

	assert.deepEqual(config.customToolOverrides, {
		ide_find_symbol: { enabled: true, kind: "generic", outputMode: "summary", argsDisplay: "auto" },
		agent_gateway: { enabled: true, kind: "generic", outputMode: "preview", argsDisplay: "count" },
		mcp_gateway: { enabled: true, kind: "mcp", outputMode: "hidden", argsDisplay: "details" },
		disabled_tool: { enabled: false, kind: "generic", outputMode: "summary", argsDisplay: "auto" },
		invalid_kind: { enabled: true, kind: "generic", outputMode: "summary", argsDisplay: "auto" },
	});
});

test("enabled generic custom tool override replaces existing extension renderers and leaves other tools alone", async () => {
	const enabledTool: RuntimeTool = {
		name: "ide_find_symbol",
		description: "Find symbols through an IDE index.",
		parameters: {},
		execute: () => {},
		renderCall: () => ({ render: () => ["RAW ENABLED CALL"] }),
		renderResult: () => ({ render: () => ["RAW ENABLED RESULT"] }),
	};
	const disabledTool: RuntimeTool = {
		name: "disabled_noisy_tool",
		description: "Noisy extension tool that should keep its own renderer while disabled.",
		parameters: {},
		execute: () => {},
		renderCall: () => ({ render: () => ["RAW DISABLED CALL"] }),
		renderResult: () => ({ render: () => ["RAW DISABLED RESULT"] }),
	};
	const unlistedTool: RuntimeTool = {
		name: "unlisted_noisy_tool",
		description: "Noisy extension tool that was not explicitly opted in.",
		parameters: {},
		execute: () => {},
		renderCall: () => ({ render: () => ["RAW UNLISTED CALL"] }),
		renderResult: () => ({ render: () => ["RAW UNLISTED RESULT"] }),
	};
	const config = buildConfigWithCustomOverrides({
		ide_find_symbol: { enabled: true, outputMode: "summary", argsDisplay: "count" },
		disabled_noisy_tool: { enabled: false, outputMode: "summary" },
	});
	const { api, eventHandlers } = createExtensionApiStub([enabledTool, disabledTool, unlistedTool]);

	registerToolDisplayOverrides(api, () => config);
	await runLifecycle(eventHandlers);

	assert.equal(renderToText(enabledTool.renderCall?.({ query: "Widget", limit: 5 }, createTheme())), "ide_find_symbol (2 args)");
	assert.equal(renderToolResult(enabledTool, "alpha\nbeta\ngamma\n"), "│ 3 lines returned • ctrl+o to expand");
	assert.equal(renderToText(disabledTool.renderCall?.({}, createTheme())), "RAW DISABLED CALL");
	assert.equal(renderToolResult(disabledTool, "ignored"), "RAW DISABLED RESULT");
	assert.equal(renderToText(unlistedTool.renderCall?.({}, createTheme())), "RAW UNLISTED CALL");
	assert.equal(renderToolResult(unlistedTool, "ignored"), "RAW UNLISTED RESULT");
});

test("custom tool override decorates cross-extension registered definitions before Pi wraps tools", () => {
	const externalTool: RuntimeTool = {
		name: "external_registered_search_tool",
		description: "Search tool registered by another extension.",
		parameters: {},
		execute: () => {},
		renderCall: () => ({ render: () => ["RAW EXTERNAL CALL"] }),
		renderResult: () => ({ render: () => ["RAW EXTERNAL RESULT"] }),
	};
	const config = buildConfigWithCustomOverrides({
		external_registered_search_tool: { enabled: true, outputMode: "summary", argsDisplay: "count" },
	});
	const { api } = createExtensionApiStub([]);

	registerToolDisplayOverrides(api, () => config);
	const registeredTools = createExtensionRunnerWithTools([externalTool]).getAllRegisteredTools();

	assert.equal(registeredTools[0]?.definition, externalTool);
	assert.equal(renderToText(externalTool.renderCall?.({ pattern: "Widget" }, createTheme())), "external_registered_search_tool (1 arg)");
	assert.equal(renderToolResult(externalTool, "alpha\nbeta\ngamma\n"), "│ 3 lines returned • ctrl+o to expand");
});

test("summary custom tool argsDisplay auto preserves original call details", async () => {
	const detailTool: RuntimeTool = {
		name: "original_detail_tool",
		description: "Tool with a useful custom call renderer.",
		parameters: {},
		execute: () => {},
		renderCall: (args: unknown) => ({
			render: () => {
				const argRecord = args as { pattern?: string; path?: string };
				return [`original_detail_tool ${argRecord.pattern ?? ""} in ${argRecord.path ?? "."}`];
			},
		}),
		renderResult: () => ({ render: () => ["RAW DETAIL RESULT"] }),
	};
	const config = buildConfigWithCustomOverrides({
		original_detail_tool: { enabled: true, outputMode: "summary" },
	});
	const { api, eventHandlers } = createExtensionApiStub([detailTool]);

	registerToolDisplayOverrides(api, () => config);
	await runLifecycle(eventHandlers);

	assert.equal(renderToolCall(detailTool, { pattern: "Widget", path: "src/" }), "original_detail_tool Widget in src/");
	assert.equal(renderToolResult(detailTool, "alpha\nbeta\ngamma\n"), "│ 3 lines returned • ctrl+o to expand");
});

test("custom generic details arg display falls back to expanded JSON args", async () => {
	const detailFallbackTool: RuntimeTool = {
		name: "details_arg_tool",
		description: "Tool without its own call renderer.",
		parameters: {},
		execute: () => {},
	};
	const config = buildConfigWithCustomOverrides({
		details_arg_tool: { enabled: true, outputMode: "summary", argsDisplay: "details" },
	});
	const { api, eventHandlers } = createExtensionApiStub([detailFallbackTool]);

	registerToolDisplayOverrides(api, () => config);
	await runLifecycle(eventHandlers);

	assert.equal(renderToolCall(detailFallbackTool, { query: "Widget", limit: 5 }), "details_arg_tool");
	assert.equal(
		renderToolCall(
			detailFallbackTool,
			{ path: "src/index.ts", options: { recursive: true }, tags: ["a", "b"] },
			{ expanded: true },
		),
		'details_arg_tool\n\n{\n  "path": "src/index.ts",\n  "options": {\n    "recursive": true\n  },\n  "tags": [\n    "a",\n    "b"\n  ]\n}',
	);
});

test("custom tool override defaults kind to generic unless the user chooses mcp", async () => {
	const genericTool: RuntimeTool = {
		name: "remote_gateway",
		description: "Calls a remote integration with plain generic rendering.",
		parameters: {},
		execute: () => {},
	};
	const mcpTool: RuntimeTool = {
		name: "remote_gateway_structured",
		description: "Calls a remote integration with user-selected structured rendering.",
		parameters: {},
		execute: () => {},
	};
	const config = buildConfigWithCustomOverrides({
		remote_gateway: { enabled: true, argsDisplay: "count" },
		remote_gateway_structured: { enabled: true, kind: "mcp" },
	});
	const { api, eventHandlers } = createExtensionApiStub([genericTool, mcpTool]);

	registerToolDisplayOverrides(api, () => config);
	await runLifecycle(eventHandlers);

	assert.equal(renderToText(genericTool.renderCall?.({ tool: "read_file", server: "filesystem" }, createTheme())), "remote_gateway (2 args)");
	assert.equal(renderToText(mcpTool.renderCall?.({ tool: "read_file", server: "filesystem" }, createTheme())), "MCP call filesystem:read_file (2 args)");
});

test("custom generic tool override honors per-tool hidden output mode", async () => {
	const quietTool: RuntimeTool = {
		name: "large_payload_tool",
		description: "Produces huge payloads that the user wants hidden.",
		parameters: {},
		execute: () => {},
	};
	const config = buildConfigWithCustomOverrides({
		large_payload_tool: { enabled: true, outputMode: "hidden" },
	});
	const { api, eventHandlers } = createExtensionApiStub([quietTool]);

	registerToolDisplayOverrides(api, () => config);
	await runLifecycle(eventHandlers);

	assert.equal(renderToolResult(quietTool, "secret\nnoisy\noutput\n"), "");
});

test("custom tool overrides ignore missing tools instead of registering phantom tools", async () => {
	const config = buildConfigWithCustomOverrides({
		missing_tool: { enabled: true, outputMode: "summary" },
	});
	const { api, registeredTools, runtimeTools, eventHandlers } = createExtensionApiStub([]);

	registerToolDisplayOverrides(api, () => config);
	await runLifecycle(eventHandlers);

	assert.equal(runtimeTools.some((tool) => tool.name === "missing_tool"), false);
	assert.equal(registeredTools.some((tool) => tool.name === "missing_tool"), false);
});

test("normalizeToolDisplayConfig treats malformed customToolOverrides containers as empty", () => {
	for (const rawCustomOverrides of [null, true, "ide_find_symbol", [], 42]) {
		const config = normalizeToolDisplayConfig({
			customToolOverrides: rawCustomOverrides,
		}) as ToolDisplayConfigWithCustomOverrides;

		assert.deepEqual(config.customToolOverrides, {});
	}
});

test("normalizeToolDisplayConfig preserves supported custom output modes and drops unknown entry fields", () => {
	const config = normalizeToolDisplayConfig({
		customToolOverrides: {
			hidden_tool: { enabled: true, outputMode: "hidden", label: "Ignored Label" },
			summary_tool: { enabled: true, outputMode: "summary", pathFields: ["file_path"] },
			preview_tool: { enabled: true, outputMode: "preview", renderShell: "self" },
		},
	}) as ToolDisplayConfigWithCustomOverrides;

	assert.deepEqual(config.customToolOverrides, {
		hidden_tool: { enabled: true, kind: "generic", outputMode: "hidden", argsDisplay: "auto" },
		summary_tool: { enabled: true, kind: "generic", outputMode: "summary", argsDisplay: "auto" },
		preview_tool: { enabled: true, kind: "generic", outputMode: "preview", argsDisplay: "auto" },
	});
});

test("generic custom tool renderCall handles absent, non-object, and nested arguments safely", async () => {
	const argumentProbe: RuntimeTool = {
		name: "argument_probe",
		description: "Noisy extension tool with unpredictable arguments.",
		parameters: {},
		execute: () => {},
	};
	const config = buildConfigWithCustomOverrides({
		argument_probe: { enabled: true, outputMode: "summary", argsDisplay: "count" },
	});
	const { api, eventHandlers } = createExtensionApiStub([argumentProbe]);

	registerToolDisplayOverrides(api, () => config);
	await runLifecycle(eventHandlers);

	assert.equal(renderToText(argumentProbe.renderCall?.(undefined, createTheme())), "argument_probe (no args)");
	assert.equal(renderToText(argumentProbe.renderCall?.(null, createTheme())), "argument_probe (no args)");
	assert.equal(renderToText(argumentProbe.renderCall?.("raw string args", createTheme())), "argument_probe (no args)");
	assert.equal(renderToText(argumentProbe.renderCall?.(["array", "args"], createTheme())), "argument_probe (no args)");
	assert.equal(
		renderToText(argumentProbe.renderCall?.({ path: "src/index.ts", options: { recursive: true }, tags: ["a", "b"] }, createTheme())),
		"argument_probe (3 args)",
	);
});

test("generic custom tool preview mode supports collapsed previews, expanded previews, partial state, and empty text", async () => {
	const previewTool: RuntimeTool = {
		name: "preview_payload_tool",
		description: "Produces output that should be previewed instead of summarized.",
		parameters: {},
		execute: () => {},
	};
	const config = buildConfigWithCustomOverrides(
		{ preview_payload_tool: { enabled: true, outputMode: "preview" } },
		{ previewLines: 2 },
	);
	const { api, eventHandlers } = createExtensionApiStub([previewTool]);

	registerToolDisplayOverrides(api, () => config);
	await runLifecycle(eventHandlers);

	assert.equal(
		renderToolResult(previewTool, "alpha\nbeta\ngamma\ndelta\n"),
		"alpha\nbeta\n... (2 more lines • ctrl+o to expand)",
	);
	assert.equal(
		renderToolResult(previewTool, "alpha\nbeta\ngamma\ndelta\n", { expanded: true }),
		"alpha\nbeta\ngamma\ndelta",
	);
	assert.equal(renderToolResult(previewTool, "still running", { isPartial: true }), "running...");
	assert.equal(
		renderToolRawResult(previewTool, { content: [{ type: "image", data: "ignored" }], details: {} }),
		"↳ (no output)",
	);
	assert.equal(renderToolRawResult(previewTool, { details: {} }), "↳ (no output)");
});

test("explicit mcp custom tool override interprets MCP proxy argument variants", async () => {
	const customMcpProxy: RuntimeTool = {
		name: "custom_gateway",
		description: "Custom gateway that should render as MCP because the user opted in.",
		parameters: {},
		execute: () => {},
	};
	const config = buildConfigWithCustomOverrides({
		custom_gateway: { enabled: true, kind: "mcp", outputMode: "summary" },
	});
	const { api, eventHandlers } = createExtensionApiStub([customMcpProxy]);

	registerToolDisplayOverrides(api, () => config);
	await runLifecycle(eventHandlers);

	assert.equal(renderToText(customMcpProxy.renderCall?.({}, createTheme())), "MCP status (no args)");
	assert.equal(renderToText(customMcpProxy.renderCall?.({ connect: "filesystem" }, createTheme())), "MCP connect filesystem (1 arg)");
	assert.equal(renderToText(customMcpProxy.renderCall?.({ describe: "read_file", server: "filesystem" }, createTheme())), "MCP describe read_file @filesystem (2 args)");
	assert.equal(renderToText(customMcpProxy.renderCall?.({ search: "browser", server: "exa" }, createTheme())), "MCP search \"browser\" @exa (2 args)");
	assert.equal(renderToText(customMcpProxy.renderCall?.({ server: "filesystem" }, createTheme())), "MCP tools filesystem (1 arg)");
	assert.equal(renderToText(customMcpProxy.renderCall?.({ tool: "read_file", server: "filesystem" }, createTheme())), "MCP call filesystem:read_file (2 args)");
});

test("custom tool override preserves execution contract, parameters, and prepareArguments", async () => {
	const execute = (): string => "executed";
	const prepareArguments = (args: unknown): unknown => args;
	const parameters = { type: "object", properties: { query: { type: "string" } } };
	const contractTool: RuntimeTool = {
		name: "contract_tool",
		description: "Tool with runtime behavior that must survive decoration.",
		parameters,
		execute,
		prepareArguments,
	};
	const config = buildConfigWithCustomOverrides({
		contract_tool: { enabled: true, outputMode: "summary" },
	});
	const { api, eventHandlers } = createExtensionApiStub([contractTool]);

	registerToolDisplayOverrides(api, () => config);
	await runLifecycle(eventHandlers);

	assert.equal(contractTool.execute, execute);
	assert.equal(contractTool.prepareArguments, prepareArguments);
	assert.equal(contractTool.parameters, parameters);
	assert.equal(typeof contractTool.renderCall, "function");
	assert.equal(typeof contractTool.renderResult, "function");
});

test("registerTool decorates before host capture and decorates fresh same-name definitions", () => {
	const capturedTools: RuntimeTool[] = [];
	const eventHandlers: ToolEventHandlers = {};
	const api = {
		registerTool(tool: RuntimeTool): void {
			capturedTools.push({ ...tool });
		},
		on(event: keyof ToolEventHandlers, handler: () => Promise<void> | void): void {
			eventHandlers[event] = handler;
		},
		getAllTools(): RuntimeTool[] {
			return [
				{ name: "read", sourceInfo: { source: "builtin", path: "<builtin:read>" } },
				{ name: "edit", sourceInfo: { source: "builtin", path: "<builtin:edit>" } },
			];
		},
	} as unknown as ExtensionAPI;
	const config = buildConfigWithCustomOverrides({
		fresh_definition_tool: { enabled: true, outputMode: "summary", argsDisplay: "count" },
	});
	registerToolDisplayOverrides(api, () => config);

	const first: RuntimeTool = { name: "fresh_definition_tool", description: "First definition." };
	const second: RuntimeTool = { name: "fresh_definition_tool", description: "Replacement definition." };
	api.registerTool(first as never);
	api.registerTool(second as never);

	const captured = capturedTools.filter((tool) => tool.name === "fresh_definition_tool");
	assert.equal(captured.length, 2);
	assert.equal(typeof captured[0]?.renderCall, "function", "first definition is decorated before capture");
	assert.equal(typeof captured[1]?.renderCall, "function", "fresh same-name definition is decorated independently");
	assert.equal(typeof first.renderResult, "function");
	assert.equal(typeof second.renderResult, "function");
	assert.notEqual(first.renderCall, second.renderCall);
});

test("custom tool registered after lifecycle is decorated when it is explicitly opted in", async () => {
	const config = buildConfigWithCustomOverrides({
		late_custom_tool: { enabled: true, outputMode: "summary", argsDisplay: "count" },
	});
	const { api, eventHandlers } = createExtensionApiStub([]);

	registerToolDisplayOverrides(api, () => config);
	await runLifecycle(eventHandlers);

	const lateTool: RuntimeTool = {
		name: "late_custom_tool",
		description: "Tool registered after lifecycle by another extension.",
		parameters: {},
		execute: () => {},
	};
	(api as unknown as { registerTool(tool: RuntimeTool): void }).registerTool(lateTool);

	assert.equal(typeof lateTool.renderCall, "function");
	assert.equal(typeof lateTool.renderResult, "function");
	assert.equal(renderToText(lateTool.renderCall?.({ query: "late" }, createTheme())), "late_custom_tool (1 arg)");
});
