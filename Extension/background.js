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

  if (msg?.type === "generateComments") {
    generateCommentsWithRetry({
      useBackupOnFail: msg.useBackupOnFail !== false,
      maxRetries: msg.maxRetries || 3,
    })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg?.type === "autoGenerateComments") {
    runAutoGenerateLocked()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
});

// ==========================================
// AI COMMENT GENERATOR (RETRY 3x + BACKUP)
// ==========================================

const DEFAULT_COMMENT_CATEGORIES = [
  { id: "salam", name: "Salam", enabled: true, count: 5, isDefault: true },
  { id: "sapaan", name: "Sapaan", enabled: true, count: 5, isDefault: true },
  { id: "tanggapan_umum", name: "Tanggapan Umum", enabled: true, count: 5, isDefault: true },
  { id: "support", name: "Support", enabled: false, count: 5, isDefault: true },
  { id: "apresiasi", name: "Apresiasi", enabled: false, count: 5, isDefault: true },
  { id: "pertanyaan_balik", name: "Pertanyaan Balik", enabled: false, count: 5, isDefault: true },
  { id: "humor_ringan", name: "Humor Ringan", enabled: false, count: 5, isDefault: true },
  { id: "empati_perhatian", name: "Empati & Perhatian", enabled: false, count: 5, isDefault: true },
  { id: "doa_harapan_baik", name: "Doa & Harapan Baik", enabled: false, count: 5, isDefault: true },
  { id: "ucapan_terima_kasih", name: "Ucapan Terima Kasih", enabled: false, count: 5, isDefault: true },
  { id: "penguatan_relasi", name: "Penguatan Relasi", enabled: false, count: 5, isDefault: true },
  { id: "saran_balik", name: "Saran Balik", enabled: false, count: 5, isDefault: true },
  { id: "penghargaan_interaksi", name: "Penghargaan Interaksi", enabled: false, count: 5, isDefault: true },
];

const AI_ENDPOINTS = {
  nvidia: "https://integrate.api.nvidia.com/v1/chat/completions",
  openai: "https://api.openai.com/v1/chat/completions",
  deepseek: "https://api.deepseek.com/chat/completions",
};

const AI_DEFAULT_MODELS = {
  nvidia: "nvidia/llama-3.1-nemotron-70b-instruct",
  openai: "gpt-4o-mini",
  deepseek: "deepseek-chat",
};

function buildAiPrompt(activeCategories) {
  const totalCount = activeCategories.reduce((sum, c) => sum + (Number(c.count) || 5), 0);
  const exampleObj = {};
  const countRules = [];

  activeCategories.forEach((cat) => {
    const cnt = Math.max(1, Number(cat.count) || 5);
    exampleObj[cat.id] = Array.from({ length: cnt }, (_, i) => `variasi ${cat.name} ${i + 1}`);
    countRules.push(`- "${cat.id}" (${cat.name}): TEPAT ${cnt} item`);
  });

  return `Anda adalah asisten pembuat template balasan komentar Facebook berbahasa Indonesia.
TUGAS:
Buatkan total ${totalCount} variasi balasan komentar Facebook yang unik, ramah, santun, dan natural dalam format JSON terstruktur dengan key berikut:

${JSON.stringify(exampleObj, null, 2)}

ATURAN WAJIB:
1. Setiap kali generate, HASIL HARUS BERBEDA. Jangan mengulang frasa, pola kalimat, atau kombinasi kata yang sama dengan hasil sebelumnya.
2. Jumlah item per kategori WAJIB sesuai:
${countRules.join("\n")}
3. Setiap item harus berupa KALIMAT LENGKAP yang natural (minimal 6-15 kata), bukan frasa terlalu pendek.
4. Gunakan campuran gaya bahasa Indonesia yang santun, akrab, hangat, dan tidak terkesan bot/spam.
5. Acak variasi dan struktur kalimat agar tidak berpola sama.

PENTING:
- Keluarkan HANYA teks JSON murni yang valid tanpa tambahan teks pengantar, markdown code fence, atau tag <think>.
- Pastikan JSON dapat di-parse tanpa error.`;
}

function normalizeAiCommentsObject(obj, activeCategories) {
  if (!obj || typeof obj !== "object") return null;
  const result = {};
  activeCategories.forEach((c) => {
    result[c.id] = [];
  });

  const addItem = (catId, val) => {
    const text = typeof val === "string" ? val.trim() : typeof val?.text === "string" ? val.text.trim() : "";
    if (!text || text.length < 3) return;
    if (!result[catId]) result[catId] = [];
    if (!result[catId].some((item) => item.text === text)) {
      result[catId].push({ text, usedCount: 0 });
    }
  };

  if (Array.isArray(obj)) {
    let cursor = 0;
    activeCategories.forEach((cat) => {
      const cnt = Math.max(1, Number(cat.count) || 5);
      obj.slice(cursor, cursor + cnt).forEach((v) => addItem(cat.id, v));
      cursor += cnt;
    });
  } else {
    const findCategoryId = (rawKey) => {
      const lower = String(rawKey).toLowerCase().replace(/[^a-z0-9]/g, "");
      for (const cat of activeCategories) {
        const idNorm = cat.id.toLowerCase().replace(/[^a-z0-9]/g, "");
        const nameNorm = cat.name.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (lower === idNorm || lower === nameNorm || lower.includes(idNorm) || idNorm.includes(lower)) {
          return cat.id;
        }
      }
      return null;
    };

    for (const [k, val] of Object.entries(obj)) {
      const matchedId = findCategoryId(k);
      if (matchedId && Array.isArray(val)) {
        val.forEach((item) => addItem(matchedId, item));
      } else if (val && typeof val === "object" && !Array.isArray(val)) {
        const nested = normalizeAiCommentsObject(val, activeCategories);
        if (nested) return nested;
      }
    }
  }

  const total = Object.values(result).reduce((sum, arr) => sum + arr.length, 0);
  return total > 0 ? result : null;
}

function parseAiJsonFromText(rawText, activeCategories) {
  let clean = String(rawText || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:json)?/gi, "")
    .replace(/```/g, "")
    .trim();

  const tryParse = (str) => {
    try {
      return normalizeAiCommentsObject(JSON.parse(str), activeCategories);
    } catch (_) {
      return null;
    }
  };

  let parsed = tryParse(clean);
  if (parsed) return parsed;

  const firstBrace = clean.indexOf("{");
  const lastBrace = clean.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    parsed = tryParse(clean.slice(firstBrace, lastBrace + 1));
    if (parsed) return parsed;
  }

  const firstBracket = clean.indexOf("[");
  const lastBracket = clean.lastIndexOf("]");
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    parsed = tryParse(clean.slice(firstBracket, lastBracket + 1));
    if (parsed) return parsed;
  }

  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:\d+[\.\)]|[-*•])\s*/, "").replace(/^["']|["'],?$/g, "").trim())
    .filter((l) => l.length >= 8 && !l.startsWith("{") && !l.startsWith("}"));
  if (lines.length >= 3) {
    parsed = normalizeAiCommentsObject(lines, activeCategories);
    if (parsed) return parsed;
  }

  throw new Error("Format respons AI tidak memuat JSON kategori komentar yang valid.");
}

async function callSingleAiProvider(cfg, activeCategories) {
  const provider = cfg.provider || "nvidia";
  const endpoint = cfg.endpoint || AI_ENDPOINTS[provider] || AI_ENDPOINTS.nvidia;
  const model = cfg.model || AI_DEFAULT_MODELS[provider] || "gpt-4o-mini";
  const apiKey = (cfg.apiKey || "").trim();

  if (!apiKey) {
    throw new Error(`API Key untuk ${provider} kosong.`);
  }

  const prompt = buildAiPrompt(activeCategories);
  const keysList = activeCategories.map((c) => c.id).join(", ");
  const payload = {
    model,
    messages: [
      {
        role: "system",
        content: `You are a JSON-only generator assistant. Output strictly a raw JSON object with keys: ${keysList}. No markdown fences, no think tags, no prose.`,
      },
      { role: "user", content: prompt },
    ],
    temperature: 0.7,
    top_p: 0.9,
    max_tokens: 3072,
    stream: false,
  };

  if (provider === "openai" || provider === "deepseek") {
    payload.response_format = { type: "json_object" };
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    let errMsg = `HTTP ${response.status}`;
    try {
      const errJson = JSON.parse(errText);
      errMsg = errJson.error?.message || errJson.message || errJson.detail || errMsg;
    } catch (_) {
      if (errText) errMsg = errText.slice(0, 140);
    }
    throw new Error(`${provider}: ${errMsg}`);
  }

  const data = await response.json();
  const choice = data.choices?.[0];
  const rawContent =
    choice?.message?.content ||
    choice?.message?.reasoning_content ||
    choice?.text ||
    choice?.delta?.content ||
    "";

  if (!rawContent.trim()) {
    throw new Error(`${provider}: Respons model kosong.`);
  }

  return parseAiJsonFromText(rawContent, activeCategories);
}

const bgSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function generateCommentsWithRetry({ useBackupOnFail = true, maxRetries = 3 } = {}) {
  const stored = await chrome.storage.local.get([
    "commentCategories",
    "aiProvider",
    "aiApiKey",
    "aiModel",
    "aiEndpoint",
    "nvApiKey",
    "nvModel",
    "backupAiProvider",
    "backupAiApiKey",
    "backupAiModel",
    "backupAiEndpoint",
  ]);

  const categories =
    Array.isArray(stored.commentCategories) && stored.commentCategories.length
      ? stored.commentCategories
      : DEFAULT_COMMENT_CATEGORIES;
  let activeCategories = categories.filter((c) => c.enabled);
  if (!activeCategories.length) {
    activeCategories = categories.slice(0, 3);
  }

  const primaryCfg = {
    provider: stored.aiProvider || "nvidia",
    apiKey: stored.aiApiKey || stored.nvApiKey || "",
    model: stored.aiModel || stored.nvModel || "",
    endpoint: stored.aiEndpoint || "",
  };

  const providersToTry = [{ label: "Utama", cfg: primaryCfg }];

  if (useBackupOnFail && stored.backupAiProvider && stored.backupAiApiKey) {
    providersToTry.push({
      label: "Backup",
      cfg: {
        provider: stored.backupAiProvider,
        apiKey: stored.backupAiApiKey,
        model: stored.backupAiModel || "",
        endpoint: stored.backupAiEndpoint || "",
      },
    });
  }

  let lastError = null;
  for (const target of providersToTry) {
    if (!target.cfg.apiKey.trim()) continue;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const savedComments = await callSingleAiProvider(target.cfg, activeCategories);
        await chrome.storage.local.set({ savedComments });
        return {
          ok: true,
          savedComments,
          providerLabel: target.label,
          provider: target.cfg.provider,
          attempt,
        };
      } catch (err) {
        lastError = err;
        console.warn(`[AutoGenerate] ${target.label} (${target.cfg.provider}) attempt ${attempt}/${maxRetries} failed:`, err?.message);
        if (attempt < maxRetries) {
          await bgSleep(1000);
        }
      }
    }
  }

  throw lastError || new Error("API Key belum diatur.");
}

let inFlightAutoGenerate = null;
function runAutoGenerateLocked() {
  if (!inFlightAutoGenerate) {
    inFlightAutoGenerate = generateCommentsWithRetry({ useBackupOnFail: true, maxRetries: 3 }).finally(() => {
      inFlightAutoGenerate = null;
    });
  }
  return inFlightAutoGenerate;
}
