import { expect, open, test } from "nsh/test";
import { createUpdater } from "./src/state/updates";

const release = { version: "2.0.0", notes: "Changes", canInstall: true, url: "https://example.org/update", shell: false };

function mockApi() {
  return {
    checkForUpdate: async () => release,
    downloadUpdate: async () => {},
    installAndRestart: async () => {},
    installOnQuit: async () => {},
    openUrl: async () => ({ opened: true }),
  };
}

test("shows developer status, persists the startup toggle and opens the release page", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  expect(app.shows("home-btn")).toBe(true);
  expect(app.shows("settings-btn")).toBe(false);
  await app.keyboard.press("mod+,");
  await app.press("settings-nav-updates");
  expect(app.shows("updates-brand-icon")).toBe(true);
  expect(app.texts().join(" ")).toContain("开发模式下不检查更新");
  expect(app.shows("update-check")).toBe(false);
  await app.press("settings-update-startup");
  expect(app.accessibility("settings-update-startup")?.checked).toBe("false");
  await app.press("settings-close-btn");
  await app.keyboard.press("mod+,");
  await app.press("settings-nav-updates");
  expect(app.accessibility("settings-update-startup")?.checked).toBe("false");
  await app.press("update-release-page");
  expect(app.openedUrls()).toContain("https://github.com/syvol/wiredeck/releases/latest");
  await app.press("settings-update-startup");
});

test("download keeps its checked release and requires an explicit installation choice", async () => {
  let checks = 0;
  let installs = 0;
  const updater = createUpdater("1.0.0", {
    ...mockApi(),
    checkForUpdate: async () => { checks++; return release; },
    downloadUpdate: async (progress) => { progress?.({ received: 3, total: 10 }); },
    installOnQuit: async () => { installs++; },
  });
  await updater.check("zh-CN");
  expect(updater.state().phase).toBe("available");
  const download = updater.download();
  const state = updater.state();
  expect(state.phase === "downloading" && state.progress.received).toBe(3);
  await updater.check("en-US");
  await download;
  expect(checks).toBe(1);
  expect(updater.state().phase).toBe("ready");
  expect(installs).toBe(0);
  await updater.install("quit");
  expect(installs).toBe(1);
  expect(updater.state().phase).toBe("scheduled");
});

test("read-only installations use the versioned release page and cannot install in place", async () => {
  let url = "";
  let downloads = 0;
  const updater = createUpdater("1.0.0", {
    ...mockApi(),
    checkForUpdate: async () => ({ ...release, canInstall: false }),
    downloadUpdate: async () => { downloads++; },
    openUrl: async (link) => { url = link; return { opened: true }; },
  });
  await updater.check("en-US");
  await updater.download();
  await updater.openRelease();
  expect(downloads).toBe(0);
  expect(url).toBe("https://github.com/syvol/wiredeck/releases/tag/v2.0.0");
});

test("cancelled downloads can retry, and a failed restart keeps the verified download", async () => {
  let first = true;
  const updater = createUpdater("1.0.0", {
    ...mockApi(),
    downloadUpdate: async (_, options) => {
      if (first) {
        first = false;
        await new Promise<void>((_, reject) => {
          options?.signal?.addEventListener("abort", () => reject(new Error("cancelled")));
        });
      }
    },
    installAndRestart: async () => { throw new Error("permission denied"); },
  });
  await updater.check("zh-CN");
  const download = updater.download();
  updater.cancel();
  await download;
  expect(updater.state().phase).toBe("available");
  expect(updater.error()).toBe("");
  await updater.download();
  await updater.install("restart");
  expect(updater.state().phase).toBe("ready");
  expect(updater.error()).toContain("permission denied");
});

test("an offline check reports failure, retries and distinguishes an up-to-date app", async () => {
  let attempts = 0;
  const updater = createUpdater("1.0.0", {
    ...mockApi(),
    checkForUpdate: async () => {
      if (++attempts === 1) throw new Error("offline");
      return null;
    },
  });
  await updater.check("zh-CN");
  expect(updater.error()).toContain("offline");
  expect(updater.state().phase).toBe("idle");
  await updater.check("zh-CN");
  expect(updater.state().phase).toBe("current");
  expect(updater.error()).toBe("");
  expect(updater.hasUpdate()).toBe(false);
});

test("failed download verification never enables installation", async () => {
  let restarts = 0;
  const updater = createUpdater("1.0.0", {
    ...mockApi(),
    downloadUpdate: async () => { throw new Error("invalid digest"); },
    installAndRestart: async () => { restarts++; },
  });
  await updater.check("zh-CN");
  await updater.download();
  await updater.install("restart");
  expect(restarts).toBe(0);
  expect(updater.hasUpdate()).toBe(true);
  expect(updater.state().phase).toBe("available");
  expect(updater.error()).toContain("invalid digest");
});
