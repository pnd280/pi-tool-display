import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadToolDisplayConfig } from "./src/config-store.ts";

const initialConfig = loadToolDisplayConfig();

let toolDisplayExtension: (pi: ExtensionAPI) => void;
if (!initialConfig.config.enabled) {
  toolDisplayExtension = () => {};
} else {
  const { default: initializeToolDisplayExtension } = await import("./src/index.ts");
  toolDisplayExtension = (pi) => initializeToolDisplayExtension(pi, initialConfig);
}

export default toolDisplayExtension;
