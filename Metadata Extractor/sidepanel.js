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

let currentData = null;
let isProcessing = false;
let saveFormat = "original"; // "original" | "zip"
let extractMode = "single"; // "single" | "multiple"
let multipleBuffer = []; // Array of merged product datasets queued in Multiple mode
let editingReviewIdx = null; // Currently edited review index in renderReviewList

// ==========================================
// 1. INDEXEDDB DIRECTORY HANDLE STORAGE
// ==========================================

function openHandlesDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("MetadataExtractorDB", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("handles")) {
        db.createObjectStore("handles");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveDirHandle(handle) {
  const db = await openHandlesDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("handles", "readwrite");
    tx.objectStore("handles").put(handle, "saveDir");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadDirHandle() {
  try {
    const db = await openHandlesDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("handles", "readonly");
      const req = tx.objectStore("handles").get("saveDir");
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (_) {
    return null;
  }
}

async function clearDirHandle() {
  const db = await openHandlesDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("handles", "readwrite");
    tx.objectStore("handles").delete("saveDir");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function ensureWritePermission(dirHandle) {
  const opts = { mode: "readwrite" };
  if ((await dirHandle.queryPermission(opts)) === "granted") return true;
  if ((await dirHandle.requestPermission(opts)) === "granted") return true;
  return false;
}

async function writeFileToDir(dirHandle, filename, content) {
  const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

// ==========================================
// 2. UI HELPERS, SETTINGS & MULTIPLE BUFFER
// ==========================================

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

function setStatus(msg, isError = false) {
  const el = $("statusText");
  if (el) {
    el.textContent = msg;
    el.style.color = isError ? "var(--danger)" : "var(--text-muted)";
  }
}

function setProgress(pct) {
  const bar = $("progressBar");
  if (bar) bar.style.width = Math.min(100, Math.max(0, pct)) + "%";
}

function makeDataUrl(text, mime = "text/plain;charset=utf-8") {
  return "data:" + mime + ";base64," + btoa(unescape(encodeURIComponent(text)));
}

function inferImageExt(url) {
  try {
    const p = new URL(url).pathname.toLowerCase();
    if (p.endsWith(".webp")) return ".webp";
    if (p.endsWith(".png")) return ".png";
    if (p.endsWith(".gif")) return ".gif";
  } catch (_) {}
  return ".jpg";
}

function recalculateDatasetTotals(dataset) {
  if (!dataset) return;
  let totalImages = 0;
  (dataset.reviews || []).forEach((r, rIdx) => {
    r.index = rIdx + 1;
    r.images = (r.images || []).map((u) => String(u).trim()).filter(Boolean);
    r.savedImageFiles = r.images.map((url, imgIdx) => {
      const ext = inferImageExt(url);
      totalImages++;
      return `review_${String(rIdx + 1).padStart(2, "0")}_img_${String(imgIdx + 1).padStart(2, "0")}${ext}`;
    });
  });
  dataset.totalReviews = (dataset.reviews || []).length;
  dataset.totalImages = totalImages;
}

function refreshStatsHeader() {
  if ($("reviewCount")) $("reviewCount").textContent = currentData?.totalReviews || 0;
  if ($("imageCount")) $("imageCount").textContent = currentData?.totalImages || 0;
}

function updateSaveFormatUI(fmt) {
  saveFormat = fmt === "zip" ? "zip" : "original";
  document.querySelectorAll("#formatToggle .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-format") === saveFormat);
  });
  const mainBtn = $("btnDownloadMain");
  if (mainBtn) {
    mainBtn.textContent = saveFormat === "zip" ? "📦 Simpan ZIP" : "📥 Simpan";
  }
}

function updateMultipleQueueUI() {
  const bar = $("multipleQueueBar");
  const info = $("multipleQueueInfo");
  const saveOnlyBtn = $("btnSaveMultipleOnly");
  if (!bar || !info) return;

  const totalProducts = multipleBuffer.length;
  const totalReviews = multipleBuffer.reduce((sum, p) => sum + (p.totalReviews || 0), 0);
  const totalImages = multipleBuffer.reduce((sum, p) => sum + (p.totalImages || 0), 0);

  if (extractMode === "multiple") {
    bar.classList.remove("hidden");
  } else {
    bar.classList.add("hidden");
  }

  info.textContent = `Antrean: ${totalProducts} produk · ${totalReviews} ulasan · ${totalImages} media`;
  if (saveOnlyBtn) {
    saveOnlyBtn.classList.toggle("hidden", !(totalProducts > 0 && !currentData));
  }
}

function updateExtractModeUI(mode) {
  extractMode = mode === "multiple" ? "multiple" : "single";
  document.querySelectorAll("#extractModeToggle .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-mode") === extractMode);
  });
  if ($("btnNextMultiple")) {
    $("btnNextMultiple").classList.toggle("hidden", extractMode !== "multiple");
  }
  updateMultipleQueueUI();
}

function cloneDataset(data) {
  return JSON.parse(JSON.stringify(data));
}

function addDatasetToMultipleBuffer(dataset) {
  const incoming = cloneDataset(dataset);
  const key = (incoming.folderName || incoming.productName || "item").toLowerCase().trim();

  const existing = multipleBuffer.find(
    (p) => (p.folderName || p.productName || "").toLowerCase().trim() === key
  );

  if (!existing) {
    recalculateDatasetTotals(incoming);
    multipleBuffer.push(incoming);
    return;
  }

  if (incoming.productDescription && incoming.productDescription.length > (existing.productDescription || "").length) {
    existing.productDescription = incoming.productDescription;
  }

  const makeSig = (r) => {
    if (r.id && !String(r.id).startsWith("tp_") && !String(r.id).startsWith("generic_")) {
      return `id:${r.id}`;
    }
    return `sig:${(r.author || "").toLowerCase()}|${(r.comment || "").slice(0, 80).toLowerCase()}|${(r.images || []).join(",")}`;
  };

  const seen = new Set((existing.reviews || []).map(makeSig));
  for (const rev of incoming.reviews || []) {
    const sig = makeSig(rev);
    if (!seen.has(sig)) {
      seen.add(sig);
      existing.reviews.push(rev);
    }
  }
  recalculateDatasetTotals(existing);
}

async function refreshFolderLabel() {
  const handle = await loadDirHandle();
  const label = $("savedDirLabel");
  if (!label) return;
  if (handle) {
    label.textContent = `Folder Disk: ${handle.name} (Custom)`;
    label.style.color = "var(--success)";
  } else {
    label.textContent = "Downloads Chrome (Default)";
    label.style.color = "var(--text-muted)";
  }
}

if ($("btnSettings")) {
  $("btnSettings").onclick = () => $("settingsBox").classList.toggle("hidden");
}
if ($("btnCloseSettings")) {
  $("btnCloseSettings").onclick = () => $("settingsBox").classList.add("hidden");
}

if ($("btnPickFolder")) {
  $("btnPickFolder").onclick = async () => {
    try {
      if (!window.showDirectoryPicker) {
        throw new Error("Browser tidak mendukung File System Access API.");
      }
      const handle = await window.showDirectoryPicker({ mode: "readwrite" });
      await saveDirHandle(handle);
      await refreshFolderLabel();
      setStatus(`Lokasi simpan diatur ke folder "${handle.name}".`);
    } catch (err) {
      if (err.name !== "AbortError") {
        setStatus(`Gagal memilih folder: ${err.message}`, true);
      }
    }
  };
}

if ($("btnResetFolder")) {
  $("btnResetFolder").onclick = async () => {
    await clearDirHandle();
    await refreshFolderLabel();
    setStatus("Lokasi simpan dikembalikan ke folder Downloads Chrome.");
  };
}

document.querySelectorAll("#formatToggle .seg-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const fmt = btn.getAttribute("data-format");
    updateSaveFormatUI(fmt);
    await chrome.storage.local.set({ saveFormat: fmt });
  });
});

document.querySelectorAll("#extractModeToggle .seg-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const m = btn.getAttribute("data-mode");
    updateExtractModeUI(m);
    await chrome.storage.local.set({ extractMode: m });
  });
});

if ($("platformMethod")) {
  $("platformMethod").onchange = async () => {
    await chrome.storage.local.set({ platformMethod: $("platformMethod").value });
  };
}

if ($("btnClearQueue")) {
  $("btnClearQueue").onclick = () => {
    multipleBuffer = [];
    updateMultipleQueueUI();
    setStatus("Antrean Multiple Extract dikosongkan.");
  };
}

// ==========================================
// 3. TAB DETECTION & EDITABLE REVIEW LIST
// ==========================================

async function checkActiveTab() {
  const tab = await getActiveTab();
  const url = tab?.url || "";
  const isHttp = /^https?:\/\//i.test(url);
  const dot = $("pageDot");
  const hint = $("pageHint");

  let label = "Buka halaman web";
  if (/shopee\.co\.id/i.test(url)) label = "Shopee terdeteksi";
  else if (/tokopedia\.com/i.test(url)) label = "Tokopedia terdeteksi";
  else if (isHttp) {
    try {
      label = new URL(url).hostname;
    } catch (_) {
      label = "Halaman Web";
    }
  }

  if (dot) dot.className = "status-dot " + (isHttp ? "ok" : "bad");
  if (hint) hint.textContent = label;
  if ($("btnScrape")) $("btnScrape").disabled = !isHttp;
}

function renderReviewList(data) {
  const container = $("reviewListContainer");
  if (!container) return;

  if (!data || !data.reviews || data.reviews.length === 0) {
    container.innerHTML = '<div class="empty-state">Tidak ada ulasan/media.</div>';
    return;
  }

  container.innerHTML = "";
  data.reviews.forEach((r, idx) => {
    const card = document.createElement("div");
    card.className = "shopee-review-card";

    const stars = "★".repeat(Math.max(1, Math.min(5, r.rating || 5)));
    const header = document.createElement("div");
    header.className = "shopee-review-header";

    const leftInfo = document.createElement("div");
    leftInfo.innerHTML = `
      <span class="shopee-author">${escapeHtml(r.author || "Pengulas")}</span>
      <span class="shopee-stars">${stars}</span>
      ${r.date ? `<span class="shopee-date" style="margin-left:4px;">· ${escapeHtml(r.date)}</span>` : ""}
    `;

    const actionWrap = document.createElement("div");
    actionWrap.className = "review-actions";

    const btnEdit = document.createElement("button");
    btnEdit.type = "button";
    btnEdit.className = "btn ghost sm";
    btnEdit.textContent = editingReviewIdx === idx ? "Tutup" : "Edit";
    btnEdit.onclick = () => {
      editingReviewIdx = editingReviewIdx === idx ? null : idx;
      renderReviewList(currentData);
    };

    const btnDelete = document.createElement("button");
    btnDelete.type = "button";
    btnDelete.className = "btn ghost sm btn-del-text";
    btnDelete.textContent = "Hapus";
    btnDelete.onclick = () => {
      currentData.reviews.splice(idx, 1);
      if (editingReviewIdx === idx) editingReviewIdx = null;
      else if (editingReviewIdx !== null && editingReviewIdx > idx) editingReviewIdx--;
      recalculateDatasetTotals(currentData);
      refreshStatsHeader();
      renderReviewList(currentData);
      setStatus(`Ulasan dihapus. Tersisa ${currentData.totalReviews} ulasan & ${currentData.totalImages} media.`);
    };

    actionWrap.appendChild(btnEdit);
    actionWrap.appendChild(btnDelete);
    header.appendChild(leftInfo);
    header.appendChild(actionWrap);
    card.appendChild(header);

    if (editingReviewIdx === idx) {
      // Inline Edit Form (Text + Images)
      const editBox = document.createElement("div");
      editBox.className = "review-edit-box";

      const authorInput = document.createElement("input");
      authorInput.placeholder = "Author...";
      authorInput.value = r.author || "";

      const varInput = document.createElement("input");
      varInput.placeholder = "Variasi (opsional)...";
      varInput.value = r.variation || "";

      const commentInput = document.createElement("textarea");
      commentInput.rows = 3;
      commentInput.placeholder = "Isi teks ulasan...";
      commentInput.value = r.comment || "";

      const draftImages = [...(r.images || [])];

      const imgEditWrap = document.createElement("div");
      imgEditWrap.className = "shopee-gallery";

      const renderDraftImgs = () => {
        imgEditWrap.innerHTML = "";
        draftImages.forEach((url, imgIdx) => {
          const wrap = document.createElement("div");
          wrap.className = "thumb-edit-wrap";

          const img = document.createElement("img");
          img.className = "shopee-thumb";
          img.src = url;
          img.title = url;

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "thumb-del-btn";
          delBtn.textContent = "×";
          delBtn.title = "Hapus gambar ini";
          delBtn.onclick = () => {
            draftImages.splice(imgIdx, 1);
            renderDraftImgs();
          };

          wrap.appendChild(img);
          wrap.appendChild(delBtn);
          imgEditWrap.appendChild(wrap);
        });
      };
      renderDraftImgs();

      const addImgRow = document.createElement("div");
      addImgRow.className = "row";
      const addImgInput = document.createElement("input");
      addImgInput.placeholder = "Tambah URL gambar (https://...)";
      addImgInput.style.flex = "1";
      const addImgBtn = document.createElement("button");
      addImgBtn.type = "button";
      addImgBtn.className = "btn secondary sm";
      addImgBtn.textContent = "+ URL";
      addImgBtn.onclick = () => {
        const u = addImgInput.value.trim();
        if (u) {
          draftImages.push(u);
          addImgInput.value = "";
          renderDraftImgs();
        }
      };
      addImgRow.appendChild(addImgInput);
      addImgRow.appendChild(addImgBtn);

      const saveRow = document.createElement("div");
      saveRow.className = "row";
      const btnSaveEdit = document.createElement("button");
      btnSaveEdit.type = "button";
      btnSaveEdit.className = "btn primary sm";
      btnSaveEdit.textContent = "Simpan Perubahan";
      btnSaveEdit.onclick = () => {
        r.author = authorInput.value.trim() || r.author;
        r.variation = varInput.value.trim();
        r.comment = commentInput.value.trim();
        r.images = draftImages;
        editingReviewIdx = null;
        recalculateDatasetTotals(currentData);
        refreshStatsHeader();
        renderReviewList(currentData);
        setStatus("Ulasan diperbarui.");
      };

      const btnCancelEdit = document.createElement("button");
      btnCancelEdit.type = "button";
      btnCancelEdit.className = "btn ghost sm";
      btnCancelEdit.textContent = "Batal";
      btnCancelEdit.onclick = () => {
        editingReviewIdx = null;
        renderReviewList(currentData);
      };

      saveRow.appendChild(btnSaveEdit);
      saveRow.appendChild(btnCancelEdit);

      editBox.appendChild(authorInput);
      editBox.appendChild(varInput);
      editBox.appendChild(commentInput);
      editBox.appendChild(imgEditWrap);
      editBox.appendChild(addImgRow);
      editBox.appendChild(saveRow);
      card.appendChild(editBox);
    } else {
      if (r.variation) {
        const varTag = document.createElement("div");
        varTag.className = "shopee-variation-tag";
        varTag.textContent = r.variation;
        card.appendChild(varTag);
      }

      if (r.comment) {
        const commentEl = document.createElement("div");
        commentEl.className = "shopee-comment-text";
        commentEl.textContent = r.comment;
        card.appendChild(commentEl);
      } else {
        const noCommentEl = document.createElement("div");
        noCommentEl.className = "shopee-no-comment";
        noCommentEl.textContent = "(Tanpa catatan teks)";
        card.appendChild(noCommentEl);
      }

      if (r.images && r.images.length > 0) {
        const gallWrapper = document.createElement("div");
        gallWrapper.className = "shopee-gallery-wrapper";

        const gallHeader = document.createElement("div");
        gallHeader.className = "shopee-gallery-header";
        gallHeader.textContent = `Media (${r.images.length})`;
        gallWrapper.appendChild(gallHeader);

        const gallery = document.createElement("div");
        gallery.className = "shopee-gallery";
        r.images.forEach((imgUrl, i) => {
          const img = document.createElement("img");
          img.className = "shopee-thumb";
          img.loading = "lazy";
          img.src = imgUrl;
          img.alt = `Media ${i + 1}`;
          img.title = r.savedImageFiles?.[i] || `media_${i + 1}`;
          img.onclick = () => window.open(imgUrl, "_blank");
          gallery.appendChild(img);
        });

        gallWrapper.appendChild(gallery);
        card.appendChild(gallWrapper);
      }
    }

    container.appendChild(card);
  });
}

function loadData(data, methodLabel = "") {
  editingReviewIdx = null;
  currentData = data;
  recalculateDatasetTotals(currentData);
  refreshStatsHeader();
  if ($("statusBadge")) $("statusBadge").textContent = "Siap";
  if ($("detectedPlatformBadge")) $("detectedPlatformBadge").textContent = methodLabel || data.platform || "auto";

  if ($("productName")) $("productName").value = data.productName || "";
  if ($("productDesc")) $("productDesc").value = data.productDescription || "";
  if ($("folderName")) $("folderName").value = data.folderName || "";
  if ($("metadataPanel")) $("metadataPanel").classList.remove("hidden");

  renderReviewList(currentData);
  updateMultipleQueueUI();
  setProgress(100);
}

function clearCurrentView(statusMsg = "Siap.") {
  editingReviewIdx = null;
  currentData = null;
  if ($("reviewCount")) $("reviewCount").textContent = "0";
  if ($("imageCount")) $("imageCount").textContent = "0";
  if ($("statusBadge")) $("statusBadge").textContent = "Siap";
  if ($("productName")) $("productName").value = "";
  if ($("productDesc")) $("productDesc").value = "";
  if ($("folderName")) $("folderName").value = "";
  if ($("metadataPanel")) $("metadataPanel").classList.add("hidden");
  if ($("reviewListContainer")) {
    $("reviewListContainer").innerHTML = '<div class="empty-state">Belum ada data. Klik Ekstrak atau Import HTML.</div>';
  }
  updateMultipleQueueUI();
  setProgress(0);
  setStatus(statusMsg);
}

function updateDataFromInputs() {
  if (!currentData) return;
  const name = $("productName").value.trim();
  const desc = $("productDesc").value.trim();
  const folder = $("folderName").value.trim();
  if (name) currentData.productName = name;
  if (desc) currentData.productDescription = desc;
  if (folder) currentData.folderName = folder;
}

// ==========================================
// 4. EXTRACT & HTML FILE IMPORT
// ==========================================

if ($("btnScrape")) {
  $("btnScrape").onclick = async () => {
    const tab = await getActiveTab();
    if (!tab || !/^https?:\/\//i.test(tab.url || "")) {
      setStatus("Buka halaman web (http/https) terlebih dahulu.", true);
      return;
    }

    const method = $("platformMethod")?.value || "auto";
    setStatus(`Mengekstrak (${method})...`);
    setProgress(25);

    try {
      let res = null;
      try {
        res = await chrome.tabs.sendMessage(tab.id, { type: "extractMetadata", method });
      } catch (_) {}

      if (!res || !res.success) {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["shopee-parser.js", "tokopedia-parser.js", "generic-parser.js", "shopee-content.js"],
        });
        await new Promise((r) => setTimeout(r, 200));
        res = await chrome.tabs.sendMessage(tab.id, { type: "extractMetadata", method });
      }

      if (res && res.success && res.data) {
        loadData(res.data, res.method);
        setStatus(`Sukses (${res.method}): ${res.data.totalReviews} ulasan & ${res.data.totalImages} media.`);
      } else {
        throw new Error(res?.error || "Data tidak ditemukan pada halaman ini.");
      }
    } catch (err) {
      setStatus(`Gagal ekstrak: ${err.message}`, true);
      setProgress(0);
    }
  };
}

if ($("htmlFileInput")) {
  $("htmlFileInput").onchange = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    try {
      const contents = await Promise.all(files.map((f) => f.text()));
      const html = contents.join("\n");
      const fileLabel = files.map((f) => f.name).join(" + ");

      const requested = $("platformMethod")?.value || "auto";
      let method = requested;
      if (method === "auto") {
        if (/lblPDPDetailProductName|lblPDPDescriptionProduk|lblPDPInfoProduk|imgItemPhotoulasan|lblItemUlasan|tokopedia/i.test(html)) {
          method = "tokopedia";
        } else if (/shopee-product-comment-list|data-cmtid|susercontent|shopeemobile|shopee-input-quantity|auau1S|UBe8YR/i.test(html)) {
          method = "shopee";
        } else {
          method = "generic";
        }
      }

      let parsed = null;
      if (method === "tokopedia" && window.TokopediaParser) {
        parsed = window.TokopediaParser.parseHtmlString(html, fileLabel);
      } else if (method === "shopee" && window.ShopeeParser) {
        parsed = window.ShopeeParser.parseHtmlString(html, fileLabel);
        parsed.platform = "shopee";
      } else if (window.GenericParser) {
        parsed = window.GenericParser.parseHtmlString(html, fileLabel);
      } else {
        throw new Error("Parser belum siap.");
      }

      loadData(parsed, method);
      setStatus(`File ${fileLabel} (${method}): ${parsed.totalReviews} ulasan, ${parsed.totalImages} media.`);
    } catch (err) {
      setStatus(`Gagal parse file: ${err.message}`, true);
    } finally {
      e.target.value = "";
    }
  };
}

if ($("btnClear")) {
  $("btnClear").onclick = () => clearCurrentView("Tampilan dibersihkan.");
}

if ($("btnCopyJson")) {
  $("btnCopyJson").onclick = async () => {
    updateDataFromInputs();
    let payload = currentData;
    if (extractMode === "multiple") {
      const temp = multipleBuffer.map(cloneDataset);
      if (currentData) {
        addDatasetToMultipleBuffer(currentData);
        payload = multipleBuffer.length === 1 ? multipleBuffer[0] : multipleBuffer;
        multipleBuffer = temp;
      } else if (multipleBuffer.length > 0) {
        payload = multipleBuffer.length === 1 ? multipleBuffer[0] : multipleBuffer;
      }
    }
    if (!payload) return;

    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      const btn = $("btnCopyJson");
      const prev = btn.textContent;
      btn.textContent = "Tersalin!";
      setTimeout(() => (btn.textContent = prev), 1200);
    } catch (_) {
      setStatus("Gagal menyalin ke clipboard.", true);
    }
  };
}

// ==========================================
// 5. MULTIPLE "LANJUT" & UNIFIED SAVE
// ==========================================

if ($("btnNextMultiple")) {
  $("btnNextMultiple").onclick = () => {
    if (!currentData || isProcessing) return;
    updateDataFromInputs();
    addDatasetToMultipleBuffer(currentData);
    const totalReviews = multipleBuffer.reduce((s, p) => s + (p.totalReviews || 0), 0);
    const totalImages = multipleBuffer.reduce((s, p) => s + (p.totalImages || 0), 0);
    clearCurrentView(`Ditambahkan ke antrean (${multipleBuffer.length} produk · ${totalReviews} ulasan · ${totalImages} media). Silakan ekstrak berikutnya.`);
  };
}

async function saveDatasetList(datasets) {
  if (!datasets || datasets.length === 0 || isProcessing) return;

  isProcessing = true;
  if ($("btnDownloadMain")) $("btnDownloadMain").disabled = true;
  if ($("btnNextMultiple")) $("btnNextMultiple").disabled = true;
  if ($("btnSaveMultipleOnly")) $("btnSaveMultipleOnly").disabled = true;
  setProgress(5);

  try {
    let dirHandle = await loadDirHandle();
    if (dirHandle) {
      const okPerm = await ensureWritePermission(dirHandle);
      if (!okPerm) throw new Error("Izin tulis ke folder disk ditolak.");
    }

    const totalItems = datasets.reduce((sum, ds) => sum + (ds.totalImages || 0) + 2, 0);
    let globalDone = 0;

    for (let dIdx = 0; dIdx < datasets.length; dIdx++) {
      const ds = datasets[dIdx];
      recalculateDatasetTotals(ds);

      const folder = (ds.folderName || "metadata_item")
        .replace(/[/\\?%*:|"<>]/g, "-")
        .trim();
      const summaryText = window.ShopeeParser
        ? window.ShopeeParser.generateSummaryText(ds)
        : JSON.stringify(ds, null, 2);
      const jsonText = JSON.stringify(ds, null, 2);

      const imageItems = [];
      (ds.reviews || []).forEach((r, rIdx) => {
        (r.images || []).forEach((url, imgIdx) => {
          const fn =
            r.savedImageFiles?.[imgIdx] ||
            `review_${String(rIdx + 1).padStart(2, "0")}_img_${String(imgIdx + 1).padStart(2, "0")}.jpg`;
          imageItems.push({ url, filename: fn });
        });
      });

      if (saveFormat === "zip") {
        if (!window.SimpleZip) throw new Error("SimpleZip belum siap.");
        setStatus(`Membuat ZIP (${dIdx + 1}/${datasets.length}): ${folder}...`);
        const zip = new window.SimpleZip();
        zip.addFile(`${folder}/catatan_ulasan.txt`, summaryText);
        zip.addFile(`${folder}/metadata.json`, jsonText);
        globalDone += 2;

        for (const item of imageItems) {
          try {
            setStatus(`Mengambil media (${globalDone}/${totalItems})...`);
            const resp = await fetch(item.url);
            if (resp.ok) zip.addFile(`${folder}/${item.filename}`, await resp.arrayBuffer());
          } catch (e) {
            console.warn("Gagal fetch gambar:", item.url, e);
          }
          globalDone++;
          setProgress((globalDone / Math.max(1, totalItems)) * 95);
        }

        const blob = zip.buildBlob();
        if (dirHandle) {
          await writeFileToDir(dirHandle, `${folder}.zip`, blob);
        } else {
          const blobUrl = URL.createObjectURL(blob);
          await new Promise((resolve) => {
            chrome.downloads.download(
              { url: blobUrl, filename: `${folder}.zip`, conflictAction: "uniquify", saveAs: false },
              () => {
                setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
                resolve();
              }
            );
          });
        }
      } else {
        if (dirHandle) {
          setStatus(`Menulis ke "${dirHandle.name}/${folder}/"...`);
          const targetDir = await dirHandle.getDirectoryHandle(folder, { create: true });
          await writeFileToDir(targetDir, "catatan_ulasan.txt", summaryText);
          await writeFileToDir(targetDir, "metadata.json", jsonText);
          globalDone += 2;

          for (const item of imageItems) {
            try {
              setStatus(`Menyimpan media (${globalDone}/${totalItems})...`);
              const resp = await fetch(item.url);
              if (resp.ok) await writeFileToDir(targetDir, item.filename, await resp.blob());
            } catch (e) {
              console.warn("Gagal unduh media:", item.url, e);
            }
            globalDone++;
            setProgress((globalDone / Math.max(1, totalItems)) * 95);
          }
        } else {
          const queue = [
            { url: makeDataUrl(summaryText, "text/plain;charset=utf-8"), filename: `${folder}/catatan_ulasan.txt` },
            { url: makeDataUrl(jsonText, "application/json;charset=utf-8"), filename: `${folder}/metadata.json` },
          ];
          imageItems.forEach((it) => queue.push({ url: it.url, filename: `${folder}/${it.filename}` }));

          for (const item of queue) {
            await new Promise((resolve) => {
              chrome.downloads.download(
                { url: item.url, filename: item.filename, conflictAction: "overwrite", saveAs: false },
                () => resolve()
              );
            });
            globalDone++;
            setProgress((globalDone / Math.max(1, totalItems)) * 100);
            setStatus(`Mengunduh ${globalDone}/${totalItems}...`);
            await new Promise((r) => setTimeout(r, 100));
          }
        }
      }
    }

    setProgress(100);
    const destDesc = dirHandle ? `folder "${dirHandle.name}"` : "Downloads Chrome";
    if (extractMode === "multiple") {
      multipleBuffer = [];
      clearCurrentView(`Selesai! ${datasets.length} produk (${totalItems} file) berhasil disimpan ke ${destDesc}.`);
      setProgress(100);
    } else {
      setStatus(`Selesai! ${totalItems} file berhasil disimpan ke ${destDesc}.`);
    }
  } catch (err) {
    setStatus(`Gagal menyimpan: ${err.message}`, true);
  } finally {
    isProcessing = false;
    if ($("btnDownloadMain")) $("btnDownloadMain").disabled = false;
    if ($("btnNextMultiple")) $("btnNextMultiple").disabled = false;
    if ($("btnSaveMultipleOnly")) $("btnSaveMultipleOnly").disabled = false;
  }
}

async function triggerSaveAction() {
  if (isProcessing) return;
  if (extractMode === "multiple") {
    if (currentData) {
      updateDataFromInputs();
      addDatasetToMultipleBuffer(currentData);
    }
    if (multipleBuffer.length === 0) {
      setStatus("Belum ada data di antrean Multiple Extract.", true);
      return;
    }
    await saveDatasetList(multipleBuffer);
  } else {
    if (!currentData) return;
    updateDataFromInputs();
    await saveDatasetList([currentData]);
  }
}

if ($("btnDownloadMain")) $("btnDownloadMain").onclick = triggerSaveAction;
if ($("btnSaveMultipleOnly")) $("btnSaveMultipleOnly").onclick = triggerSaveAction;

// ==========================================
// 6. INITIALIZATION
// ==========================================

(async () => {
  const {
    saveFormat: storedFmt,
    platformMethod: storedMethod,
    extractMode: storedExtractMode,
  } = await chrome.storage.local.get(["saveFormat", "platformMethod", "extractMode"]);

  updateSaveFormatUI(storedFmt || "original");
  updateExtractModeUI(storedExtractMode || "single");
  if (storedMethod && $("platformMethod")) $("platformMethod").value = storedMethod;
  await refreshFolderLabel();
  await checkActiveTab();
})();

chrome.tabs.onActivated.addListener(checkActiveTab);
chrome.tabs.onUpdated.addListener((_i, info) => info.status === "complete" && checkActiveTab());
