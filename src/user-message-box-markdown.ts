import type { MarkdownOptions } from "@earendil-works/pi-tui";
import { isRecord } from "./tool-metadata.js";

interface MarkdownLike {
  text?: unknown;
  theme?: unknown;
  defaultTextStyle?: unknown;
  options?: unknown;
}

export type UserMessageMarkdownOptions = Pick<
  MarkdownOptions,
  | "preserveOrderedListMarkers"
  | "preserveBackslashEscapes"
  | "transform"
  | "renderLatex"
>;

export interface UserMessageMarkdownState {
  text: string;
  theme: unknown;
  defaultTextStyle?: Record<string, unknown>;
  options?: UserMessageMarkdownOptions;
  outputPad?: number;
}

const DEFAULT_USER_MESSAGE_OUTPUT_PAD = 1;

function sanitizeDefaultTextStyle(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const { bgColor: _bgColor, ...rest } = value;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

function sanitizeMarkdownOptions(
  value: unknown,
): UserMessageMarkdownOptions | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const options: UserMessageMarkdownOptions = {};
  if (typeof value.preserveOrderedListMarkers === "boolean") {
    options.preserveOrderedListMarkers = value.preserveOrderedListMarkers;
  }
  if (typeof value.preserveBackslashEscapes === "boolean") {
    options.preserveBackslashEscapes = value.preserveBackslashEscapes;
  }
  if (typeof value.transform === "function") {
    // This is Pi TUI's private Markdown options object; callability is the runtime-verifiable contract.
    options.transform = value.transform as NonNullable<MarkdownOptions["transform"]>;
  }
  if (typeof value.renderLatex === "boolean") {
    options.renderLatex = value.renderLatex;
  }

  return Object.keys(options).length > 0 ? options : undefined;
}

export function extractUserMessageOutputPad(userMessage: unknown): number {
  if (!isRecord(userMessage)) {
    return DEFAULT_USER_MESSAGE_OUTPUT_PAD;
  }

  const outputPad = userMessage.outputPad;
  return typeof outputPad === "number"
    && Number.isSafeInteger(outputPad)
    && outputPad >= 0
    ? outputPad
    : DEFAULT_USER_MESSAGE_OUTPUT_PAD;
}

function isMarkdownLike(value: unknown): value is MarkdownLike {
  return isRecord(value) && typeof value.text === "string" && value.theme !== undefined;
}

function findMarkdownChild(value: unknown): MarkdownLike | undefined {
  if (isMarkdownLike(value)) {
    return value;
  }
  if (!isRecord(value)) {
    return undefined;
  }

  const children = Array.isArray(value.children) ? value.children : [];
  for (const child of children) {
    const markdownChild = findMarkdownChild(child);
    if (markdownChild) {
      return markdownChild;
    }
  }

  return undefined;
}

export function extractUserMessageMarkdownState(
  userMessage: unknown,
): UserMessageMarkdownState | undefined {
  const markdownChild = findMarkdownChild(userMessage);
  if (!markdownChild || typeof markdownChild.text !== "string") {
    return undefined;
  }

  return {
    text: markdownChild.text,
    theme: markdownChild.theme,
    defaultTextStyle: sanitizeDefaultTextStyle(markdownChild.defaultTextStyle),
    options: sanitizeMarkdownOptions(markdownChild.options),
    outputPad: extractUserMessageOutputPad(userMessage),
  };
}
