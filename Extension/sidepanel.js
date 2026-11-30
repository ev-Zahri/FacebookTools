const $ = (id) => document.getElementById(id);
const escapeHtml = (str) =>
  !str
    ? ""
    : String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
const FIELDS = ["maxRequests", "delayMin", "delayMax", "durationMin", "dailyLimit", "breakEvery", "breakMin", "breakMax"];
let current = null;
let timer = null;

// ==========================================
// 1. ADD FRIEND LOGIC (PRESERVED)
// ==========================================

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

function readConfig() {
  const c = {};
  FIELDS.forEach((f) => (c[f] = parseFloat($(f).value) || 0));
  if (c.delayMax < c.delayMin) c.delayMax = c.delayMin;
  if (c.breakMax < c.breakMin) c.breakMax = c.breakMin;
  return c;
}

function fmt(ms) {
  const s = Math.floor(ms / 1000);
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
}

function render() {
  if (!current) return;
  const max = parseFloat($("maxRequests").value) || 1;
  $("sent").textContent = current.sent;
  $("status").textContent = current.message;
  $("bar").style.width = Math.min(100, (current.sent / max) * 100) + "%";
  $("elapsed").textContent = current.startedAt && current.running ? fmt(Date.now() - current.startedAt) : $("elapsed").textContent;
  $("startBtn").disabled = current.running;
  $("stopBtn").disabled = !current.running;
  FIELDS.forEach((f) => ($(f).disabled = current.running));
}

async function send(msg) {
  const tab = await activeTab();
  if (!tab || !/facebook\.com/.test(tab.url || "")) return null;
  try { return await chrome.tabs.sendMessage(tab.id, msg); } catch {}
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
    return await chrome.tabs.sendMessage(tab.id, msg);
  } catch { return null; }
}

async function refresh() {
  const tab = await activeTab();
  const onFb = tab && /facebook\.com/.test(tab.url || "");
  const hint = $("pageHint");
  const dot = $("pageDot");

  if (dot) dot.className = "status-dot " + (onFb ? "ok" : "bad");
  if (hint) hint.textContent = onFb ? "Terhubung ke Facebook" : "Buka facebook.com";

  $("startBtn").disabled = !onFb;
  if ($("startCommentBtn")) $("startCommentBtn").disabled = !onFb;
  if ($("startWarmUpBtn")) $("startWarmUpBtn").disabled = !onFb;
  if (!onFb) return;

  const res = await send({ type: "getStatus" });
  if (res) {
    current = res.state;
    $("daily").textContent = res.daily;
    render();
  } else if (hint) {
    hint.textContent = "Refresh tab FB untuk mengaktifkan";
  }

  const resComment = await send({ type: "getCommentStatus" });
  if (resComment) {
    currentComment = resComment.state;
    if ($("commentDaily")) $("commentDaily").textContent = resComment.daily;
    renderCommentAutomation();
  }

  const resWarmUp = await send({ type: "getWarmUpStatus" });
  if (resWarmUp && resWarmUp.state) {
    currentWarmUp = resWarmUp.state;
    renderWarmUpAutomation();
  }

  updateTemplateBadge();
}

$("startBtn").onclick = async () => {
  const config = readConfig();
  chrome.storage.local.set({ config });
  await send({ type: "start", config });
  setTimeout(refresh, 300);
};

$("stopBtn").onclick = async () => {
  await send({ type: "stop" });
  setTimeout(refresh, 300);
};

async function clearAddFriendRecap() {
  const todayStr = new Date().toISOString().slice(0, 10);
  await chrome.storage.local.set({ daily: { date: todayStr, count: 0 } });
  await send({ type: "clearRecap" });
  if (current) {
    current.sent = 0;
    if (!current.running) {
      current.startedAt = 0;
      current.message = "Siap.";
    }
  }
  $("sent").textContent = "0";
  $("daily").textContent = "0";
  $("bar").style.width = "0%";
  if (!current?.running) {
    $("elapsed").textContent = "00:00";
    $("status").textContent = "Data rekap dibersihkan.";
  }
}

if ($("btnClearRecap")) $("btnClearRecap").onclick = clearAddFriendRecap;
if ($("btnStatClearAddFriend")) $("btnStatClearAddFriend").onclick = clearAddFriendRecap;

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "status") {
    current = msg.state;
    render();
    refresh();
  } else if (msg.type === "commentStatus") {
    currentComment = msg.state;
    renderCommentAutomation();
    refresh();
  } else if (msg.type === "warmUpStatus") {
    currentWarmUp = msg.state;
    renderWarmUpAutomation();
    refresh();
  }
});

chrome.tabs.onActivated.addListener(refresh);
chrome.tabs.onUpdated.addListener((_i, info) => info.status === "complete" && refresh());

// ==========================================
// 2. NAVBAR, MEDIA BLOCKER & TABS NAVIGATION
// ==========================================

function switchTab(targetTab) {
  const isHome = !targetTab || targetTab === "home";
  
  // Toggle home grid view
  const homeGrid = $("view-home-grid");
  if (homeGrid) {
    homeGrid.classList.toggle("active", isHome);
  }

  // Toggle specific feature views
  document.querySelectorAll(".tab-view").forEach((view) => {
    if (view.id === "view-home-grid") return;
    view.classList.toggle("active", !isHome && view.id === `view-${targetTab}`);
  });

  if (targetTab === "auto-comment") updateTemplateBadge();
  if (targetTab === "session-switcher") {
    renderSavedSessions();
    checkCurrentFacebookSession();
  }
  if (targetTab === "warm-up") {
    refresh();
  }
}

// Grid app item click handlers (Home screen)
document.querySelectorAll(".grid-app-item").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.getAttribute("data-target");
    switchTab(target);
    chrome.storage.local.set({ activeNavTab: target });
    refresh();
  });
});

// Back button handlers (Inside feature views)
document.querySelectorAll(".btn-back").forEach((btn) => {
  btn.addEventListener("click", () => {
    switchTab("home");
    chrome.storage.local.set({ activeNavTab: "home" });
  });
});

// Media Blocker (Block Image & Video)
const toggleBlockMedia = $("toggleBlockMedia");
const mediaBlockerBar = $("mediaBlockerBar");
const mediaBlockerHint = $("mediaBlockerHint");

function renderMediaBlockerUI(enabled) {
  if (!toggleBlockMedia || !mediaBlockerBar || !mediaBlockerHint) return;
  toggleBlockMedia.checked = !!enabled;
  mediaBlockerBar.classList.toggle("active", !!enabled);
  mediaBlockerHint.textContent = enabled
    ? "Aktif · Media diblokir (matikan untuk upload)"
    : "Nonaktif · Media dimuat normal";
}

if (toggleBlockMedia) {
  toggleBlockMedia.addEventListener("change", () => {
    const enabled = toggleBlockMedia.checked;
    renderMediaBlockerUI(enabled);
    chrome.runtime.sendMessage({ type: "setMediaBlock", enabled }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        // Fallback direct storage write if SW didn't respond
        chrome.storage.local.set({ blockMedia: enabled });
      }
    });
  });
}

// ==========================================
// 3. SETTINGS (AI PROVIDERS & MODELS)
// ==========================================

const PROVIDER_CONFIG = {
  nvidia: {
    name: "NVIDIA NIM",
    endpoint: "https://integrate.api.nvidia.com/v1/chat/completions",
    models: [
      { id: "nvidia/nemotron-3-ultra-550b-a55b", name: "nvidia/nemotron-3-ultra-550b-a55b" },
      { id: "nvidia/llama-3.1-nemotron-70b-instruct", name: "nvidia/llama-3.1-nemotron-70b-instruct (Cepat & Stabil)" },
      { id: "meta/llama-3.3-70b-instruct", name: "meta/llama-3.3-70b-instruct" },
      { id: "deepseek-ai/deepseek-r1", name: "deepseek-ai/deepseek-r1 (NVIDIA)" },
    ],
    defaultModel: "nvidia/llama-3.1-nemotron-70b-instruct",
    placeholderKey: "nvapi-...",
  },
  openai: {
    name: "OpenAI (ChatGPT)",
    endpoint: "https://api.openai.com/v1/chat/completions",
    models: [
      { id: "gpt-4o-mini", name: "gpt-4o-mini (Cepat, Hemat & Akurat)" },
      { id: "gpt-4o", name: "gpt-4o (Frontier Model)" },
      { id: "gpt-3.5-turbo", name: "gpt-3.5-turbo" },
    ],
    defaultModel: "gpt-4o-mini",
    placeholderKey: "sk-...",
  },
  deepseek: {
    name: "DeepSeek AI",
    endpoint: "https://api.deepseek.com/chat/completions",
    models: [
      { id: "deepseek-chat", name: "deepseek-chat (DeepSeek-V3 / Flash)" },
      { id: "deepseek-reasoner", name: "deepseek-reasoner (DeepSeek-R1)" },
    ],
    defaultModel: "deepseek-chat",
    placeholderKey: "sk-...",
  },
  custom: {
    name: "Custom / OpenRouter",
    endpoint: "",
    models: [],
    defaultModel: "",
    placeholderKey: "API Key...",
  },
};

const settingsBox = $("settingsBox");
const btnSettings = $("btnSettings");
const btnCloseSettings = $("btnCloseSettings");
const btnSaveSettings = $("btnSaveSettings");
const aiProviderSelect = $("aiProvider");
const fieldCustomEndpoint = $("fieldCustomEndpoint");
const aiEndpointInput = $("aiEndpoint");
const aiModelSelect = $("aiModel");
const aiModelCustomInput = $("aiModelCustom");
const aiApiKeyInput = $("aiApiKey");
const backupAiProviderSelect = $("backupAiProvider");
const backupSettingsFields = $("backupSettingsFields");
const fieldBackupCustomEndpoint = $("fieldBackupCustomEndpoint");
const backupAiEndpointInput = $("backupAiEndpoint");
const backupAiModelSelect = $("backupAiModel");
const backupAiModelCustomInput = $("backupAiModelCustom");
const backupAiApiKeyInput = $("backupAiApiKey");
const settingsStatus = $("settingsStatus");

function renderProviderFields(
  providerKey,
  selectedModel,
  { endpointField, modelSelect, modelCustom, keyInput }
) {
  const provider = PROVIDER_CONFIG[providerKey] || PROVIDER_CONFIG.nvidia;

  if (providerKey === "custom") {
    endpointField.classList.remove("hidden");
    modelSelect.classList.add("hidden");
    modelCustom.classList.remove("hidden");
    modelCustom.value = selectedModel || "";
  } else {
    endpointField.classList.add("hidden");
    modelSelect.classList.remove("hidden");
    modelCustom.classList.add("hidden");

    modelSelect.innerHTML = provider.models
      .map((m) => `<option value="${m.id}">${m.name}</option>`)
      .join("");

    if (selectedModel && provider.models.some((m) => m.id === selectedModel)) {
      modelSelect.value = selectedModel;
    } else {
      modelSelect.value = provider.defaultModel;
    }
  }

  keyInput.placeholder = provider.placeholderKey || "API Key...";
}

function renderModelDropdown(providerKey, selectedModel = "") {
  renderProviderFields(providerKey, selectedModel, {
    endpointField: fieldCustomEndpoint,
    modelSelect: aiModelSelect,
    modelCustom: aiModelCustomInput,
    keyInput: aiApiKeyInput,
  });
}

function renderBackupModelDropdown(providerKey, selectedModel = "") {
  if (!providerKey) {
    backupSettingsFields.classList.add("hidden");
    return;
  }
  backupSettingsFields.classList.remove("hidden");
  renderProviderFields(providerKey, selectedModel, {
    endpointField: fieldBackupCustomEndpoint,
    modelSelect: backupAiModelSelect,
    modelCustom: backupAiModelCustomInput,
    keyInput: backupAiApiKeyInput,
  });
}

aiProviderSelect.addEventListener("change", () => {
  renderModelDropdown(aiProviderSelect.value);
});

backupAiProviderSelect.addEventListener("change", () => {
  renderBackupModelDropdown(backupAiProviderSelect.value);
});

btnSettings.addEventListener("click", () => {
  settingsBox.classList.toggle("hidden");
});

btnCloseSettings.addEventListener("click", () => {
  settingsBox.classList.add("hidden");
});

btnSaveSettings.addEventListener("click", async () => {
  const provider = aiProviderSelect.value;
  const key = aiApiKeyInput.value.trim();
  const endpoint = aiEndpointInput.value.trim();
  const model = provider === "custom" ? aiModelCustomInput.value.trim() : aiModelSelect.value;

  if (!key) {
    settingsStatus.textContent = "API Key tidak boleh kosong.";
    settingsStatus.style.color = "var(--danger)";
    return;
  }

  const backupProvider = backupAiProviderSelect.value;
  const backupKey = backupAiApiKeyInput.value.trim();
  const backupEndpoint = backupAiEndpointInput.value.trim();
  const backupModel =
    backupProvider === "custom" ? backupAiModelCustomInput.value.trim() : backupAiModelSelect.value;

  if (backupProvider && !backupKey) {
    settingsStatus.textContent = "Backup API Key tidak boleh kosong jika Backup AI diaktifkan.";
    settingsStatus.style.color = "var(--danger)";
    return;
  }

  await chrome.storage.local.set({
    aiProvider: provider,
    aiApiKey: key,
    aiModel: model,
    aiEndpoint: endpoint,
    nvApiKey: key,
    nvModel: model,
    backupAiProvider: backupProvider,
    backupAiApiKey: backupProvider ? backupKey : "",
    backupAiModel: backupProvider ? backupModel : "",
    backupAiEndpoint: backupProvider ? backupEndpoint : "",
  });

  settingsStatus.textContent = "Pengaturan AI tersimpan.";
  settingsStatus.style.color = "var(--success)";
  setTimeout(() => {
    settingsBox.classList.add("hidden");
    settingsStatus.textContent = "";
  }, 1000);
});

// ==========================================
// 4. REPLY COMMENT FEATURE (NVIDIA NEMOTRON AI)
// ==========================================

const btnGenerateComment = $("btnGenerateComment");
const btnClearComment = $("btnClearComment");
const aiStatus = $("aiStatus");
const commentListContainer = $("commentListContainer");

const DEFAULT_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";
const NVIDIA_API_URL = "https://integrate.api.nvidia.com/v1/chat/completions";

function setAiStatus(msg, isError = false) {
  aiStatus.textContent = msg;
  aiStatus.style.color = isError ? "var(--danger)" : "var(--text-muted)";
}

const MAX_PASTE_PER_VARIATION = 2;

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

let commentCategories = DEFAULT_COMMENT_CATEGORIES.map((c) => ({ ...c }));

function getActiveCategories() {
  const active = commentCategories.filter((c) => c.enabled);
  return active.length ? active : commentCategories.slice(0, 3);
}

function normalizeSavedCommentsMap(raw) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  for (const [catId, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    out[catId] = list
      .map((item) => {
        if (typeof item === "string") return { text: item.trim(), usedCount: 0 };
        if (item && typeof item.text === "string") {
          return { text: item.text.trim(), usedCount: Number(item.usedCount) || 0 };
        }
        return null;
      })
      .filter((x) => x && x.text);
  }
  return out;
}

function normalizeResult(obj) {
  if (!obj) return null;
  const activeCats = getActiveCategories();
  const result = {};
  activeCats.forEach((c) => {
    result[c.id] = [];
  });

  function addVal(catId, val) {
    if (!val) return;
    const rawText = typeof val === "string" ? val : typeof val?.text === "string" ? val.text : "";
    const clean = String(rawText).replace(/^["']|["']$/g, "").trim();
    if (!clean || clean.length <= 1) return;
    if (!result[catId]) result[catId] = [];
    if (!result[catId].some((item) => item.text === clean)) {
      result[catId].push({ text: clean, usedCount: Number(val?.usedCount) || 0 });
    }
  }

  function categorizeKey(k) {
    const lower = String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const cat of commentCategories) {
      const idNorm = cat.id.toLowerCase().replace(/[^a-z0-9]/g, "");
      const nameNorm = cat.name.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (lower === idNorm || lower === nameNorm || lower.includes(idNorm) || idNorm.includes(lower)) {
        return cat.id;
      }
    }
    if (lower.includes("tanggapan") || lower.includes("respon")) return "tanggapan_umum";
    return null;
  }

  function walk(node, parentCat = null) {
    if (!node) return;

    if (Array.isArray(node)) {
      if (!parentCat && node.length >= 2 && node.every((x) => typeof x === "string")) {
        let cursor = 0;
        activeCats.forEach((cat) => {
          const cnt = Math.max(1, Number(cat.count) || 5);
          node.slice(cursor, cursor + cnt).forEach((s) => addVal(cat.id, s));
          cursor += cnt;
        });
        return;
      }
      for (const item of node) {
        walk(item, parentCat);
      }
    } else if (typeof node === "object") {
      const itemCat = categorizeKey(node.kategori || node.category || node.type || node.label || "");
      const itemText = node.text || node.komentar || node.content || node.template || node.jawaban || node.val;
      if (itemCat && itemText && typeof itemText === "string") {
        addVal(itemCat, itemText);
        return;
      }

      for (const [key, val] of Object.entries(node)) {
        const cat = categorizeKey(key) || parentCat;
        walk(val, cat);
      }
    } else if (parentCat && typeof node === "string") {
      addVal(parentCat, node);
    }
  }

  walk(obj);

  const total = Object.values(result).reduce((sum, arr) => sum + arr.length, 0);
  return total > 0 ? result : null;
}

function tryParseWithRepairs(str) {
  if (!str || typeof str !== "string") return null;
  const trimmed = str.trim();
  if (!trimmed) return null;

  // 1. Direct JSON parse
  try {
    const res = JSON.parse(trimmed);
    const norm = normalizeResult(res);
    if (norm) return norm;
  } catch (_) {}

  // 2. Normalize smart quotes to standard quotes
  let cleaned = trimmed
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");

  // Remove comments (// and /* */)
  cleaned = cleaned.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

  // Remove trailing commas before } or ]
  cleaned = cleaned.replace(/,\s*([\}\]])/g, "$1");

  try {
    const res = JSON.parse(cleaned);
    const norm = normalizeResult(res);
    if (norm) return norm;
  } catch (_) {}

  // 3. Convert single quotes around properties/values to double quotes
  let quotesFixed = cleaned.replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, '"$1"');
  quotesFixed = quotesFixed.replace(/,\s*([\}\]])/g, "$1");

  try {
    const res = JSON.parse(quotesFixed);
    const norm = normalizeResult(res);
    if (norm) return norm;
  } catch (_) {}

  // 4. Try repairing truncated JSON by closing brackets/braces
  try {
    let balanced = quotesFixed.trim();
    if (balanced.startsWith("{")) {
      // Count open vs close
      let openBraces = (balanced.match(/\{/g) || []).length;
      let closeBraces = (balanced.match(/\}/g) || []).length;
      let openBrackets = (balanced.match(/\[/g) || []).length;
      let closeBrackets = (balanced.match(/\]/g) || []).length;

      // Close open string if odd quotes
      const quoteCount = (balanced.match(/"/g) || []).length;
      if (quoteCount % 2 !== 0) balanced += '"';

      balanced = balanced.replace(/,\s*$/, "");
      while (closeBrackets < openBrackets) {
        balanced += "]";
        closeBrackets++;
      }
      while (closeBraces < openBraces) {
        balanced += "}";
        closeBraces++;
      }

      const res = JSON.parse(balanced);
      const norm = normalizeResult(res);
      if (norm) return norm;
    }
  } catch (_) {}

  return null;
}

function extractCategoriesFromPlainText(text) {
  if (!text || typeof text !== "string") return null;
  const activeCats = getActiveCategories();
  const result = {};
  activeCats.forEach((c) => {
    result[c.id] = [];
  });
  let currentCategory = null;

  function categorizeKey(k) {
    const lower = String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const cat of commentCategories) {
      const idNorm = cat.id.toLowerCase().replace(/[^a-z0-9]/g, "");
      const nameNorm = cat.name.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (lower === idNorm || lower === nameNorm || lower.includes(idNorm) || lower.includes(nameNorm)) {
        return cat.id;
      }
    }
    return null;
  }

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const foundCat = categorizeKey(line);
    if (foundCat && (line.includes(":") || line.includes("#") || line.includes("*") || line.length < 40)) {
      currentCategory = foundCat;
      if (!result[currentCategory]) result[currentCategory] = [];
      continue;
    }

    if (currentCategory) {
      let clean = line
        .replace(/^(?:[-*•#]+|\d+[\.\)])\s*/, "")
        .replace(/^["']|["'],?$/g, "")
        .replace(/,\s*$/, "")
        .trim();

      if (clean && clean.length > 2 && !clean.startsWith("{") && !clean.startsWith("}") && !clean.startsWith("[") && !clean.startsWith("]")) {
        if (!result[currentCategory].some((x) => x.text === clean)) {
          result[currentCategory].push({ text: clean, usedCount: 0 });
        }
      }
    }
  }

  const total = Object.values(result).reduce((sum, arr) => sum + arr.length, 0);
  return total > 0 ? result : null;
}

function parseJsonFromText(rawText) {
  if (!rawText || !rawText.trim()) throw new Error("Respons AI kosong.");

  console.log("[parseJsonFromText] Raw Text received:", rawText);

  // 0. Clean thinking blocks (<think>...</think> or unclosed <think>...)
  let cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (cleaned.includes("<think>")) {
    const parts = cleaned.split("</think>");
    cleaned = (parts.length > 1 ? parts[parts.length - 1] : cleaned.replace(/<think>[\s\S]*/gi, "")).trim();
  }
  if (!cleaned) cleaned = rawText;

  // 1. Direct or repaired parse on cleaned text
  const directParsed = tryParseWithRepairs(cleaned);
  if (directParsed) return directParsed;

  // 2. Extract from markdown codeblock ```json ... ```
  const codeMatches = [...rawText.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi)];
  for (const match of codeMatches) {
    if (match[1]) {
      const parsed = tryParseWithRepairs(match[1]);
      if (parsed) return parsed;
    }
  }

  // 3. Extract between outermost '{' and '}'
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    const candidate = cleaned.slice(firstBrace, lastBrace + 1);
    const parsed = tryParseWithRepairs(candidate);
    if (parsed) return parsed;
  }

  // 4. Targeted search around category keywords in rawText
  const catIdx = rawText.search(/"salam"|'salam'|salam/i);
  if (catIdx !== -1) {
    const openBrace = rawText.lastIndexOf("{", catIdx);
    if (openBrace !== -1) {
      const finalClose = rawText.lastIndexOf("}");
      if (finalClose !== -1 && finalClose > openBrace) {
        const candidate = rawText.slice(openBrace, finalClose + 1);
        const parsed = tryParseWithRepairs(candidate);
        if (parsed) return parsed;
      }
    }
  }

  // 5. Fallback: Parse from plain text / bullet lists
  const textExtracted = extractCategoriesFromPlainText(cleaned) || extractCategoriesFromPlainText(rawText);
  if (textExtracted) {
    return textExtracted;
  }

  // 6. Fallback: Extract all quoted Indonesian sentences if JSON syntax was broken
  const allQuotes = [...rawText.matchAll(/"([^"\\]{4,120})"/g)]
    .map((m) => m[1].trim())
    .filter((s) => s.length > 3 && !s.includes("{") && !s.includes("}"));

  if (allQuotes.length >= 3) {
    const activeCats = getActiveCategories();
    const quoteRes = {};
    let cursor = 0;
    activeCats.forEach((cat) => {
      const cnt = Math.max(1, Number(cat.count) || 5);
      quoteRes[cat.id] = allQuotes.slice(cursor, cursor + cnt).map((text) => ({ text, usedCount: 0 }));
      cursor += cnt;
    });
    return quoteRes;
  }

  console.error("[parseJsonFromText] All parsing attempts failed for:", rawText);
  const snippet = rawText.replace(/\s+/g, " ").slice(0, 90);
  throw new Error(`Format respons AI tidak memuat JSON yang valid. Teks yang diterima: "${snippet}..."`);
}

function getCategoryTitle(catId) {
  const found = commentCategories.find((c) => c.id === catId);
  if (found) return found.name;
  return catId.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function renderCommentList(rawData) {
  const data = normalizeSavedCommentsMap(rawData);
  const catIds = Object.keys(data).filter((k) => Array.isArray(data[k]) && data[k].length > 0);

  if (!catIds.length) {
    commentListContainer.innerHTML = `
      <div class="empty-state">
        Belum ada komentar. Klik Generate untuk membuat template.
      </div>`;
    return;
  }

  // Order by commentCategories order first, then any extra keys
  const orderedIds = [
    ...commentCategories.map((c) => c.id).filter((id) => catIds.includes(id)),
    ...catIds.filter((id) => !commentCategories.some((c) => c.id === id)),
  ];

  let html = "";
  orderedIds.forEach((catId) => {
    const list = data[catId] || [];
    if (!list.length) return;
    const availCount = list.filter((item) => (item.usedCount || 0) < MAX_PASTE_PER_VARIATION).length;

    html += `
      <div class="category-group">
        <div class="category-header">
          <span class="category-tag">${escapeHtml(getCategoryTitle(catId))}</span>
          <span class="category-count">${availCount}/${list.length} siap</span>
        </div>`;

    list.forEach((item) => {
      const used = Number(item.usedCount) || 0;
      const remaining = Math.max(0, MAX_PASTE_PER_VARIATION - used);
      const badgeClass = remaining === 2 ? "avail-ok" : remaining === 1 ? "avail-warn" : "avail-empty";
      const badgeLabel = remaining > 0 ? `${remaining}/${MAX_PASTE_PER_VARIATION}` : "0/2 Habis";
      const cardClass = remaining === 0 ? "comment-card exhausted" : "comment-card";
      const sanitized = escapeHtml(item.text);

      html += `
        <div class="${cardClass}">
          <div class="comment-text">${sanitized}</div>
          <div class="comment-footer">
            <span class="avail-badge ${badgeClass}" title="Sisa kesempatan paste">${badgeLabel}</span>
            <button class="btn-copy" data-copy="${sanitized}">Salin</button>
          </div>
        </div>`;
    });

    html += `</div>`;
  });

  commentListContainer.innerHTML = html;

  // Add copy listener
  commentListContainer.querySelectorAll(".btn-copy").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const textToCopy = btn.getAttribute("data-copy");
      try {
        await navigator.clipboard.writeText(textToCopy);
        const originalText = btn.textContent;
        btn.textContent = "Tersalin";
        btn.classList.add("copied");
        setTimeout(() => {
          btn.textContent = originalText;
          btn.classList.remove("copied");
        }, 1200);
      } catch (err) {
        btn.textContent = "Gagal";
      }
    });
  });
}

// Category & Variation Configuration UI
const categoryToggleHeader = $("categoryToggleHeader");
const btnToggleCategories = $("btnToggleCategories");
const categoryConfigBox = $("categoryConfigBox");
const categoryConfigList = $("categoryConfigList");
const newCategoryNameInput = $("newCategoryName");
const newCategoryCountInput = $("newCategoryCount");
const btnAddCategory = $("btnAddCategory");
const btnResetCategories = $("btnResetCategories");

function toggleCategorySection() {
  if (!categoryConfigBox) return;
  const isHidden = categoryConfigBox.classList.toggle("hidden");
  if (btnToggleCategories) btnToggleCategories.textContent = isHidden ? "Buka ▾" : "Tutup ▴";
}

if (categoryToggleHeader) categoryToggleHeader.addEventListener("click", toggleCategorySection);
if (btnToggleCategories) {
  btnToggleCategories.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleCategorySection();
  });
}

function renderCommentCategoryDropdown(savedComments = null) {
  const select = $("commentCategory");
  if (!select) return;
  const prevVal = select.value || "all";
  const savedKeys = savedComments ? Object.keys(savedComments).filter((k) => savedComments[k]?.length) : [];

  const visibleCats = commentCategories.filter((c) => c.enabled || savedKeys.includes(c.id));
  const extraCats = savedKeys
    .filter((k) => !commentCategories.some((c) => c.id === k))
    .map((k) => ({ id: k, name: getCategoryTitle(k) }));

  const options = ['<option value="all">Semua Kategori (Acak)</option>'];
  [...visibleCats, ...extraCats].forEach((c) => {
    options.push(`<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`);
  });

  select.innerHTML = options.join("");
  if ([...select.options].some((opt) => opt.value === prevVal)) {
    select.value = prevVal;
  } else {
    select.value = "all";
  }
}

async function persistCategories() {
  await chrome.storage.local.set({ commentCategories });
  const { savedComments } = await chrome.storage.local.get("savedComments");
  renderCommentCategoryDropdown(savedComments);
}

function renderCategoryConfigUI() {
  if (!categoryConfigList) return;
  categoryConfigList.innerHTML = "";

  commentCategories.forEach((cat, idx) => {
    const row = document.createElement("div");
    row.className = "category-config-item";

    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = !!cat.enabled;
    chk.onchange = async () => {
      cat.enabled = chk.checked;
      await persistCategories();
    };

    const label = document.createElement("span");
    label.className = "category-config-name";
    label.textContent = cat.name;
    label.title = cat.name;

    const countInput = document.createElement("input");
    countInput.type = "number";
    countInput.min = "1";
    countInput.max = "20";
    countInput.className = "category-config-count";
    countInput.value = cat.count || 5;
    countInput.title = "Jumlah variasi";
    countInput.onchange = async () => {
      cat.count = Math.max(1, Math.min(20, parseInt(countInput.value, 10) || 5));
      countInput.value = cat.count;
      await persistCategories();
    };

    row.appendChild(chk);
    row.appendChild(label);
    row.appendChild(countInput);

    if (!cat.isDefault) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "category-remove-btn";
      delBtn.textContent = "×";
      delBtn.title = "Hapus kategori custom";
      delBtn.onclick = async () => {
        commentCategories.splice(idx, 1);
        renderCategoryConfigUI();
        await persistCategories();
      };
      row.appendChild(delBtn);
    }

    categoryConfigList.appendChild(row);
  });
}

if (btnAddCategory) {
  btnAddCategory.addEventListener("click", async () => {
    const rawName = (newCategoryNameInput?.value || "").trim();
    const countVal = Math.max(1, Math.min(20, parseInt(newCategoryCountInput?.value, 10) || 5));
    if (!rawName) return;

    const baseId = rawName.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "custom";
    let id = baseId;
    let suffix = 2;
    while (commentCategories.some((c) => c.id === id)) {
      id = `${baseId}_${suffix++}`;
    }

    commentCategories.push({ id, name: rawName, enabled: true, count: countVal, isDefault: false });
    if (newCategoryNameInput) newCategoryNameInput.value = "";
    renderCategoryConfigUI();
    await persistCategories();
    setAiStatus(`Kategori "${rawName}" (${countVal} variasi) ditambahkan.`);
  });
}

if (btnResetCategories) {
  btnResetCategories.addEventListener("click", async () => {
    commentCategories = DEFAULT_COMMENT_CATEGORIES.map((c) => ({ ...c }));
    renderCategoryConfigUI();
    await persistCategories();
    setAiStatus("Kategori dikembalikan ke pengaturan default (3 teratas aktif).");
  });
}

function buildDynamicPrompt() {
  const activeCats = getActiveCategories();
  const totalCount = activeCats.reduce((sum, c) => sum + (Number(c.count) || 5), 0);
  const exampleObj = {};
  const countRules = [];

  activeCats.forEach((cat) => {
    const cnt = Math.max(1, Number(cat.count) || 5);
    exampleObj[cat.id] = Array.from({ length: cnt }, (_, i) => `variasi ${cat.name} ${i + 1}`);
    countRules.push(`- "${cat.id}" (${cat.name}): TEPAT ${cnt} item`);
  });

  return `Anda adalah asisten pembuat template balasan komentar Facebook berbahasa Indonesia.
TUGAS:
Buatkan total ${totalCount} variasi balasan komentar Facebook yang unik, ramah, santun, dan natural dalam format JSON terstruktur seperti contoh berikut:

${JSON.stringify(exampleObj, null, 2)}

ATURAN WAJIB:
1. Setiap kali generate, HASIL HARUS BERBEDA. Jangan mengulang frasa, pola kalimat, atau kombinasi kata yang sama dengan hasil sebelumnya.
2. Jumlah item per kategori WAJIB sesuai:
${countRules.join("\n")}
3. Setiap item harus berupa KALIMAT LENGKAP yang cukup panjang (minimal 6-15 kata), bukan frasa terlalu pendek.
4. Gunakan campuran gaya bahasa Indonesia yang santun, akrab, hangat, dan tidak terkesan bot/spam.
5. Acak urutan variasi setiap generate agar tidak berpola sama.

PENTING:
- Keluarkan HANYA teks JSON murni yang valid tanpa tambahan teks pengantar atau penutup.
- Pastikan JSON dapat di-parse tanpa error.`;
}

// Manual Fallback Elements
const btnToggleManual = $("btnToggleManual");
const manualAiToggleHeader = $("manualAiToggleHeader");
const manualAiContent = $("manualAiContent");
const btnCopyPrompt = $("btnCopyPrompt");
const manualAiInput = $("manualAiInput");
const btnConvertManual = $("btnConvertManual");

function toggleManualSection() {
  if (!manualAiContent) return;
  const isHidden = manualAiContent.classList.toggle("hidden");
  if (btnToggleManual) btnToggleManual.textContent = isHidden ? "Buka ▾" : "Tutup ▴";
  chrome.storage.local.set({ manualAiOpen: !isHidden });
}

if (manualAiToggleHeader) manualAiToggleHeader.addEventListener("click", toggleManualSection);
if (btnToggleManual) {
  btnToggleManual.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleManualSection();
  });
}

if (btnCopyPrompt) {
  btnCopyPrompt.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(buildDynamicPrompt());
      const originalText = btnCopyPrompt.textContent;
      btnCopyPrompt.textContent = "✓ Prompt Tersalin!";
      btnCopyPrompt.style.color = "var(--success)";
      setTimeout(() => {
        btnCopyPrompt.textContent = originalText;
        btnCopyPrompt.style.color = "";
      }, 1500);
    } catch (_) {
      alert("Gagal menyalin otomatis ke clipboard.");
    }
  });
}

if (btnConvertManual) {
  btnConvertManual.addEventListener("click", async () => {
    const rawInput = manualAiInput.value.trim();
    if (!rawInput) {
      setAiStatus("Tempelkan respons teks/JSON dari AI terlebih dahulu.", true);
      manualAiInput.focus();
      return;
    }

    try {
      btnConvertManual.disabled = true;
      setAiStatus("Mengonversi respons AI...");
      const result = parseJsonFromText(rawInput);
      await chrome.storage.local.set({ savedComments: result });
      renderCommentList(result);
      renderCommentCategoryDropdown(result);
      updateTemplateBadge();

      const totalItems = Object.values(result).reduce((sum, arr) => sum + (arr?.length || 0), 0);
      setAiStatus(`Berhasil! ${totalItems} komentar siap digunakan.`);
      manualAiInput.value = "";
    } catch (err) {
      setAiStatus(`Gagal konversi: ${err.message}`, true);
    } finally {
      btnConvertManual.disabled = false;
    }
  });
}

btnGenerateComment.addEventListener("click", async () => {
  const settings = await chrome.storage.local.get(["aiApiKey", "nvApiKey"]);
  const apiKey = settings.aiApiKey || settings.nvApiKey || "";

  if (!apiKey || !apiKey.trim()) {
    setAiStatus("API Key belum diisi. Buka menu pengaturan (ikon gear) atau gunakan Input Manual.", true);
    settingsBox.classList.remove("hidden");
    return;
  }

  try {
    btnGenerateComment.disabled = true;
    btnClearComment.disabled = true;
    setAiStatus("Menghubungi AI (maks 3x retry + backup jika diatur)...");

    const res = await chrome.runtime.sendMessage({
      type: "generateComments",
      useBackupOnFail: true,
      maxRetries: 3,
    });

    if (!res?.ok) {
      throw new Error(res?.error || "Gagal menghubungi AI.");
    }

    renderCommentList(res.savedComments);
    renderCommentCategoryDropdown(res.savedComments);
    updateTemplateBadge();
    const totalItems = Object.values(res.savedComments || {}).reduce((s, a) => s + (a?.length || 0), 0);
    setAiStatus(`Selesai (${res.providerLabel}: ${res.provider}). ${totalItems} variasi siap dipakai!`);
  } catch (error) {
    setAiStatus(`Gagal: ${error.message}`, true);
    if (manualAiContent) {
      manualAiContent.classList.remove("hidden");
      if (btnToggleManual) btnToggleManual.textContent = "Tutup ▴";
    }
  } finally {
    btnGenerateComment.disabled = false;
    btnClearComment.disabled = false;
  }
});

btnClearComment.addEventListener("click", async () => {
  await chrome.storage.local.remove("savedComments");
  renderCommentList(null);
  renderCommentCategoryDropdown(null);
  updateTemplateBadge();
  setAiStatus("Daftar komentar dibersihkan.");
});

// ==========================================
// 5. AUTO COMMENT FEATURE (TIMELINE COMMENT RUNNER)
// ==========================================

const COMMENT_FIELDS = ["commentMaxRequests", "commentDelayMin", "commentDelayMax", "commentDurationMin", "commentDailyLimit"];
let currentComment = null;

async function updateTemplateBadge() {
  const { savedComments } = await chrome.storage.local.get("savedComments");
  const normalized = normalizeSavedCommentsMap(savedComments);
  const selectedCat = $("commentCategory")?.value || "all";
  const keys = selectedCat === "all" ? Object.keys(normalized) : [selectedCat];

  let totalVariations = 0;
  let availVariations = 0;
  let remainingSlots = 0;

  keys.forEach((catId) => {
    const list = normalized[catId] || [];
    totalVariations += list.length;
    list.forEach((item) => {
      const rem = Math.max(0, MAX_PASTE_PER_VARIATION - (Number(item.usedCount) || 0));
      if (rem > 0) {
        availVariations++;
        remainingSlots += rem;
      }
    });
  });

  const infoEl = $("availableTemplatesInfo");
  if (!infoEl) return;

  if (availVariations > 0) {
    infoEl.textContent = `Siap: ${availVariations}/${totalVariations} variasi (${remainingSlots} sisa paste).`;
    infoEl.style.color = availVariations <= 3 ? "#d29922" : "var(--text-muted)";
  } else if (totalVariations > 0) {
    infoEl.textContent = `Semua variasi (${totalVariations}) sudah mencapai batas pakai 2x. Generate ulang di Reply Comment.`;
    infoEl.style.color = "var(--danger)";
  } else {
    infoEl.textContent = `Belum ada template AI. Silakan generate di tab "Reply Comment" terlebih dahulu.`;
    infoEl.style.color = "var(--danger)";
  }
}

function readCommentConfig() {
  const c = {
    maxRequests: parseFloat($("commentMaxRequests").value) || 10,
    delayMin: parseFloat($("commentDelayMin").value) || 5,
    delayMax: parseFloat($("commentDelayMax").value) || 12,
    durationMin: parseFloat($("commentDurationMin").value) || 30,
    dailyLimit: parseFloat($("commentDailyLimit").value) || 30,
    category: $("commentCategory").value || "all",
    autoGenerate: !!$("commentAutoGenerate")?.checked,
  };
  if (c.delayMax < c.delayMin) c.delayMax = c.delayMin;
  return c;
}

function renderCommentAutomation() {
  if (!currentComment) return;
  const max = parseFloat($("commentMaxRequests").value) || 1;
  $("commentSent").textContent = currentComment.sent;
  $("commentStatusText").textContent = currentComment.message;
  $("commentBar").style.width = Math.min(100, (currentComment.sent / max) * 100) + "%";
  $("commentElapsed").textContent =
    currentComment.startedAt && currentComment.running
      ? fmt(Date.now() - currentComment.startedAt)
      : $("commentElapsed").textContent;

  $("startCommentBtn").disabled = currentComment.running;
  $("stopCommentBtn").disabled = !currentComment.running;
  COMMENT_FIELDS.forEach((f) => ($(f).disabled = currentComment.running));
  $("commentCategory").disabled = currentComment.running;
  if ($("commentAutoGenerate")) $("commentAutoGenerate").disabled = currentComment.running;
}

async function getTemplatesForCategory(category) {
  const { savedComments } = await chrome.storage.local.get("savedComments");
  const normalized = normalizeSavedCommentsMap(savedComments);
  const keys = category && category !== "all" ? [category] : Object.keys(normalized);
  const available = [];
  keys.forEach((catId) => {
    (normalized[catId] || []).forEach((item) => {
      if ((item.usedCount || 0) < MAX_PASTE_PER_VARIATION) {
        available.push(item.text);
      }
    });
  });
  return available;
}

$("startCommentBtn").onclick = async () => {
  const config = readCommentConfig();
  const templates = await getTemplatesForCategory(config.category);

  if (!templates.length) {
    $("commentStatusText").textContent =
      "Gagal: Tidak ada variasi tersedia (semua sudah 2x pakai atau kosong). Generate AI dulu!";
    $("commentStatusText").style.color = "var(--danger)";
    return;
  }

  chrome.storage.local.set({ commentConfig: config });
  await send({ type: "startComment", config });
  setTimeout(refresh, 300);
};

$("stopCommentBtn").onclick = async () => {
  await send({ type: "stopComment" });
  setTimeout(refresh, 300);
};

async function clearCommentRecap() {
  const todayStr = new Date().toISOString().slice(0, 10);
  await chrome.storage.local.set({ dailyComments: { date: todayStr, count: 0 } });
  await send({ type: "clearCommentRecap" });
  if (currentComment) {
    currentComment.sent = 0;
    if (!currentComment.running) {
      currentComment.startedAt = 0;
      currentComment.message = "Siap.";
    }
  }
  $("commentSent").textContent = "0";
  $("commentDaily").textContent = "0";
  $("commentBar").style.width = "0%";
  if (!currentComment?.running) {
    $("commentElapsed").textContent = "00:00";
    $("commentStatusText").textContent = "Data rekap dibersihkan.";
  }
}

if ($("btnClearCommentRecap")) $("btnClearCommentRecap").onclick = clearCommentRecap;
if ($("btnStatClearComment")) $("btnStatClearComment").onclick = clearCommentRecap;

$("commentCategory").onchange = () => {
  updateTemplateBadge();
};

if ($("commentAutoGenerate")) {
  $("commentAutoGenerate").onchange = () => {
    chrome.storage.local.set({ commentConfig: readCommentConfig() });
  };
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes.savedComments) {
    const newVal = changes.savedComments.newValue || null;
    renderCommentList(newVal);
    renderCommentCategoryDropdown(newVal);
    updateTemplateBadge();
  }
  if (changes.daily) {
    $("daily").textContent = changes.daily.newValue?.count || 0;
  }
  if (changes.dailyComments) {
    if ($("commentDaily")) $("commentDaily").textContent = changes.dailyComments.newValue?.count || 0;
  }
});

// ==========================================
// 8. SESSION SWITCHER (Task 11: Multi-Session 1-Click Swap, Export/Import)
// ==========================================

let activeFbUserId = null;

async function checkCurrentFacebookSession() {
  const dot = $("sessionCurrentDot");
  const hint = $("sessionCurrentHint");
  if (!dot || !hint) return null;

  try {
    const cookies = await chrome.cookies.getAll({ domain: "facebook.com" });
    const cUser = cookies.find((c) => c.name === "c_user");
    if (cUser && cUser.value) {
      activeFbUserId = cUser.value;
      dot.className = "status-dot ok";
      hint.textContent = `Online · ID: ${cUser.value}`;
      return cUser.value;
    } else {
      activeFbUserId = null;
      dot.className = "status-dot bad";
      hint.textContent = "Belum login di Facebook";
      return null;
    }
  } catch (err) {
    console.warn("Gagal membaca cookie FB:", err);
    dot.className = "status-dot bad";
    hint.textContent = "Izin cookie belum aktif";
    return null;
  }
}

async function renderSavedSessions() {
  const container = $("savedSessionsList");
  const countBadge = $("savedSessionsCount");
  if (!container) return;

  const { fb_sessions = [] } = await chrome.storage.local.get("fb_sessions");
  const currentUserId = await checkCurrentFacebookSession();

  if (countBadge) {
    countBadge.textContent = `${fb_sessions.length} Akun`;
  }

  if (!fb_sessions.length) {
    container.innerHTML = `
      <div class="empty-sessions-hint">
        Belum ada sesi tersimpan.<br/>
        Login ke akun Facebook Anda di browser, masukkan label/username di atas, lalu klik <b>"Simpan Sesi Saat Ini"</b>.
      </div>
    `;
    return;
  }

  container.innerHTML = "";
  fb_sessions.forEach((sess) => {
    const isCurrent = currentUserId && sess.userId === currentUserId;
    const initial = (sess.username || "A").trim().charAt(0).toUpperCase();
    const dateFormatted = sess.savedAt
      ? new Date(sess.savedAt).toLocaleDateString("id-ID", {
          day: "numeric",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "-";

    const card = document.createElement("div");
    card.className = `session-item-card ${isCurrent ? "active-session" : ""}`;
    card.innerHTML = `
      <div class="session-item-left">
        <div class="session-avatar">${initial}</div>
        <div class="session-meta">
          <div class="session-meta-top">
            <span class="session-username" title="${sess.username}">${sess.username}</span>
            ${isCurrent ? '<span class="session-active-badge">● Aktif</span>' : ""}
          </div>
          <span class="session-subtext">ID: ${sess.userId || "-"} · ${dateFormatted}</span>
        </div>
      </div>
      <div class="session-actions">
        ${
          !isCurrent
            ? `<button class="btn btn-switch-session primary sm" data-id="${sess.id}" title="Tukar sesi ke akun ini">⚡ Masuk</button>`
            : `<span class="session-active-badge" style="padding: 4px 8px;">Sedang Aktif</span>`
        }
        <button class="btn-delete-session" data-id="${sess.id}" title="Hapus sesi akun ini">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
          </svg>
        </button>
      </div>
    `;

    const btnSwitch = card.querySelector(".btn-switch-session");
    if (btnSwitch) {
      btnSwitch.addEventListener("click", () => handleSwitchSession(sess.id, btnSwitch));
    }

    const btnDel = card.querySelector(".btn-delete-session");
    if (btnDel) {
      btnDel.addEventListener("click", () => handleDeleteSession(sess.id, sess.username));
    }

    container.appendChild(card);
  });
}

async function handleSaveCurrentSession() {
  const input = $("inputSessionUsername");
  const status = $("sessionSaveStatus");
  if (!input || !status) return;

  const username = input.value.trim();
  if (!username) {
    status.textContent = "⚠️ Harap masukkan username/label akun.";
    status.style.color = "var(--danger)";
    input.focus();
    return;
  }

  status.textContent = "Mengekstrak paket cookie Facebook...";
  status.style.color = "var(--text-muted)";

  try {
    const cookies = await chrome.cookies.getAll({ domain: "facebook.com" });
    const cUser = cookies.find((c) => c.name === "c_user");

    if (!cUser || !cUser.value) {
      status.textContent = "⚠️ Tidak terdeteksi login FB. Silakan login terlebih dahulu di tab Facebook.";
      status.style.color = "var(--danger)";
      return;
    }

    const cleanCookies = cookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
      expirationDate: c.expirationDate,
      storeId: c.storeId,
    }));

    const { fb_sessions = [] } = await chrome.storage.local.get("fb_sessions");

    const existingIdx = fb_sessions.findIndex(
      (s) => s.username.toLowerCase() === username.toLowerCase() || s.userId === cUser.value
    );

    const sessionData = {
      id: existingIdx >= 0 ? fb_sessions[existingIdx].id : "sess_" + Date.now() + "_" + Math.random().toString(36).substr(2, 6),
      username,
      userId: cUser.value,
      cookies: cleanCookies,
      savedAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
    };

    if (existingIdx >= 0) {
      fb_sessions[existingIdx] = sessionData;
    } else {
      fb_sessions.unshift(sessionData);
    }

    await chrome.storage.local.set({ fb_sessions });

    status.textContent = `✓ Sesi "${username}" berhasil disimpan (${cleanCookies.length} cookies).`;
    status.style.color = "var(--success)";
    input.value = "";

    await renderSavedSessions();
    setTimeout(() => {
      status.textContent = "";
    }, 4000);
  } catch (err) {
    console.error("Save session error:", err);
    status.textContent = "⚠️ Gagal menyimpan sesi: " + err.message;
    status.style.color = "var(--danger)";
  }
}

async function handleSwitchSession(sessionId, btnElement) {
  const { fb_sessions = [] } = await chrome.storage.local.get("fb_sessions");
  const target = fb_sessions.find((s) => s.id === sessionId);
  if (!target || !target.cookies || !target.cookies.length) {
    alert("Data sesi tidak ditemukan atau rusak.");
    return;
  }

  const originalText = btnElement ? btnElement.innerHTML : "";
  if (btnElement) {
    btnElement.disabled = true;
    btnElement.textContent = "Beralih...";
  }

  try {
    // 1. Deep Clean: Bersihkan seluruh cookies facebook.com aktif
    const activeCookies = await chrome.cookies.getAll({ domain: "facebook.com" });
    for (const c of activeCookies) {
      const url = (c.secure ? "https://" : "http://") + c.domain.replace(/^\./, "") + (c.path || "/");
      try {
        await chrome.cookies.remove({ url, name: c.name, storeId: c.storeId });
      } catch (_) {}
    }

    // 2. Clear LocalStorage / SessionStorage di tab Facebook untuk mencegah konflik state
    const fbTabs = await chrome.tabs.query({ url: "*://*.facebook.com/*" });
    for (const tab of fbTabs) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            try { localStorage.clear(); } catch (_) {}
            try { sessionStorage.clear(); } catch (_) {}
          },
        });
      } catch (_) {}
    }

    // 3. Injeksi paket cookies target
    for (const c of target.cookies) {
      try {
        const url = (c.secure ? "https://" : "http://") + c.domain.replace(/^\./, "") + (c.path || "/");
        const details = {
          url,
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
        };
        if (c.sameSite && c.sameSite !== "unspecified") details.sameSite = c.sameSite;
        if (c.expirationDate) details.expirationDate = c.expirationDate;
        if (c.storeId) details.storeId = c.storeId;
        await chrome.cookies.set(details);
      } catch (err) {
        console.warn("Set cookie error:", c.name, err);
      }
    }

    // 4. Update lastUsedAt
    target.lastUsedAt = new Date().toISOString();
    await chrome.storage.local.set({ fb_sessions });

    // 5. Reload tab yang sedang dibuka (atau navigasi ke FB)
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab && activeTab.url && activeTab.url.includes("facebook.com")) {
      await chrome.tabs.reload(activeTab.id);
    } else if (activeTab && activeTab.id) {
      await chrome.tabs.update(activeTab.id, { url: "https://www.facebook.com/" });
    } else {
      await chrome.tabs.create({ url: "https://www.facebook.com/" });
    }

    await renderSavedSessions();
  } catch (err) {
    console.error("Switch session error:", err);
    alert("Gagal berganti sesi: " + err.message);
  } finally {
    if (btnElement) {
      btnElement.disabled = false;
      btnElement.innerHTML = originalText;
    }
  }
}

async function handleDeleteSession(sessionId, username) {
  if (!confirm(`Hapus sesi akun "${username}" dari daftar?`)) return;

  const { fb_sessions = [] } = await chrome.storage.local.get("fb_sessions");
  const filtered = fb_sessions.filter((s) => s.id !== sessionId);
  await chrome.storage.local.set({ fb_sessions: filtered });
  await renderSavedSessions();
}

async function handleExportSessions() {
  const { fb_sessions = [] } = await chrome.storage.local.get("fb_sessions");
  if (!fb_sessions.length) {
    alert("Belum ada sesi tersimpan untuk diekspor.");
    return;
  }

  const exportData = {
    app: "Facebook Tools",
    version: "1.3.0",
    exportedAt: new Date().toISOString(),
    totalSessions: fb_sessions.length,
    sessions: fb_sessions,
  };

  const jsonStr = JSON.stringify(exportData, null, 2);
  const blob = new Blob([jsonStr], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const dateStr = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  a.href = url;
  a.download = `fb_sessions_backup_${dateStr}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function handleImportSessions(file) {
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const parsed = JSON.parse(e.target.result);
      let incoming = [];

      if (Array.isArray(parsed)) {
        incoming = parsed;
      } else if (parsed && Array.isArray(parsed.sessions)) {
        incoming = parsed.sessions;
      } else {
        alert("Format file JSON tidak valid. File harus memuat daftar sesi akun.");
        return;
      }

      if (!incoming.length) {
        alert("File JSON tidak memiliki data sesi.");
        return;
      }

      const { fb_sessions = [] } = await chrome.storage.local.get("fb_sessions");
      let addedCount = 0;
      let updatedCount = 0;

      incoming.forEach((item) => {
        if (!item.username || !Array.isArray(item.cookies)) return;

        const existingIdx = fb_sessions.findIndex(
          (s) =>
            (s.id && s.id === item.id) ||
            (s.userId && item.userId && s.userId === item.userId) ||
            s.username.toLowerCase() === item.username.toLowerCase()
        );

        const cleanItem = {
          id: item.id || "sess_" + Date.now() + "_" + Math.random().toString(36).substr(2, 6),
          username: String(item.username).trim(),
          userId: item.userId || (item.cookies.find((c) => c.name === "c_user") || {}).value || "unknown",
          cookies: item.cookies,
          savedAt: item.savedAt || new Date().toISOString(),
          lastUsedAt: item.lastUsedAt || null,
        };

        if (existingIdx >= 0) {
          fb_sessions[existingIdx] = cleanItem;
          updatedCount++;
        } else {
          fb_sessions.push(cleanItem);
          addedCount++;
        }
      });

      await chrome.storage.local.set({ fb_sessions });
      await renderSavedSessions();

      alert(`Berhasil mengimpor sesi!\n- Baru: ${addedCount} akun\n- Diperbarui: ${updatedCount} akun`);
    } catch (err) {
      console.error("Import error:", err);
      alert("Gagal membaca file JSON: " + err.message);
    }
  };
  reader.readAsText(file);
}

function initSessionSwitcherListeners() {
  const btnSave = $("btnSaveSession");
  if (btnSave) btnSave.addEventListener("click", handleSaveCurrentSession);

  const btnRefresh = $("btnRefreshSessionStatus");
  if (btnRefresh) {
    btnRefresh.addEventListener("click", async () => {
      await checkCurrentFacebookSession();
      await renderSavedSessions();
    });
  }

  const btnExport = $("btnExportSessions");
  if (btnExport) btnExport.addEventListener("click", handleExportSessions);

  const btnTrigger = $("btnTriggerImport");
  const fileInput = $("fileImportSessions");
  if (btnTrigger && fileInput) {
    btnTrigger.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", (e) => {
      if (e.target.files && e.target.files[0]) {
        handleImportSessions(e.target.files[0]);
        e.target.value = "";
      }
    });
  }
}

// ==========================================
// 9. AUTO WARM-UP (Pemanasan Akun Anti-Banned)
// ==========================================

let currentWarmUp = null;
const WARM_UP_FIELDS = [
  "warmUpDuration",
  "warmUpPace",
  "warmUpAutoLike",
  "warmUpMaxLikes",
  "warmUpLikeChance",
  "warmUpOpenComments",
];

function readWarmUpConfig() {
  return {
    duration: parseFloat($("warmUpDuration")?.value) || 3,
    pace: $("warmUpPace")?.value || "normal",
    autoLike: !!$("warmUpAutoLike")?.checked,
    maxLikes: parseInt($("warmUpMaxLikes")?.value, 10) || 3,
    likeChance: parseInt($("warmUpLikeChance")?.value, 10) || 35,
    openComments: !!$("warmUpOpenComments")?.checked,
  };
}

function renderWarmUpAutomation() {
  if (!currentWarmUp) return;
  const targetDurationMs =
    currentWarmUp.durationMs || (parseFloat($("warmUpDuration")?.value) || 3) * 60000;
  if ($("warmUpScrolls")) $("warmUpScrolls").textContent = currentWarmUp.scrolls || 0;
  if ($("warmUpLikes")) $("warmUpLikes").textContent = currentWarmUp.likes || 0;
  if ($("warmUpStatusText")) $("warmUpStatusText").textContent = currentWarmUp.message || "Siap.";

  const elapsedMs =
    currentWarmUp.startedAt && currentWarmUp.running ? Date.now() - currentWarmUp.startedAt : 0;
  if ($("warmUpTimer")) {
    $("warmUpTimer").textContent =
      currentWarmUp.startedAt && currentWarmUp.running
        ? fmt(elapsedMs)
        : $("warmUpTimer").textContent;
  }

  const pct = targetDurationMs > 0 ? Math.min(100, (elapsedMs / targetDurationMs) * 100) : 0;
  if ($("warmUpBar")) $("warmUpBar").style.width = pct + "%";

  if ($("startWarmUpBtn")) $("startWarmUpBtn").disabled = currentWarmUp.running;
  if ($("stopWarmUpBtn")) $("stopWarmUpBtn").disabled = !currentWarmUp.running;
  WARM_UP_FIELDS.forEach((f) => {
    if ($(f)) $(f).disabled = currentWarmUp.running;
  });
}

function initWarmUpListeners() {
  const autoLikeCheckbox = $("warmUpAutoLike");
  const likeConfigBox = $("warmUpLikeConfig");
  if (autoLikeCheckbox && likeConfigBox) {
    autoLikeCheckbox.addEventListener("change", () => {
      likeConfigBox.style.display = autoLikeCheckbox.checked ? "grid" : "none";
    });
  }

  const startBtn = $("startWarmUpBtn");
  if (startBtn) {
    startBtn.onclick = async () => {
      const config = readWarmUpConfig();
      await chrome.storage.local.set({ warmUpConfig: config });

      const tab = await activeTab();
      const onFb = tab && /facebook\.com/.test(tab.url || "");
      if (!onFb) {
        if (confirm("Tab aktif bukan Facebook. Ingin membuka beranda Facebook sekarang?")) {
          if (tab && tab.id) {
            await chrome.tabs.update(tab.id, { url: "https://www.facebook.com/" });
          } else {
            await chrome.tabs.create({ url: "https://www.facebook.com/" });
          }
        }
        return;
      }

      await send({ type: "startWarmUp", config });
      setTimeout(refresh, 300);
    };
  }

  const stopBtn = $("stopWarmUpBtn");
  if (stopBtn) {
    stopBtn.onclick = async () => {
      await send({ type: "stopWarmUp" });
      setTimeout(refresh, 300);
    };
  }

  const clearBtn = $("btnStatClearWarmUp");
  if (clearBtn) {
    clearBtn.onclick = async () => {
      const res = await send({ type: "clearWarmUpRecap" });
      if (res && res.state) {
        currentWarmUp = res.state;
        renderWarmUpAutomation();
      } else {
        if ($("warmUpTimer")) $("warmUpTimer").textContent = "00:00";
        if ($("warmUpScrolls")) $("warmUpScrolls").textContent = "0";
        if ($("warmUpLikes")) $("warmUpLikes").textContent = "0";
        if ($("warmUpBar")) $("warmUpBar").style.width = "0%";
      }
    };
  }
}

// ==========================================
// 6. INITIALIZATION
// ==========================================

(async () => {
  const {
    config,
    commentConfig,
    commentCategories: storedCategories,
    aiProvider,
    aiApiKey,
    aiModel,
    aiEndpoint,
    nvApiKey,
    nvModel,
    backupAiProvider,
    backupAiApiKey,
    backupAiModel,
    backupAiEndpoint,
    savedComments,
    blockMedia,
    activeNavTab,
    manualAiOpen,
    warmUpConfig,
  } = await chrome.storage.local.get([
    "config",
    "commentConfig",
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
    "savedComments",
    "blockMedia",
    "activeNavTab",
    "manualAiOpen",
    "warmUpConfig",
  ]);

  if (Array.isArray(storedCategories) && storedCategories.length) {
    commentCategories = storedCategories;
  } else {
    commentCategories = DEFAULT_COMMENT_CATEGORIES.map((c) => ({ ...c }));
    await chrome.storage.local.set({ commentCategories });
  }

  renderCategoryConfigUI();
  renderCommentCategoryDropdown(savedComments || null);

  if (config) FIELDS.forEach((f) => config[f] !== undefined && ($(f).value = config[f]));
  if (commentConfig) {
    if (commentConfig.maxRequests !== undefined) $("commentMaxRequests").value = commentConfig.maxRequests;
    if (commentConfig.delayMin !== undefined) $("commentDelayMin").value = commentConfig.delayMin;
    if (commentConfig.delayMax !== undefined) $("commentDelayMax").value = commentConfig.delayMax;
    if (commentConfig.durationMin !== undefined) $("commentDurationMin").value = commentConfig.durationMin;
    if (commentConfig.dailyLimit !== undefined) $("commentDailyLimit").value = commentConfig.dailyLimit;
    if (commentConfig.category !== undefined && [...$("commentCategory").options].some((o) => o.value === commentConfig.category)) {
      $("commentCategory").value = commentConfig.category;
    }
    if (commentConfig.autoGenerate !== undefined && $("commentAutoGenerate")) {
      $("commentAutoGenerate").checked = !!commentConfig.autoGenerate;
    }
  }

  if (warmUpConfig) {
    if (warmUpConfig.duration !== undefined && $("warmUpDuration")) $("warmUpDuration").value = warmUpConfig.duration;
    if (warmUpConfig.pace !== undefined && $("warmUpPace")) $("warmUpPace").value = warmUpConfig.pace;
    if (warmUpConfig.autoLike !== undefined && $("warmUpAutoLike")) {
      $("warmUpAutoLike").checked = !!warmUpConfig.autoLike;
      if ($("warmUpLikeConfig")) $("warmUpLikeConfig").style.display = warmUpConfig.autoLike ? "grid" : "none";
    }
    if (warmUpConfig.maxLikes !== undefined && $("warmUpMaxLikes")) $("warmUpMaxLikes").value = warmUpConfig.maxLikes;
    if (warmUpConfig.likeChance !== undefined && $("warmUpLikeChance")) $("warmUpLikeChance").value = warmUpConfig.likeChance;
    if (warmUpConfig.openComments !== undefined && $("warmUpOpenComments")) $("warmUpOpenComments").checked = !!warmUpConfig.openComments;
  }

  renderMediaBlockerUI(!!blockMedia);
  initSessionSwitcherListeners();
  initWarmUpListeners();
  switchTab(activeNavTab || "home");
  if (manualAiOpen && manualAiContent) {
    manualAiContent.classList.remove("hidden");
    if (btnToggleManual) btnToggleManual.textContent = "Tutup ▴";
  }

  const activeProvider = aiProvider || "nvidia";
  aiProviderSelect.value = activeProvider;
  renderModelDropdown(activeProvider, aiModel || nvModel || "");

  const activeKey = aiApiKey || nvApiKey || "";
  if (activeKey) aiApiKeyInput.value = activeKey;
  if (aiEndpoint) aiEndpointInput.value = aiEndpoint;

  const activeBackupProvider = backupAiProvider || "";
  backupAiProviderSelect.value = activeBackupProvider;
  renderBackupModelDropdown(activeBackupProvider, backupAiModel || "");
  if (backupAiApiKey) backupAiApiKeyInput.value = backupAiApiKey;
  if (backupAiEndpoint) backupAiEndpointInput.value = backupAiEndpoint;

  if (savedComments) renderCommentList(savedComments);
  await updateTemplateBadge();

  await refresh();
  timer = setInterval(() => {
    render();
    renderCommentAutomation();
    renderWarmUpAutomation();
  }, 1000);
})();
