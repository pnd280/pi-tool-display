import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import {
  loadToolDisplayConfig,
  normalizeToolDisplayConfig,
  saveToolDisplayConfig,
} from "./config-store.ts";
import {
  applyCapabilityConfigGuards,
  detectToolDisplayCapabilities,
  type ToolDisplayCapabilities,
} from "./capabilities.ts";
import { registerToolDisplayOverrides } from "./tool-overrides.ts";
import { disposeAll, resetDisposed } from "./disposable.ts";
import { onSessionShutdownCleanup } from "./extension-lifecycle.ts";
import { registerThinkingLabeling } from "./thinking-label.ts";
import registerNativeUserMessageBox from "./user-message-box-native.ts";
import {
  BUILT_IN_TOOL_OVERRIDE_NAMES,
  type ConfigLoadResult,
  type ToolDisplayConfig,
} from "./types.ts";

function ownershipChanged(
  previous: ToolDisplayConfig,
  next: ToolDisplayConfig,
): boolean {
  return BUILT_IN_TOOL_OVERRIDE_NAMES.some(
    (toolName) =>
      previous.registerToolOverrides[toolName] !==
      next.registerToolOverrides[toolName],
  );
}

export default function toolDisplayExtension(
  pi: ExtensionAPI,
  initial: ConfigLoadResult = loadToolDisplayConfig(),
): void {
  if (!initial.config.enabled) {
    return;
  }

  resetDisposed();

  onSessionShutdownCleanup(pi, disposeAll);

  let config: ToolDisplayConfig = initial.config;
  let pendingLoadError = initial.error;
  let capabilities: ToolDisplayCapabilities = {
    hasMcpTooling: false,
    hasRtkOptimizer: false,
  };
  let capabilitiesCwd: string | undefined;
  let effectiveConfig = applyCapabilityConfigGuards(config, capabilities);

  const refreshCapabilities = (
    ctx?: { cwd?: string },
    force = false,
  ): void => {
    const cwd = typeof ctx?.cwd === "string" && ctx.cwd.length > 0
      ? ctx.cwd
      : process.cwd();
    if (!force && capabilitiesCwd === cwd) {
      return;
    }

    capabilities = detectToolDisplayCapabilities(pi, cwd);
    capabilitiesCwd = cwd;
    effectiveConfig = applyCapabilityConfigGuards(config, capabilities);
  };

  const getConfig = (): ToolDisplayConfig => config;
  const getCapabilities = (): ToolDisplayCapabilities => capabilities;
  const getEffectiveConfig = (): ToolDisplayConfig => effectiveConfig;

  const setConfig = (
    next: ToolDisplayConfig,
    ctx: ExtensionCommandContext,
  ): void => {
    const normalized = normalizeToolDisplayConfig(next);
    const requiresReload = ownershipChanged(config, normalized);
    config = normalized;
    effectiveConfig = applyCapabilityConfigGuards(config, capabilities);

    const saved = saveToolDisplayConfig(normalized);
    if (!saved.success && saved.error) {
      ctx.ui.notify(saved.error, "error");
    }

    if (requiresReload) {
      ctx.ui.notify(
        "Tool ownership updates apply after /reload.",
        "warning",
      );
    }
  };

  registerToolDisplayOverrides(pi, getEffectiveConfig);
  registerNativeUserMessageBox(pi, getConfig);
  registerThinkingLabeling(pi);

  pi.registerCommand("tool-display", {
    description: "Configure tool output rendering (OpenCode-style)",
    handler: async (args, ctx) => {
      refreshCapabilities(ctx, true);
      const { runToolDisplayCommandHandler } = await import("./config-modal.ts");
      await runToolDisplayCommandHandler(args, ctx, { getConfig, setConfig, getCapabilities });
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    refreshCapabilities(ctx);
    if (pendingLoadError) {
      ctx.ui.notify(pendingLoadError, "warning");
      pendingLoadError = undefined;
    }
  });

  pi.on("before_agent_start", async (_event, ctx) => {
    refreshCapabilities(ctx);
  });
}
