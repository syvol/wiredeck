import { cleanup, signal } from "nsh";
import { InteropApi, type ApifoxSession } from "wiredeck-native";
import { tr } from "../i18n";

// Scoped to an open settings pane or export dialog. Only a native session
// crosses the bridge when restoring a token. Never prefill the input with it.
export function createApifoxCredentials(onRestore?: (session: ApifoxSession) => void) {
  const saved = signal<ApifoxSession | null>(null);
  const draft = signal("");
  const pending = signal(false);
  const store = signal<"loading" | "ready" | "unavailable">("loading");
  const error = signal("");
  let closed = false;

  cleanup(() => {
    closed = true;
    draft.set("");
    saved()?.dispose();
    saved.set(null);
  });

  async function run(task: () => Promise<void>) {
    if (pending() || closed) return;
    pending.set(true);
    error.set("");
    try {
      await task();
    } catch (err) {
      if (!closed) error.set(String(err));
    } finally {
      if (!closed) pending.set(false);
    }
  }

  function replace(session: ApifoxSession | null) {
    saved()?.dispose();
    if (closed) session?.dispose();
    else saved.set(session);
  }

  function load() {
    return run(async () => {
      store.set("loading");
      try {
        const session = await InteropApi.savedApifoxSession();
        replace(session);
        if (closed) return;
        store.set("ready");
        if (session) onRestore?.(session);
      } catch (err) {
        if (!closed) store.set("unavailable");
        throw err;
      }
    });
  }

  function remove() {
    return run(async () => {
      await InteropApi.deleteApifoxToken();
      replace(null);
    });
  }

  // In the export dialog the project lookup also populates the destination list.
  // A failed lookup must never replace a working token.
  function useDraft(remember: boolean, connect?: (session: ApifoxSession) => Promise<boolean>) {
    return run(async () => {
      const session = InteropApi.apifoxSession(draft());
      if (connect) {
        if (!await connect(session)) return;
      } else {
        const projects = JSON.parse(await session.request("projects", "", ""));
        if (!Array.isArray(projects)) throw new Error(tr("项目列表格式异常", "Unexpected project list"));
      }
      if (closed) return;
      if (connect) draft.set("");
      if (remember) {
        await session.save();
        replace(session);
        if (!closed) draft.set("");
      }
    });
  }

  void load();
  return { saved, draft, pending, store, error, load, remove, useDraft };
}
