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

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "status") {
    current = msg.state;
    render();
    refresh();
  } else if (msg.type === "commentStatus") {
    currentComment = msg.state;
    renderCommentAutomation();
    refresh();
  }
});

chrome.tabs.onActivated.addListener(refresh);
chrome.tabs.onUpdated.addListener((_i, info) => info.status === "complete" && refresh());

// ==========================================
// 2. NAVBAR, MEDIA BLOCKER & TABS NAVIGATION
// ==========================================

function switchTab(targetTab) {
  document.querySelectorAll(".nav-tab").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-tab") === targetTab);
  });
  document.querySelectorAll(".tab-view").forEach((view) => {
    view.classList.toggle("active", view.id === `view-${targetTab}`);
  });
  if (targetTab === "auto-comment") updateTemplateBadge();
}

document.querySelectorAll(".nav-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    const targetTab = btn.getAttribute("data-tab");
    switchTab(targetTab);
    chrome.storage.local.set({ activeNavTab: targetTab });
    refresh();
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
const settingsStatus = $("settingsStatus");

function renderModelDropdown(providerKey, selectedModel = "") {
  const provider = PROVIDER_CONFIG[providerKey] || PROVIDER_CONFIG.nvidia;

  if (providerKey === "custom") {
    fieldCustomEndpoint.classList.remove("hidden");
    aiModelSelect.classList.add("hidden");
    aiModelCustomInput.classList.remove("hidden");
    aiModelCustomInput.value = selectedModel || "";
  } else {
    fieldCustomEndpoint.classList.add("hidden");
    aiModelSelect.classList.remove("hidden");
    aiModelCustomInput.classList.add("hidden");

    aiModelSelect.innerHTML = provider.models
      .map((m) => `<option value="${m.id}">${m.name}</option>`)
      .join("");

    if (selectedModel && provider.models.some((m) => m.id === selectedModel)) {
      aiModelSelect.value = selectedModel;
    } else {
      aiModelSelect.value = provider.defaultModel;
    }
  }

  aiApiKeyInput.placeholder = provider.placeholderKey || "API Key...";
}

aiProviderSelect.addEventListener("change", () => {
  renderModelDropdown(aiProviderSelect.value);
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

  await chrome.storage.local.set({
    aiProvider: provider,
    aiApiKey: key,
    aiModel: model,
    aiEndpoint: endpoint,
    // Keep backward compatibility
    nvApiKey: key,
    nvModel: model,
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

function normalizeResult(obj) {
  if (!obj) return null;
  const result = { salam: [], tanggapan: [], support: [] };

  function addVal(category, val) {
    if (!val) return;
    const clean = String(val).replace(/^["']|["']$/g, "").trim();
    if (clean && clean.length > 1 && !result[category].includes(clean)) {
      result[category].push(clean);
    }
  }

  function categorizeKey(k) {
    const lower = String(k).toLowerCase();
    if (lower.includes("salam") || lower.includes("sapa") || lower.includes("greet") || lower.includes("pembuka") || lower.includes("intro") || lower.includes("welcome")) {
      return "salam";
    }
    if (lower.includes("tanggapan") || lower.includes("respon") || lower.includes("umum") || lower.includes("reply") || lower.includes("comment") || lower.includes("feedback")) {
      return "tanggapan";
    }
    if (lower.includes("support") || lower.includes("dukung") || lower.includes("apresiasi") || lower.includes("semangat") || lower.includes("closing") || lower.includes("penutup") || lower.includes("appreciat")) {
      return "support";
    }
    return null;
  }

  function walk(node, parentCat = null) {
    if (!node) return;

    if (Array.isArray(node)) {
      if (!parentCat && node.length >= 3 && node.every((x) => typeof x === "string")) {
        const chunk = Math.ceil(node.length / 3);
        node.slice(0, chunk).forEach((s) => addVal("salam", s));
        node.slice(chunk, chunk * 2).forEach((s) => addVal("tanggapan", s));
        node.slice(chunk * 2).forEach((s) => addVal("support", s));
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

  if (result.salam.length || result.tanggapan.length || result.support.length) {
    return result;
  }
  return null;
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
  const result = { salam: [], tanggapan: [], support: [] };
  let currentCategory = null;

  function categorizeKey(k) {
    const lower = String(k).toLowerCase();
    if (lower.includes("salam") || lower.includes("sapa") || lower.includes("greet") || lower.includes("pembuka") || lower.includes("intro") || lower.includes("welcome")) {
      return "salam";
    }
    if (lower.includes("tanggapan") || lower.includes("respon") || lower.includes("umum") || lower.includes("reply") || lower.includes("comment") || lower.includes("feedback")) {
      return "tanggapan";
    }
    if (lower.includes("support") || lower.includes("dukung") || lower.includes("apresiasi") || lower.includes("semangat") || lower.includes("closing") || lower.includes("penutup") || lower.includes("appreciat")) {
      return "support";
    }
    return null;
  }

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const foundCat = categorizeKey(line);
    if (foundCat && (line.includes(":") || line.includes("#") || line.includes("*") || line.length < 35)) {
      currentCategory = foundCat;
      continue;
    }

    if (currentCategory) {
      let clean = line
        .replace(/^(?:[-*•#]+|\d+[\.\)])\s*/, "")
        .replace(/^["']|["'],?$/g, "")
        .replace(/,\s*$/, "")
        .trim();

      if (clean && clean.length > 2 && !clean.startsWith("{") && !clean.startsWith("}") && !clean.startsWith("[") && !clean.startsWith("]")) {
        if (!result[currentCategory].includes(clean)) {
          result[currentCategory].push(clean);
        }
      }
    }
  }

  if (result.salam.length || result.tanggapan.length || result.support.length) {
    return result;
  }
  return null;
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
    const quoteRes = { salam: [], tanggapan: [], support: [] };
    const chunk = Math.ceil(allQuotes.length / 3);
    quoteRes.salam = allQuotes.slice(0, chunk);
    quoteRes.tanggapan = allQuotes.slice(chunk, chunk * 2);
    quoteRes.support = allQuotes.slice(chunk * 2);
    return quoteRes;
  }

  console.error("[parseJsonFromText] All parsing attempts failed for:", rawText);
  const snippet = rawText.replace(/\s+/g, " ").slice(0, 90);
  throw new Error(`Format respons AI tidak memuat JSON yang valid. Teks yang diterima: "${snippet}..."`);
}

function renderCommentList(data) {
  if (!data || (!data.salam?.length && !data.tanggapan?.length && !data.support?.length)) {
    commentListContainer.innerHTML = `
      <div class="empty-state">
        Belum ada komentar. Klik Generate untuk membuat template.
      </div>`;
    return;
  }

  const categories = [
    { key: "salam", title: "Salam" },
    { key: "tanggapan", title: "Tanggapan Umum" },
    { key: "support", title: "Support & Apresiasi" },
  ];

  let html = "";
  categories.forEach((cat) => {
    const list = data[cat.key] || [];
    if (!list.length) return;

    html += `
      <div class="category-group">
        <div class="category-header">
          <span class="category-tag">${cat.title}</span>
          <span class="category-count">${list.length}</span>
        </div>`;

    list.forEach((itemText) => {
      const sanitized = itemText.replace(/"/g, "&quot;");
      html += `
        <div class="comment-card">
          <div class="comment-text">${itemText}</div>
          <div class="comment-footer">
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

const AI_COMMENT_PROMPT = `Anda adalah asisten pembuat template balasan komentar Facebook berbahasa Indonesia.
TUGAS:
Buatkan 15 variasi balasan komentar Facebook yang unik, ramah, santun, dan natural dalam format JSON terstruktur seperti contoh berikut:

{
  "salam": [
    "xxxx",
    "xxxx",
    "xxxx",
    "xxxx",
    "xxxx"
  ],
  "tanggapan": [
    "xxxx",
    "xxxx",
    "xxxx",
    "xxxx",
    "xxxx"
  ],
  "support": [
    "xxxx",
    "xxxx",
    "xxxx",
    "xxxx",
    "xxxx"
  ]
}

ATURAN WAJIB:
1. Setiap kali generate, HASIL HARUS BERBEDA. Jangan mengulang frasa, pola kalimat, atau kombinasi kata yang sama dengan hasil sebelumnya. Gunakan variasi kosakata, gaya bahasa, dan struktur kalimat yang beragam.
2. Setiap elemen (salam, tanggapan, support) WAJIB berisi TEPAT 5 item, dan setiap item harus berupa KALIMAT LENGKAP yang cukup panjang (minimal 8–15 kata), bukan frasa pendek.
3. Gunakan campuran gaya: formal, semi-formal, santai akrab, hangat, dan sedikit humor sopan — agar terasa natural dan tidak monoton.
4. Sesuaikan konteks balasan komentar Facebook: sapaan pembuka, respons terhadap komentar, dan dukungan/ajakan interaksi lanjutan.
5. Variasikan sapaan (Halo, Hai, Selamat pagi/siang/sore/malam, Salam hangat, Kak, teman, sahabat, dll).
6. Variasikan tanggapan (terima kasih, apresiasi pendapat, respons positif, pengakuan, ajakan diskusi).
7. Variasikan support (doa/ harapan baik, ajakan follow/ mampir lagi, apresiasi dukungan, penutup hangat).
8. Pastikan semua kalimat menggunakan bahasa Indonesia yang baku, santun, dan mudah dipahami.
9. Acak urutan variasi setiap generate agar tidak berpola sama.

PENTING:
- Keluarkan HANYA teks JSON murni yang valid tanpa tambahan teks pengantar atau penutup.
- Jangan sertakan tanda kutip di luar struktur JSON.
- Pastikan JSON dapat di-parse tanpa error.
`;

async function callAI(provider = "nvidia", apiKey, modelName, customEndpoint = "", retryCount = 0) {
  let endpoint = customEndpoint;
  if (!endpoint) {
    endpoint = PROVIDER_CONFIG[provider]?.endpoint || "https://integrate.api.nvidia.com/v1/chat/completions";
  }

  try {
    const payload = {
      model: modelName,
      messages: [
        {
          role: "system",
          content: "You are a JSON-only generator assistant. Output strictly a raw JSON object with keys: salam, tanggapan, support. Do not include markdown code fences, think tags, or conversational text. Output must start with { and end with }."
        },
        { role: "user", content: AI_COMMENT_PROMPT }
      ],
      temperature: 0.6,
      top_p: 0.9,
      max_tokens: 2048,
      stream: false,
    };

    if (provider === "openai" || provider === "deepseek") {
      payload.response_format = { type: "json_object" };
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      let errMsg = `HTTP ${response.status}`;
      try {
        const errData = await response.json();
        if (typeof errData.error === "string") {
          errMsg = errData.error;
        } else if (errData.error?.message) {
          errMsg = errData.error.message;
        } else if (errData.detail) {
          errMsg = typeof errData.detail === "string" ? errData.detail : JSON.stringify(errData.detail);
        } else if (errData.message) {
          errMsg = errData.message;
        }
      } catch (_) {}

      if (response.status === 429) {
        throw new Error("API Limit / Kuota habis (HTTP 429). Silakan gunakan 'Input Manual' di bawah atau ganti model di Pengaturan (⚙️).");
      }
      if (response.status === 401) {
        throw new Error("API Key tidak valid (HTTP 401). Periksa kembali API Key Anda di Pengaturan (⚙️).");
      }

      if ((response.status === 503 || errMsg.toLowerCase().includes("overloaded")) && retryCount < 2) {
        setAiStatus(`Server AI sibuk, mencoba ulang (${retryCount + 1}/2)...`);
        await new Promise((r) => setTimeout(r, 2000 * (retryCount + 1)));
        return callAI(provider, apiKey, modelName, customEndpoint, retryCount + 1);
      }

      throw new Error(errMsg);
    }

    const json = await response.json();
    console.log("[AI API Response]", json);

    const choice = json.choices?.[0];
    let rawContent = "";
    if (choice) {
      if (typeof choice.message?.content === "string" && choice.message.content.trim()) {
        rawContent = choice.message.content;
      } else if (typeof choice.message?.reasoning_content === "string" && choice.message.reasoning_content.trim()) {
        rawContent = choice.message.reasoning_content;
      } else if (typeof choice.text === "string" && choice.text.trim()) {
        rawContent = choice.text;
      } else if (typeof choice.delta?.content === "string" && choice.delta.content.trim()) {
        rawContent = choice.delta.content;
      }
    }

    if (!rawContent || !rawContent.trim()) {
      const finishReason = choice?.finish_reason || "unknown";
      throw new Error(`Respons model kosong (finish_reason: "${finishReason}"). Coba gunakan fitur 'Input Manual' di bawah atau ganti model di Pengaturan (⚙️).`);
    }

    return parseJsonFromText(rawContent);
  } catch (err) {
    if (err.message.includes("Failed to fetch")) {
      throw new Error("Koneksi jaringan gagal. Periksa koneksi internet Anda.");
    }
    throw err;
  }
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
      await navigator.clipboard.writeText(AI_COMMENT_PROMPT);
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
      updateTemplateBadge();

      const totalItems =
        (result.salam?.length || 0) + (result.tanggapan?.length || 0) + (result.support?.length || 0);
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
  const settings = await chrome.storage.local.get([
    "aiProvider",
    "aiApiKey",
    "aiModel",
    "aiEndpoint",
    "nvApiKey",
    "nvModel",
  ]);

  const provider = settings.aiProvider || "nvidia";
  const apiKey = settings.aiApiKey || settings.nvApiKey || "";
  const model =
    settings.aiModel ||
    settings.nvModel ||
    (PROVIDER_CONFIG[provider]?.defaultModel || "gpt-4o-mini");
  const endpoint = settings.aiEndpoint || "";

  if (!apiKey || !apiKey.trim()) {
    setAiStatus("API Key belum diisi. Buka menu pengaturan (ikon gear) atau gunakan Input Manual.", true);
    settingsBox.classList.remove("hidden");
    return;
  }

  try {
    btnGenerateComment.disabled = true;
    btnClearComment.disabled = true;
    setAiStatus(`Menghubungi AI (${model.split("/").pop() || model})...`);

    const result = await callAI(provider, apiKey, model, endpoint);
    await chrome.storage.local.set({ savedComments: result });
    renderCommentList(result);
    updateTemplateBadge();
    setAiStatus("Selesai. Komentar berhasil digenerate!");
  } catch (error) {
    setAiStatus(`Gagal: ${error.message}`, true);
    // Auto open manual fallback if API failed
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
  const salamCount = savedComments?.salam?.length || 0;
  const tanggapanCount = savedComments?.tanggapan?.length || 0;
  const supportCount = savedComments?.support?.length || 0;
  const total = salamCount + tanggapanCount + supportCount;

  const infoEl = $("availableTemplatesInfo");
  if (!infoEl) return;

  if (total > 0) {
    infoEl.textContent = `Tersedia ${total} template AI (${salamCount} Salam, ${tanggapanCount} Tanggapan, ${supportCount} Support).`;
    infoEl.style.color = "var(--text-muted)";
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
}

async function getTemplatesForCategory(category) {
  const { savedComments } = await chrome.storage.local.get("savedComments");
  if (!savedComments) return [];
  if (category === "salam") return savedComments.salam || [];
  if (category === "tanggapan") return savedComments.tanggapan || [];
  if (category === "support") return savedComments.support || [];
  return [
    ...(savedComments.salam || []),
    ...(savedComments.tanggapan || []),
    ...(savedComments.support || []),
  ];
}

$("startCommentBtn").onclick = async () => {
  const config = readCommentConfig();
  const templates = await getTemplatesForCategory(config.category);

  if (!templates.length) {
    $("commentStatusText").textContent = "Gagal: Belum ada template AI. Generate di tab Reply Comment dulu!";
    $("commentStatusText").style.color = "var(--danger)";
    return;
  }

  chrome.storage.local.set({ commentConfig: config });
  await send({ type: "startComment", config: { ...config, templates } });
  setTimeout(refresh, 300);
};

$("stopCommentBtn").onclick = async () => {
  await send({ type: "stopComment" });
  setTimeout(refresh, 300);
};

$("commentCategory").onchange = () => {
  updateTemplateBadge();
};

// ==========================================
// 6. INITIALIZATION
// ==========================================

(async () => {
  const {
    config,
    commentConfig,
    aiProvider,
    aiApiKey,
    aiModel,
    aiEndpoint,
    nvApiKey,
    nvModel,
    savedComments,
    blockMedia,
    activeNavTab,
    manualAiOpen,
  } = await chrome.storage.local.get([
    "config",
    "commentConfig",
    "aiProvider",
    "aiApiKey",
    "aiModel",
    "aiEndpoint",
    "nvApiKey",
    "nvModel",
    "savedComments",
    "blockMedia",
    "activeNavTab",
    "manualAiOpen",
  ]);

  if (config) FIELDS.forEach((f) => config[f] !== undefined && ($(f).value = config[f]));
  if (commentConfig) {
    if (commentConfig.maxRequests !== undefined) $("commentMaxRequests").value = commentConfig.maxRequests;
    if (commentConfig.delayMin !== undefined) $("commentDelayMin").value = commentConfig.delayMin;
    if (commentConfig.delayMax !== undefined) $("commentDelayMax").value = commentConfig.delayMax;
    if (commentConfig.durationMin !== undefined) $("commentDurationMin").value = commentConfig.durationMin;
    if (commentConfig.dailyLimit !== undefined) $("commentDailyLimit").value = commentConfig.dailyLimit;
    if (commentConfig.category !== undefined) $("commentCategory").value = commentConfig.category;
  }

  renderMediaBlockerUI(!!blockMedia);
  if (activeNavTab) switchTab(activeNavTab);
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

  if (savedComments) renderCommentList(savedComments);
  await updateTemplateBadge();

  await refresh();
  timer = setInterval(() => {
    render();
    renderCommentAutomation();
  }, 1000);
})();
