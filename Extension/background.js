const MEDIA_BLOCK_RULE_IDS = [1001, 1002, 1003, 1004];

const MEDIA_BLOCK_RULES = [
  {
    id: 1001,
    priority: 1,
    action: { type: "block" },
    condition: {
      initiatorDomains: ["facebook.com", "fbcdn.net"],
      resourceTypes: ["image", "media"],
    },
  },
  {
    id: 1002,
    priority: 1,
    action: { type: "block" },
    condition: {
      initiatorDomains: ["facebook.com", "fbcdn.net"],
      urlFilter: "*://video*.fbcdn.net/*",
      resourceTypes: ["xmlhttprequest", "media", "other"],
    },
  },
  {
    id: 1003,
    priority: 1,
    action: { type: "block" },
    condition: {
      initiatorDomains: ["facebook.com", "fbcdn.net"],
      urlFilter: "*://scontent*.fbcdn.net/*",
      resourceTypes: ["image", "media", "xmlhttprequest", "other"],
    },
  },
  {
    id: 1004,
    priority: 1,
    action: { type: "block" },
    condition: {
      initiatorDomains: ["facebook.com", "fbcdn.net"],
      requestDomains: ["facebook.com", "fbcdn.net", "fbsbx.com"],
      regexFilter: "\\.(mp4|m4v|m4s|webm|mov|avi|flv|m3u8|jpg|jpeg|png|webp|gif|avif|heic)(\\?|$)",
      isUrlFilterCaseSensitive: false,
      resourceTypes: ["xmlhttprequest", "media", "other"],
    },
  },
];

function updateBadge(enabled) {
  chrome.action.setBadgeText({ text: enabled ? "BLK" : "" }).catch(() => {});
  if (enabled) {
    chrome.action.setBadgeBackgroundColor({ color: "#f85149" }).catch(() => {});
  }
}

async function applyMediaBlock(enabled) {
  const isEnabled = !!enabled;
  await chrome.storage.local.set({ blockMedia: isEnabled });

  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: MEDIA_BLOCK_RULE_IDS,
    addRules: isEnabled ? MEDIA_BLOCK_RULES : [],
  });

  updateBadge(isEnabled);

  if (isEnabled) {
    try {
      const tabs = await chrome.tabs.query({ url: "https://*.facebook.com/*" });
      for (const tab of tabs) {
        chrome.tabs.sendMessage(tab.id, { type: "pauseMedia" }, () => void chrome.runtime.lastError);
      }
    } catch (_) {}
  }

  return isEnabled;
}

async function syncMediaBlockFromStorage() {
  try {
    const { blockMedia } = await chrome.storage.local.get("blockMedia");
    const isEnabled = !!blockMedia;
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: MEDIA_BLOCK_RULE_IDS,
      addRules: isEnabled ? MEDIA_BLOCK_RULES : [],
    });
    updateBadge(isEnabled);
  } catch (err) {
    console.error("[MediaBlock Sync Error]", err);
  }
}

chrome.runtime.onInstalled.addListener(syncMediaBlockFromStorage);
chrome.runtime.onStartup.addListener(syncMediaBlockFromStorage);
syncMediaBlockFromStorage();

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "setMediaBlock") {
    applyMediaBlock(msg.enabled)
      .then((enabled) => sendResponse({ ok: true, enabled }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg?.type === "getMediaBlock") {
    chrome.storage.local
      .get("blockMedia")
      .then(({ blockMedia }) => sendResponse({ enabled: !!blockMedia }))
      .catch(() => sendResponse({ enabled: false }));
    return true;
  }
});
