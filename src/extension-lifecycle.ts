import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Register an idempotent cleanup for every extension-runtime shutdown. */
export function onSessionShutdownCleanup(
  pi: ExtensionAPI,
  cleanup: () => void,
): void {
  let cleanedUp = false;

  pi.on("session_shutdown", async () => {
    if (cleanedUp) {
      return;
    }

    cleanedUp = true;
    cleanup();
  });
}
