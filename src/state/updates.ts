import { computed, openUrl, signal } from "nsh";
import {
  checkForUpdate,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
  shellInfo,
  type AppUpdate,
  type UpdateProgress,
} from "nsh/updater";

const nativeUpdater = { checkForUpdate, downloadUpdate, installAndRestart, installOnQuit, openUrl };
type UpdateState =
  | { phase: "idle" | "checking" | "current" | "development" }
  | { phase: "available" | "ready" | "installing" | "scheduled"; update: AppUpdate }
  | { phase: "downloading"; update: AppUpdate; progress: UpdateProgress };

// NSH downloads the result of its last check. Keep one session across projects
// and never replace that result while a transfer or installation is pending.
export function createUpdater(version: string | null, api = nativeUpdater) {
  const state = signal<UpdateState>({ phase: version ? "idle" : "development" });
  const hasUpdate = computed(() => {
    const current = state();
    return "update" in current && current.phase !== "scheduled";
  });
  const error = signal("");
  let transfer: AbortController | undefined;

  async function check(locale: string) {
    if (!version || !["idle", "current", "available"].includes(state().phase)) return;
    state.set({ phase: "checking" });
    error.set("");
    try {
      const update = await api.checkForUpdate({ locale });
      state.set(update ? { phase: "available", update } : { phase: "current" });
    } catch (err) {
      state.set({ phase: "idle" });
      error.set(String(err));
    }
  }

  async function download() {
    const current = state();
    if (current.phase !== "available" || !current.update.canInstall) return;
    const { update } = current;
    const controller = new AbortController();
    transfer = controller;
    error.set("");
    state.set({ phase: "downloading", update, progress: { received: 0 } });
    try {
      await api.downloadUpdate((progress) => {
        if (transfer === controller) state.set({ phase: "downloading", update, progress });
      }, { signal: controller.signal });
      state.set({ phase: "ready", update });
    } catch (err) {
      state.set(current);
      if (!controller.signal.aborted) error.set(String(err));
    } finally {
      transfer = undefined;
    }
  }

  async function install(when: "restart" | "quit") {
    const current = state();
    if (current.phase !== "ready") return;
    error.set("");
    state.set({ phase: "installing", update: current.update });
    try {
      if (when === "restart") {
        await api.installAndRestart();
      } else {
        await api.installOnQuit();
        state.set({ phase: "scheduled", update: current.update });
      }
    } catch (err) {
      state.set(current);
      error.set(String(err));
    }
  }

  async function openRelease() {
    // A read-only installation needs the platform installer, not the raw update archive.
    const current = state();
    const suffix = "update" in current ? "tag/v" + encodeURIComponent(current.update.version) : "latest";
    const url = "https://github.com/syvol/wiredeck/releases/" + suffix;
    error.set("");
    try {
      const { opened } = await api.openUrl(url);
      if (!opened) error.set(url);
    } catch (err) {
      error.set(String(err));
    }
  }

  return { version, state, hasUpdate, error, check, download, cancel: () => transfer?.abort(), install, openRelease };
}

export const updates = createUpdater(shellInfo().version ?? null);
