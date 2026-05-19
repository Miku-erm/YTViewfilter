const api = typeof browser !== "undefined" ? browser : chrome;

const YT_URL_RE = /^https:\/\/www\.youtube\.com\//i;

function isYouTubeUrl(url) {
  return typeof url === "string" && YT_URL_RE.test(url);
}

async function hasContentScript(tabId) {
  try {
    const res = await api.tabs.sendMessage(tabId, { type: "ytvf_ping" });
    return !!(res && res.ok);
  } catch (_) {
    return false;
  }
}

async function injectContentScript(tabId) {
  try {
    await api.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
    });
    return true;
  } catch (_) {
    return false;
  }
}

async function ensureFilterScript(tabId, url) {
  if (!isYouTubeUrl(url)) return;

  const alreadyThere = await hasContentScript(tabId);
  if (alreadyThere) {
    try {
      await api.tabs.sendMessage(tabId, { type: "ytvf_rescan" });
    } catch (_) {
      // Ignore transient tab/message failures.
    }
    return;
  }

  await injectContentScript(tabId);
}

async function ensureOpenYouTubeTabs() {
  const tabs = await api.tabs.query({ url: "https://www.youtube.com/*" });
  for (const tab of tabs) {
    if (typeof tab.id !== "number") continue;
    await ensureFilterScript(tab.id, tab.url || "");
  }
}

api.runtime.onInstalled.addListener(() => {
  ensureOpenYouTubeTabs().catch(() => {});
});

api.runtime.onStartup.addListener(() => {
  ensureOpenYouTubeTabs().catch(() => {});
});

api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  ensureFilterScript(tabId, tab.url || "").catch(() => {});
});

