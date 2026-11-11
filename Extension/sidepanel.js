const $ = (id) => document.getElementById(id);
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
// 2. NAVBAR & TABS NAVIGATION
// ==========================================

document.querySelectorAll(".nav-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".nav-tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-view").forEach((view) => view.classList.remove("active"));

    btn.classList.add("active");
    const targetTab = btn.getAttribute("data-tab");
    const targetView = $(`view-${targetTab}`);
    if (targetView) targetView.classList.add("active");
    if (targetTab === "auto-comment") updateTemplateBadge();
  });
});

// ==========================================
// 3. SETTINGS (NVIDIA API KEY & MODEL)
// ==========================================

const settingsBox = $("settingsBox");
const btnSettings = $("btnSettings");
const btnCloseSettings = $("btnCloseSettings");
const btnSaveSettings = $("btnSaveSettings");
const nvApiKeyInput = $("nvApiKey");
const nvModelSelect = $("nvModel");
const settingsStatus = $("settingsStatus");

btnSettings.addEventListener("click", () => {
  settingsBox.classList.toggle("hidden");
});

btnCloseSettings.addEventListener("click", () => {
  settingsBox.classList.add("hidden");
});

btnSaveSettings.addEventListener("click", async () => {
  const key = nvApiKeyInput.value.trim();
  const model = nvModelSelect.value;
  if (!key) {
    settingsStatus.textContent = "API Key tidak boleh kosong.";
    settingsStatus.style.color = "var(--danger)";
    return;
  }
  await chrome.storage.local.set({ nvApiKey: key, nvModel: model });
  settingsStatus.textContent = "Pengaturan tersimpan.";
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

function parseJsonFromText(rawText) {
  if (!rawText) throw new Error("Respons AI kosong.");

  // 1. Direct JSON parse
  try {
    return JSON.parse(rawText.trim());
  } catch (_) {}

  // 2. Extract from markdown codeblock ```json ... ```
  const codeBlockMatch = rawText.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (codeBlockMatch && codeBlockMatch[1]) {
    try {
      return JSON.parse(codeBlockMatch[1].trim());
    } catch (_) {}
  }

  // 3. Extract between first '{' and last '}'
  const firstBrace = rawText.indexOf("{");
  const lastBrace = rawText.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    const candidate = rawText.slice(firstBrace, lastBrace + 1);
    try {
      return JSON.parse(candidate);
    } catch (_) {}
  }

  throw new Error("Format respons AI tidak memuat JSON yang valid.");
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

async function callNvidiaAI(apiKey, modelName = DEFAULT_MODEL, retryCount = 0) {
  const prompt = `Anda adalah asisten spesialis merespons postingan Facebook berbahasa Indonesia.
Buat variasi jawaban komentar yang natural, santun, luwes, ramah dan bisa gunakan kata gaul yang sopan seperti orang indonesi.
Output WAJIB HANYA berupa JSON valid tanpa markdown, tanpa teks pembuka atau penutup.

Format JSON yang wajib diikuti:
{
  "salam": [
    "Template sapaan 1",
    "Template sapaan 2",
    "Template sapaan 3"
  ],
  "tanggapan": [
    "Template tanggapan umum 1",
    "Template tanggapan umum 2",
    "Template tanggapan umum 3"
  ],
  "support": [
    "Template apresiasi atau semangat 1",
    "Template apresiasi atau semangat 2",
    "Template apresiasi atau semangat 3"
  ]
}

Ketentuan:
- "salam": 5 variasi sapaan ramah untuk pembuka Facebook.
- "tanggapan": 5 variasi respon umum interaktif.
- "support": 5 variasi apresiasi, semangat, atau terima kasih.
- Gunakan bahasa Indonesia natural.`;

  try {
    const response = await fetch(NVIDIA_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: modelName,
        messages: [
          { role: "user", content: prompt }
        ],
        temperature: 0.7,
        top_p: 0.95,
        max_tokens: 2048,
        stream: false,
      }),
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

      // If service overloaded or 503, retry up to 2 times automatically
      if ((response.status === 503 || errMsg.toLowerCase().includes("overloaded")) && retryCount < 2) {
        setAiStatus(`Server NVIDIA sibuk, mencoba ulang (${retryCount + 1}/2)...`);
        await new Promise((r) => setTimeout(r, 2000 * (retryCount + 1)));
        return callNvidiaAI(apiKey, modelName, retryCount + 1);
      }

      if (response.status === 503 || errMsg.toLowerCase().includes("overloaded")) {
        throw new Error("Cluster GPU model ini di NVIDIA sedang penuh antrean. Coba ganti model di menu Pengaturan (⚙️) ke Nemotron 70B atau coba lagi nanti.");
      }

      throw new Error(errMsg);
    }

    const json = await response.json();
    const rawContent = json.choices?.[0]?.message?.content || "";
    return parseJsonFromText(rawContent);
  } catch (err) {
    if (err.message.includes("Failed to fetch")) {
      throw new Error("Koneksi jaringan gagal. Periksa koneksi internet Anda.");
    }
    throw err;
  }
}

btnGenerateComment.addEventListener("click", async () => {
  const { nvApiKey, nvModel } = await chrome.storage.local.get(["nvApiKey", "nvModel"]);
  if (!nvApiKey || !nvApiKey.trim()) {
    setAiStatus("API Key belum diisi. Buka menu pengaturan (ikon gear).", true);
    settingsBox.classList.remove("hidden");
    return;
  }

  const selectedModel = nvModel || DEFAULT_MODEL;

  try {
    btnGenerateComment.disabled = true;
    btnClearComment.disabled = true;
    setAiStatus(`Menghubungi AI (${selectedModel.split("/")[1] || selectedModel})...`);

    const result = await callNvidiaAI(nvApiKey, selectedModel);
    await chrome.storage.local.set({ savedComments: result });
    renderCommentList(result);
    updateTemplateBadge();
    setAiStatus("Selesai.");
  } catch (error) {
    setAiStatus(`Gagal: ${error.message}`, true);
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
  const { config, commentConfig, nvApiKey, nvModel, savedComments } = await chrome.storage.local.get([
    "config",
    "commentConfig",
    "nvApiKey",
    "nvModel",
    "savedComments",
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
  if (nvApiKey) nvApiKeyInput.value = nvApiKey;
  if (nvModel) nvModelSelect.value = nvModel;
  if (savedComments) renderCommentList(savedComments);
  await updateTemplateBadge();

  await refresh();
  timer = setInterval(() => {
    render();
    renderCommentAutomation();
  }, 1000);
})();
