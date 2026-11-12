const { useState, useEffect, useCallback } = React;

const VISION_PRESETS = {
  nvidia: [
    { id: "meta/llama-3.2-90b-vision-instruct", name: "Llama 3.2 90B Vision" },
    { id: "meta/llama-3.2-11b-vision-instruct", name: "Llama 3.2 11B Vision" },
    { id: "nvidia/neva-22b", name: "NVIDIA Neva 22B" },
  ],
  openai: [
    { id: "gpt-4o-mini", name: "gpt-4o-mini (Vision)" },
    { id: "gpt-4o", name: "gpt-4o (Vision)" },
  ],
  deepseek: [{ id: "deepseek-chat", name: "deepseek-chat (Text Only)" }],
  custom: [],
};

const TEXT_PRESETS = {
  nvidia: [
    { id: "meta/llama-3.3-70b-instruct", name: "Llama 3.3 70B Instruct" },
    { id: "nvidia/llama-3.1-nemotron-70b-instruct", name: "Nemotron 70B Instruct" },
    { id: "nvidia/nemotron-3-ultra-550b-a55b", name: "Nemotron 3 Ultra 550B" },
    { id: "deepseek-ai/deepseek-r1", name: "DeepSeek R1 (NVIDIA)" },
  ],
  openai: [
    { id: "gpt-4o-mini", name: "gpt-4o-mini" },
    { id: "gpt-4o", name: "gpt-4o" },
  ],
  deepseek: [
    { id: "deepseek-chat", name: "deepseek-chat (Flash)" },
    { id: "deepseek-reasoner", name: "deepseek-reasoner" },
  ],
  custom: [],
};

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/**
 * Opsi A: Convert local image to PNG via offscreen canvas and write directly
 * to Windows/OS clipboard so the user can Ctrl+V straight into Facebook composer.
 */
async function copyImageToClipboard(imageId) {
  const res = await fetch(`/api/image?id=${imageId}`);
  if (!res.ok) throw new Error("Gagal mengambil file gambar.");
  const rawBlob = await res.blob();

  let pngBlob = rawBlob;
  if (rawBlob.type !== "image/png") {
    const bitmap = await createImageBitmap(rawBlob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    pngBlob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Gagal konversi PNG"))), "image/png");
    });
  }

  await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
}

/* ============================================================================
 * REUSABLE CLEAR DATABASE CONTROLS (2-STEP SAFE CONFIRM)
 * ==========================================================================*/
function ClearDatabaseControls({ workerState, onCleared, compact = false }) {
  const [confirmScope, setConfirmScope] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const isWorkerBusy = workerState === "running" || workerState === "paused";

  const executeClear = async (scope) => {
    setBusy(true);
    setMsg("");
    try {
      await apiFetch("/api/database/clear", {
        method: "POST",
        body: JSON.stringify({ scope }),
      });
      setConfirmScope(null);
      setMsg(scope === "captions_only" ? "Semua caption dihapus (cache visual tetap aman)." : "Database konten dibersihkan.");
      await onCleared();
    } catch (err) {
      setMsg("Gagal: " + err.message);
    } finally {
      setBusy(false);
    }
  };

  if (compact) {
    return (
      <div className="row" style={{ gap: 6 }}>
        {confirmScope === "captions_only" ? (
          <>
            <button className="btn danger sm" disabled={busy} onClick={() => executeClear("captions_only")}>
              Yakin Hapus Captions?
            </button>
            <button className="btn ghost sm" onClick={() => setConfirmScope(null)}>Batal</button>
          </>
        ) : confirmScope === "all_content" ? (
          <>
            <button className="btn danger sm" disabled={busy} onClick={() => executeClear("all_content")}>
              Yakin Reset Semua Data?
            </button>
            <button className="btn ghost sm" onClick={() => setConfirmScope(null)}>Batal</button>
          </>
        ) : (
          <>
            <button
              className="btn secondary sm"
              disabled={isWorkerBusy}
              onClick={() => setConfirmScope("captions_only")}
              title="Hapus semua caption saja; produk, gambar & cache visual tetap ada"
            >
              Clear Captions
            </button>
            <button
              className="btn danger sm"
              disabled={isWorkerBusy}
              onClick={() => setConfirmScope("all_content")}
              title="Kosongkan produk, gambar & caption (API Key & Angle tetap aman)"
            >
              Reset Data
            </button>
          </>
        )}
        {msg && <span className="muted">{msg}</span>}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div>
          <div style={{ fontWeight: 500, fontSize: 12.5 }}>Clear Captions Saja</div>
          <div className="muted">Hapus hasil caption & reset antrean. Cache visual & daftar produk tetap aman.</div>
        </div>
        {confirmScope === "captions_only" ? (
          <div className="row">
            <button className="btn danger sm" disabled={busy} onClick={() => executeClear("captions_only")}>
              Yakin Hapus?
            </button>
            <button className="btn ghost sm" onClick={() => setConfirmScope(null)}>Batal</button>
          </div>
        ) : (
          <button className="btn secondary sm" disabled={isWorkerBusy} onClick={() => setConfirmScope("captions_only")}>
            Clear Captions
          </button>
        )}
      </div>

      <div className="divider" />

      <div className="row" style={{ justifyContent: "space-between" }}>
        <div>
          <div style={{ fontWeight: 500, fontSize: 12.5 }}>Reset Semua Data Konten</div>
          <div className="muted">Hapus produk, gambar, caption & jobs (+ VACUUM). API Key & Angle tetap tersimpan.</div>
        </div>
        {confirmScope === "all_content" ? (
          <div className="row">
            <button className="btn danger sm" disabled={busy} onClick={() => executeClear("all_content")}>
              Yakin Reset Total?
            </button>
            <button className="btn ghost sm" onClick={() => setConfirmScope(null)}>Batal</button>
          </div>
        ) : (
          <button className="btn danger sm" disabled={isWorkerBusy} onClick={() => setConfirmScope("all_content")}>
            Reset Semua Data
          </button>
        )}
      </div>

      {isWorkerBusy && <div className="alert err">Hentikan batch queue terlebih dahulu sebelum clear database.</div>}
      {msg && <div className="alert ok">{msg}</div>}
    </div>
  );
}

/* ============================================================================
 * ROOT APP (MINIMALIST SHELL)
 * ==========================================================================*/
function App() {
  const [activeTab, setActiveTab] = useState("studio");
  const [stats, setStats] = useState({
    products: 0,
    images: { total: 0, pending: 0, processing: 0, done: 0, failed: 0, visual_cached: 0 },
    captions: { total: 0, unused: 0, posted: 0, archived: 0 },
    db_size_mb: 0,
  });
  const [products, setProducts] = useState([]);
  const [angles, setAngles] = useState([]);
  const [settings, setSettings] = useState({});
  const [jobStatus, setJobStatus] = useState({ worker_state: "idle", job: null, logs: [] });
  const [showSettings, setShowSettings] = useState(false);
  const [modalImage, setModalImage] = useState(null);
  const [dbImagesPreset, setDbImagesPreset] = useState(null);

  const openDbImagesFor = useCallback((preset) => {
    setDbImagesPreset({ ...preset, ts: Date.now() });
    setActiveTab("images");
  }, []);

  const loadCoreData = useCallback(async () => {
    try {
      const [s, p, a, cfg, j] = await Promise.all([
        apiFetch("/api/stats"),
        apiFetch("/api/products"),
        apiFetch("/api/angles"),
        apiFetch("/api/settings"),
        apiFetch("/api/jobs/status"),
      ]);
      setStats(s);
      setProducts(p.products || []);
      setAngles(a.angles || []);
      setSettings(cfg);
      setJobStatus(j);

      if (!cfg.api_key) {
        const legacyKey = localStorage.getItem("nv_api_key");
        if (legacyKey && legacyKey.trim()) {
          const updated = await apiFetch("/api/settings", {
            method: "POST",
            body: JSON.stringify({ api_key: legacyKey.trim() }),
          });
          setSettings(updated);
        }
      }
    } catch (e) {
      console.error("Load core data error:", e);
    }
  }, []);

  useEffect(() => {
    loadCoreData();
  }, [loadCoreData]);

  useEffect(() => {
    const isActive = jobStatus.worker_state === "running" || jobStatus.worker_state === "paused";
    if (!isActive) return;
    const t = setInterval(async () => {
      try {
        const [j, s] = await Promise.all([apiFetch("/api/jobs/status"), apiFetch("/api/stats")]);
        setJobStatus(j);
        setStats(s);
        if (j.worker_state === "idle") {
          const p = await apiFetch("/api/products");
          setProducts(p.products || []);
        }
      } catch (_) {}
    }, 1500);
    return () => clearInterval(t);
  }, [jobStatus.worker_state]);

  return (
    <div className="layout">
      {/* Minimalist Topbar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-dot" />
          <h1>Caption Studio</h1>
          <span className="brand-sub">Organic FB · Zero-Ads</span>
        </div>

        <div className="topbar-right">
          <div className="metrics-inline">
            <span><b>{stats.products}</b> Produk</span>
            <span className="sep">·</span>
            <span><b>{stats.images.done}/{stats.images.total}</b> Foto</span>
            <span className="sep">·</span>
            <span><b>{stats.captions.total.toLocaleString("id-ID")}</b> Caption</span>
            <span className="sep">·</span>
            <span>{stats.db_size_mb} MB</span>
          </div>

          <button
            className="btn-icon"
            title="Pengaturan AI & Clear Database"
            onClick={() => setShowSettings(true)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
            </svg>
          </button>
        </div>
      </header>

      {/* 4 Minimalist Tabs */}
      <nav className="nav-bar">
        <button className={`nav-btn ${activeTab === "import" ? "active" : ""}`} onClick={() => setActiveTab("import")}>
          Import ({stats.products})
        </button>
        <button className={`nav-btn ${activeTab === "studio" ? "active" : ""}`} onClick={() => setActiveTab("studio")}>
          Studio & Batch
        </button>
        <button className={`nav-btn ${activeTab === "database" ? "active" : ""}`} onClick={() => setActiveTab("database")}>
          Captions ({stats.captions.total.toLocaleString("id-ID")})
        </button>
        <button className={`nav-btn ${activeTab === "images" ? "active" : ""}`} onClick={() => setActiveTab("images")}>
          DB Images ({stats.images.total.toLocaleString("id-ID")})
        </button>
      </nav>

      {activeTab === "import" && (
        <ImportTab products={products} workerState={jobStatus.worker_state} onRefresh={loadCoreData} />
      )}
      {activeTab === "studio" && (
        <StudioTab
          products={products}
          angles={angles}
          settings={settings}
          jobStatus={jobStatus}
          onRefresh={loadCoreData}
          setJobStatus={setJobStatus}
          onPreviewImage={setModalImage}
        />
      )}
      {activeTab === "database" && (
        <DatabaseTab
          products={products}
          angles={angles}
          workerState={jobStatus.worker_state}
          onRefreshStats={loadCoreData}
          onPreviewImage={setModalImage}
          onOpenImages={openDbImagesFor}
        />
      )}
      {activeTab === "images" && (
        <ImagesDbTab
          products={products}
          preset={dbImagesPreset}
          onClearPreset={() => setDbImagesPreset(null)}
          onPreviewImage={setModalImage}
        />
      )}

      {/* Settings & DB Clear Modal */}
      {showSettings && (
        <SettingsModal
          settings={settings}
          stats={stats}
          workerState={jobStatus.worker_state}
          onClose={() => setShowSettings(false)}
          onSaved={loadCoreData}
        />
      )}

      {/* Zoom Image Modal */}
      {modalImage && (
        <div className="modal-backdrop" onClick={() => setModalImage(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="card-title">
              <span>{modalImage.file_name}</span>
              <button className="btn secondary sm" onClick={() => setModalImage(null)}>Tutup</button>
            </div>
            <img src={`/api/image?id=${modalImage.id}`} alt={modalImage.file_name} />
            {modalImage.visual_summary && (
              <div className="alert ok">
                <strong>Cache Visual:</strong> {modalImage.visual_summary}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * TAB 1: IMPORT & PRODUK
 * ==========================================================================*/
function ImportTab({ products, workerState, onRefresh }) {
  const [folderPath, setFolderPath] = useState("C:\\Users\\ramad\\Downloads");
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [error, setError] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [topicDraft, setTopicDraft] = useState("");

  const handleScanFolder = async (e) => {
    e.preventDefault();
    setScanning(true);
    setError("");
    setScanResult(null);
    try {
      const res = await apiFetch("/api/import/scan-folder", {
        method: "POST",
        body: JSON.stringify({ folder_path: folderPath }),
      });
      setScanResult(res);
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setScanning(false);
    }
  };

  const handleUploadJsonFile = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setScanning(true);
    setError("");
    let totalAdded = 0;
    try {
      for (const f of files) {
        const json = JSON.parse(await f.text());
        const res = await apiFetch("/api/import/metadata-json", {
          method: "POST",
          body: JSON.stringify(json),
        });
        totalAdded += res.new_reviews_added || 0;
      }
      setScanResult({
        metadata_files_found: files.length,
        products_processed: files.length,
        new_reviews_added: totalAdded,
        new_images_indexed: 0,
        duplicate_images_skipped: 0,
      });
      await onRefresh();
    } catch (err) {
      setError("Gagal membaca JSON: " + err.message);
    } finally {
      setScanning(false);
      e.target.value = "";
    }
  };

  const handleSaveTopic = async (prodId) => {
    await apiFetch(`/api/products/${prodId}`, {
      method: "PATCH",
      body: JSON.stringify({ clean_topic: topicDraft }),
    });
    setEditingId(null);
    await onRefresh();
  };

  return (
    <div className="grid-2" style={{ alignItems: "start" }}>
      <div className="card">
        <div className="card-title">
          <span>Scan Folder Shopee</span>
          <span className="badge green">Auto-Merge & Deduplikasi</span>
        </div>

        <form onSubmit={handleScanFolder} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="field">
            <label>Path Folder Download</label>
            <input
              value={folderPath}
              onChange={(e) => setFolderPath(e.target.value)}
              placeholder="D:\Code Programs\Tech Stack\FacebookTools\Data"
            />
          </div>
          <button type="submit" className="btn primary" disabled={scanning}>
            {scanning ? "Memindai..." : "Scan Folder ke SQLite"}
          </button>
        </form>

        <div className="divider" />

        <div className="field">
          <label>Import metadata.json Langsung (Opsional Text-Only)</label>
          <input type="file" accept=".json" multiple onChange={handleUploadJsonFile} />
        </div>

        {error && <div className="alert err">{error}</div>}
        {scanResult && (
          <div className="alert ok">
            Metadata: <b>{scanResult.metadata_files_found}</b> · Produk: <b>{scanResult.products_processed}</b> · Ulasan baru:{" "}
            <b>{scanResult.new_reviews_added}</b> · Foto baru: <b>{scanResult.new_images_indexed}</b> (Duplikat skip:{" "}
            {scanResult.duplicate_images_skipped})
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-title">
          <span>Produk Tergabung ({products.length})</span>
          <ClearDatabaseControls workerState={workerState} onCleared={onRefresh} compact={true} />
        </div>

        <div className="table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Objek Non-Iklan</th>
                <th>Ulasan</th>
                <th>Foto</th>
                <th>Caption</th>
              </tr>
            </thead>
            <tbody>
              {products.length === 0 ? (
                <tr>
                  <td colSpan="4" className="muted" style={{ textAlign: "center", padding: 24 }}>
                    Belum ada produk.
                  </td>
                </tr>
              ) : (
                products.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {editingId === p.id ? (
                        <div className="row">
                          <input
                            value={topicDraft}
                            onChange={(e) => setTopicDraft(e.target.value)}
                            style={{ flex: 1, padding: "4px 7px" }}
                          />
                          <button className="btn success sm" onClick={() => handleSaveTopic(p.id)}>OK</button>
                          <button className="btn ghost sm" onClick={() => setEditingId(null)}>×</button>
                        </div>
                      ) : (
                        <div className="row" style={{ justifyContent: "space-between" }}>
                          <div>
                            <div style={{ fontWeight: 500 }}>{p.clean_topic}</div>
                            <div className="muted" style={{ fontSize: 11 }}>{p.product_name}</div>
                          </div>
                          <button
                            className="btn ghost sm"
                            onClick={() => {
                              setEditingId(p.id);
                              setTopicDraft(p.clean_topic);
                            }}
                          >
                            Edit
                          </button>
                        </div>
                      )}
                    </td>
                    <td>{p.total_reviews}</td>
                    <td>{p.done_images}/{p.total_images}</td>
                    <td>{p.total_captions}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * TAB 2: STUDIO SKEMA & BATCH QUEUE
 * ==========================================================================*/
function StudioTab({ products, angles, settings, jobStatus, onRefresh, setJobStatus, onPreviewImage }) {
  const [mode, setMode] = useState("two_step_visual");
  const [scope, setScope] = useState("per_image");
  const [versionsPerAngle, setVersionsPerAngle] = useState(Number(settings.versions_per_angle) || 3);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [targetFilter, setTargetFilter] = useState("pending");

  const [expandedAngleId, setExpandedAngleId] = useState(null);
  const [editAngleDraft, setEditAngleDraft] = useState({ name: "", instruction: "" });
  const [showAddAngle, setShowAddAngle] = useState(false);
  const [newAngleName, setNewAngleName] = useState("");
  const [newAngleInst, setNewAngleInst] = useState("");

  const [sampleImages, setSampleImages] = useState([]);
  const [selectedImageId, setSelectedImageId] = useState("");
  const [singleRunning, setSingleRunning] = useState(false);
  const [singleResult, setSingleResult] = useState(null);
  const [activePreviewIdx, setActivePreviewIdx] = useState(0);
  const [studioMsg, setStudioMsg] = useState({ type: "", text: "" });
  const [copiedKey, setCopiedKey] = useState("");

  useEffect(() => {
    if (settings.versions_per_angle) {
      setVersionsPerAngle(Number(settings.versions_per_angle) || 3);
    }
  }, [settings.versions_per_angle]);

  useEffect(() => {
    (async () => {
      try {
        const q = selectedProductId ? `&product_id=${selectedProductId}` : "";
        const res = await apiFetch(`/api/images?page=1&limit=50${q}`);
        setSampleImages(res.items || []);
        setSelectedImageId(res.items?.length ? String(res.items[0].id) : "");
      } catch (_) {}
    })();
  }, [selectedProductId, products.length]);

  const activeAngles = angles.filter((a) => a.is_active);
  const selectedImgObj = sampleImages.find((im) => String(im.id) === String(selectedImageId));

  const toggleAngleActive = async (ang) => {
    await apiFetch(`/api/angles/${ang.id}`, {
      method: "PATCH",
      body: JSON.stringify({ is_active: ang.is_active ? 0 : 1 }),
    });
    onRefresh();
  };

  const handleSaveAngleEdit = async (id) => {
    await apiFetch(`/api/angles/${id}`, {
      method: "PATCH",
      body: JSON.stringify(editAngleDraft),
    });
    setExpandedAngleId(null);
    onRefresh();
  };

  const handleAddAngle = async (e) => {
    e.preventDefault();
    if (!newAngleName.trim() || !newAngleInst.trim()) return;
    await apiFetch("/api/angles", {
      method: "POST",
      body: JSON.stringify({ name: newAngleName, instruction: newAngleInst }),
    });
    setNewAngleName("");
    setNewAngleInst("");
    setShowAddAngle(false);
    onRefresh();
  };

  const handleGenerateSingle = async () => {
    setSingleRunning(true);
    setStudioMsg({ type: "", text: "" });
    try {
      const payload = {
        mode,
        versions_per_angle: versionsPerAngle,
        angle_ids: activeAngles.map((a) => a.id),
      };
      if (selectedImageId) payload.image_id = Number(selectedImageId);
      if (selectedProductId) payload.product_id = Number(selectedProductId);
      else if (!selectedImageId && products.length) payload.product_id = products[0].id;

      const res = await apiFetch("/api/generate/single", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setSingleResult(res);
      setActivePreviewIdx(0);
      setStudioMsg({ type: "ok", text: `Tersimpan ${res.saved_count} caption.` });
      await onRefresh();
    } catch (err) {
      setStudioMsg({ type: "err", text: err.message });
    } finally {
      setSingleRunning(false);
    }
  };

  const handleStartBatch = async () => {
    setStudioMsg({ type: "", text: "" });
    try {
      const res = await apiFetch("/api/jobs/start", {
        method: "POST",
        body: JSON.stringify({
          mode,
          scope: mode === "text_only" ? scope : "per_image",
          product_id: selectedProductId ? Number(selectedProductId) : null,
          target_filter: targetFilter,
          versions_per_angle: versionsPerAngle,
          angle_ids: activeAngles.map((a) => a.id),
        }),
      });
      setJobStatus(res);
    } catch (err) {
      setStudioMsg({ type: "err", text: err.message });
    }
  };

  const handleJobAction = async (action) => {
    setJobStatus(await apiFetch(`/api/jobs/${action}`, { method: "POST" }));
  };

  const handleCopyPreviewCaption = async (txt) => {
    await navigator.clipboard.writeText(txt);
    setCopiedKey("cap");
    setTimeout(() => setCopiedKey(""), 1300);
  };

  const handleCopyPreviewImage = async (imgId) => {
    try {
      await copyImageToClipboard(imgId);
      setCopiedKey("img");
      setTimeout(() => setCopiedKey(""), 1600);
    } catch (err) {
      setStudioMsg({ type: "err", text: err.message });
    }
  };

  const job = jobStatus.job;
  const pct = job && job.total_items > 0 ? Math.round((job.processed_items / job.total_items) * 100) : 0;
  const currentPreviewEntry = singleResult?.entries?.[activePreviewIdx];

  return (
    <div className="grid-studio">
      {/* LEFT: Pipeline + Compact Angle Rows + Batch Queue */}
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="card">
          <div className="card-title">
            <span>Pipeline & Parameter</span>
            <span className="badge blue">Zero-Ads</span>
          </div>

          <div className="mode-cards">
            <button type="button" className={`mode-card ${mode === "text_only" ? "active" : ""}`} onClick={() => setMode("text_only")}>
              <h4>Only Text</h4>
              <p>Metadata + ulasan → Text-to-Text</p>
            </button>
            <button type="button" className={`mode-card ${mode === "two_step_visual" ? "active" : ""}`} onClick={() => setMode("two_step_visual")}>
              <h4>Two-Step Visual</h4>
              <p>Image-to-Text cache → Text-to-Text</p>
            </button>
          </div>

          <div className="grid-2">
            <div className="field">
              <label>Versi per Angle</label>
              <input
                type="number"
                min="1"
                max="10"
                value={versionsPerAngle}
                onChange={(e) => setVersionsPerAngle(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
              />
            </div>
            <div className="field">
              <label>Produk</label>
              <select value={selectedProductId} onChange={(e) => setSelectedProductId(e.target.value)}>
                <option value="">Semua ({products.length})</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.clean_topic} ({p.total_images})
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Compact Angle List */}
        <div className="card">
          <div className="card-title">
            <span>Angles ({activeAngles.length} aktif · {activeAngles.length * versionsPerAngle} caption/item)</span>
            <div className="row">
              <button className="btn ghost sm" onClick={() => setShowAddAngle((v) => !v)}>+ Custom</button>
              <button className="btn ghost sm" onClick={async () => { await apiFetch("/api/angles/reset", { method: "POST" }); onRefresh(); }}>Reset</button>
            </div>
          </div>

          {showAddAngle && (
            <form onSubmit={handleAddAngle} className="angle-row" style={{ borderColor: "var(--primary)" }}>
              <input
                placeholder="Nama angle..."
                value={newAngleName}
                onChange={(e) => setNewAngleName(e.target.value)}
              />
              <textarea
                rows="2"
                placeholder="Instruksi gaya cerita..."
                value={newAngleInst}
                onChange={(e) => setNewAngleInst(e.target.value)}
              />
              <div className="row">
                <button type="submit" className="btn primary sm">Simpan Angle</button>
                <button type="button" className="btn ghost sm" onClick={() => setShowAddAngle(false)}>Batal</button>
              </div>
            </form>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {angles.map((ang) => (
              <div key={ang.id} className={`angle-row ${ang.is_active ? "" : "inactive"}`}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <label className="row" style={{ cursor: "pointer", fontWeight: 500 }}>
                    <input
                      type="checkbox"
                      checked={!!ang.is_active}
                      onChange={() => toggleAngleActive(ang)}
                      style={{ width: "auto" }}
                    />
                    <span>{ang.name}</span>
                  </label>
                  <div className="row" style={{ gap: 4 }}>
                    <button
                      className="btn ghost sm"
                      onClick={() => {
                        if (expandedAngleId === ang.id) {
                          setExpandedAngleId(null);
                        } else {
                          setExpandedAngleId(ang.id);
                          setEditAngleDraft({ name: ang.name, instruction: ang.instruction });
                        }
                      }}
                    >
                      {expandedAngleId === ang.id ? "Tutup" : "Edit"}
                    </button>
                    {!ang.is_default && (
                      <button
                        className="btn ghost sm"
                        style={{ color: "#fca5a5" }}
                        onClick={async () => {
                          await apiFetch(`/api/angles/${ang.id}`, { method: "DELETE" });
                          onRefresh();
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                </div>

                {expandedAngleId === ang.id && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
                    <input
                      value={editAngleDraft.name}
                      onChange={(e) => setEditAngleDraft({ ...editAngleDraft, name: e.target.value })}
                    />
                    <textarea
                      rows="2"
                      value={editAngleDraft.instruction}
                      onChange={(e) => setEditAngleDraft({ ...editAngleDraft, instruction: e.target.value })}
                    />
                    <div className="row">
                      <button className="btn success sm" onClick={() => handleSaveAngleEdit(ang.id)}>Simpan</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Compact Batch Runner */}
        <div className="card">
          <div className="card-title">
            <span>Batch Queue</span>
            <span className={`badge ${jobStatus.worker_state === "running" ? "green" : jobStatus.worker_state === "paused" ? "amber" : ""}`}>
              {jobStatus.worker_state}
            </span>
          </div>

          <div className="row">
            <select style={{ flex: 1 }} value={targetFilter} onChange={(e) => setTargetFilter(e.target.value)}>
              <option value="pending">Pending / Gagal</option>
              <option value="failed">Ulangi Gagal Saja</option>
              <option value="all">Semua Ulang</option>
            </select>
            {mode === "text_only" && (
              <select style={{ flex: 1 }} value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="per_image">Per Gambar</option>
                <option value="per_review">Per Ulasan</option>
                <option value="per_product">Per Produk</option>
              </select>
            )}
            <button className="btn primary" onClick={handleStartBatch} disabled={jobStatus.worker_state !== "idle"}>
              Mulai Batch
            </button>
            {jobStatus.worker_state === "running" && (
              <button className="btn warning" onClick={() => handleJobAction("pause")}>Pause</button>
            )}
            {jobStatus.worker_state === "paused" && (
              <button className="btn success" onClick={() => handleJobAction("resume")}>Resume</button>
            )}
            {(jobStatus.worker_state === "running" || jobStatus.worker_state === "paused") && (
              <button className="btn danger" onClick={() => handleJobAction("stop")}>Stop</button>
            )}
          </div>

          {job && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div className="row" style={{ justifyContent: "space-between", fontSize: 11.5 }}>
                <span className="muted">{job.last_message}</span>
                <span>
                  <b>{job.processed_items}/{job.total_items}</b> ({pct}%) · OK {job.success_items} · Err {job.failed_items}
                </span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}

          {jobStatus.logs?.length > 0 && (
            <div className="log-box">
              {jobStatus.logs.slice(-10).map((ln, i) => (
                <div key={i}>{ln}</div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* RIGHT: Single Preview & Mockup */}
      <div className="card" style={{ position: "sticky", top: 16 }}>
        <div className="card-title">Uji 1 Item & Preview FB</div>

        <select value={selectedImageId} onChange={(e) => setSelectedImageId(e.target.value)}>
          <option value="">-- Tanpa Gambar (Text-Only Produk) --</option>
          {sampleImages.map((im) => (
            <option key={im.id} value={im.id}>
              #{im.id} · {im.file_name} [{im.caption_status}]
            </option>
          ))}
        </select>

        {selectedImgObj && (
          <div className="row" style={{ gap: 10 }}>
            <img
              className="thumb-sm"
              src={`/api/image?id=${selectedImgObj.id}`}
              alt={selectedImgObj.file_name}
              onClick={() => onPreviewImage(selectedImgObj)}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 500 }}>{selectedImgObj.clean_topic}</div>
              <div className="muted">Visual: {selectedImgObj.visual_status} · Caption: {selectedImgObj.caption_count}</div>
            </div>
            <button className="btn secondary sm" onClick={() => handleCopyPreviewImage(selectedImgObj.id)}>
              {copiedKey === "img" ? "Gambar Tersalin! (Ctrl+V)" : "Salin Gambar"}
            </button>
          </div>
        )}

        <button className="btn success" onClick={handleGenerateSingle} disabled={singleRunning}>
          {singleRunning ? "Memproses..." : `Generate Uji (${activeAngles.length} × ${versionsPerAngle})`}
        </button>

        {studioMsg.text && (
          <div className={`alert ${studioMsg.type === "err" ? "err" : "ok"}`}>{studioMsg.text}</div>
        )}

        {singleResult?.entries?.length > 0 && (
          <>
            <div className="row" style={{ gap: 4 }}>
              {singleResult.entries.map((ent, idx) => (
                <button
                  key={idx}
                  className={`btn sm ${idx === activePreviewIdx ? "primary" : "secondary"}`}
                  onClick={() => setActivePreviewIdx(idx)}
                >
                  {ent.angle_slug} #{ent.version_no}
                </button>
              ))}
            </div>

            {currentPreviewEntry && (
              <>
                <div className="fb-mockup">
                  <div className="fb-head">
                    <div className="fb-avatar">A</div>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>Akun Organik</div>
                      <div style={{ fontSize: 11, color: "#65676b" }}>{currentPreviewEntry.angle_name} · v{currentPreviewEntry.version_no}</div>
                    </div>
                  </div>
                  <div className="fb-body">{currentPreviewEntry.caption_text}</div>
                  {selectedImgObj && <img className="fb-photo" src={`/api/image?id=${selectedImgObj.id}`} alt="Preview" />}
                  <div className="fb-footer">
                    <span>Suka</span>
                    <span>Komentar</span>
                    <span>Bagikan</span>
                  </div>
                </div>

                <div className="row">
                  <button
                    className="btn primary sm"
                    style={{ flex: 1 }}
                    onClick={() => handleCopyPreviewCaption(currentPreviewEntry.caption_text)}
                  >
                    {copiedKey === "cap" ? "Caption Tersalin!" : "Salin Caption"}
                  </button>
                  {selectedImgObj && (
                    <button
                      className="btn secondary sm"
                      style={{ flex: 1 }}
                      onClick={() => handleCopyPreviewImage(selectedImgObj.id)}
                    >
                      {copiedKey === "img" ? "Gambar Tersalin! (Ctrl+V di FB)" : "Salin Gambar (Ctrl+V)"}
                    </button>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
 * TAB 3: DATABASE CAPTIONS (PAGINATED + OPSI A SALIN GAMBAR)
 * ==========================================================================*/
const SCOPE_LABELS = {
  per_image: "Per Gambar",
  per_review: "Per Ulasan",
  per_product: "Per Produk",
};

function DatabaseTab({ products, angles, workerState, onRefreshStats, onPreviewImage, onOpenImages }) {
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [limit, setLimit] = useState(24);
  const [search, setSearch] = useState("");
  const [productId, setProductId] = useState("");
  const [angleSlug, setAngleSlug] = useState("");
  const [mode, setMode] = useState("");
  const [batchScope, setBatchScope] = useState("");
  const [usageStatus, setUsageStatus] = useState("");
  const [loading, setLoading] = useState(false);

  const [copyBadge, setCopyBadge] = useState({ id: null, kind: "" });
  const [copyErr, setCopyErr] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [draftText, setDraftText] = useState("");

  const fetchCaptions = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (search.trim()) qs.set("q", search.trim());
      if (productId) qs.set("product_id", productId);
      if (angleSlug) qs.set("angle", angleSlug);
      if (mode) qs.set("mode", mode);
      if (batchScope) qs.set("batch_scope", batchScope);
      if (usageStatus) qs.set("usage_status", usageStatus);

      const res = await apiFetch(`/api/captions?${qs.toString()}`);
      setItems(res.items || []);
      setTotal(res.total || 0);
      setTotalPages(res.total_pages || 1);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [page, limit, search, productId, angleSlug, mode, batchScope, usageStatus]);

  useEffect(() => {
    const t = setTimeout(fetchCaptions, 180);
    return () => clearTimeout(t);
  }, [fetchCaptions]);

  const handleCopyCaption = async (item) => {
    await navigator.clipboard.writeText(item.caption_text);
    setCopyBadge({ id: item.id, kind: "cap" });
    setTimeout(() => setCopyBadge({ id: null, kind: "" }), 1300);
  };

  const handleCopyImage = async (item) => {
    setCopyErr("");
    try {
      await copyImageToClipboard(item.image_id);
      setCopyBadge({ id: item.id, kind: "img" });
      setTimeout(() => setCopyBadge({ id: null, kind: "" }), 1600);
    } catch (err) {
      setCopyErr("Gagal salin gambar: " + err.message);
    }
  };

  const handleTogglePosted = async (item) => {
    const nextStatus = item.usage_status === "posted" ? "unused" : "posted";
    await apiFetch(`/api/captions/${item.id}`, {
      method: "PATCH",
      body: JSON.stringify({ usage_status: nextStatus }),
    });
    fetchCaptions();
    onRefreshStats();
  };

  const handleSaveEdit = async (id) => {
    await apiFetch(`/api/captions/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ caption_text: draftText }),
    });
    setEditingId(null);
    fetchCaptions();
  };

  const handleDelete = async (id) => {
    await apiFetch(`/api/captions/${id}`, { method: "DELETE" });
    fetchCaptions();
    onRefreshStats();
  };

  const buildExportUrl = (fmt) => {
    const qs = new URLSearchParams({ format: fmt });
    if (search.trim()) qs.set("q", search.trim());
    if (productId) qs.set("product_id", productId);
    if (angleSlug) qs.set("angle", angleSlug);
    if (mode) qs.set("mode", mode);
    if (batchScope) qs.set("batch_scope", batchScope);
    if (usageStatus) qs.set("usage_status", usageStatus);
    return `/api/export?${qs.toString()}`;
  };

  return (
    <div className="card">
      <div className="card-title">
        <span>Captions ({total.toLocaleString("id-ID")})</span>
        <div className="row">
          <ClearDatabaseControls workerState={workerState} onCleared={() => { fetchCaptions(); onRefreshStats(); }} compact={true} />
          <a className="btn secondary sm" href={buildExportUrl("csv")}>CSV</a>
          <a className="btn secondary sm" href={buildExportUrl("json")}>JSON</a>
          <a className="btn secondary sm" href={buildExportUrl("txt")}>TXT</a>
        </div>
      </div>

      {/* Filters */}
      <div className="row" style={{ gap: 8 }}>
        <div style={{ flex: "2 1 180px" }}>
          <input
            placeholder="Cari kata (FTS5)..."
            value={search}
            onChange={(e) => { setPage(1); setSearch(e.target.value); }}
          />
        </div>
        <div style={{ flex: "1 1 140px" }}>
          <select value={productId} onChange={(e) => { setPage(1); setProductId(e.target.value); }}>
            <option value="">Semua Produk</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>{p.clean_topic}</option>
            ))}
          </select>
        </div>
        <div style={{ flex: "1 1 130px" }}>
          <select value={angleSlug} onChange={(e) => { setPage(1); setAngleSlug(e.target.value); }}>
            <option value="">Semua Angle</option>
            {angles.map((a) => (
              <option key={a.slug} value={a.slug}>{a.name}</option>
            ))}
          </select>
        </div>
        <div style={{ flex: "1 1 120px" }}>
          <select value={batchScope} onChange={(e) => { setPage(1); setBatchScope(e.target.value); }}>
            <option value="">Semua Metode Batch</option>
            <option value="per_image">Per Gambar</option>
            <option value="per_review">Per Ulasan</option>
            <option value="per_product">Per Produk</option>
          </select>
        </div>
        <div style={{ flex: "1 1 115px" }}>
          <select value={mode} onChange={(e) => { setPage(1); setMode(e.target.value); }}>
            <option value="">Semua Mode</option>
            <option value="two_step_visual">Two-Step Visual</option>
            <option value="text_only">Text-Only</option>
          </select>
        </div>
        <div style={{ flex: "1 1 110px" }}>
          <select value={usageStatus} onChange={(e) => { setPage(1); setUsageStatus(e.target.value); }}>
            <option value="">Semua Status</option>
            <option value="unused">Siap Post</option>
            <option value="posted">Sudah Post</option>
          </select>
        </div>
      </div>

      {copyErr && <div className="alert err">{copyErr}</div>}

      {loading ? (
        <div className="muted" style={{ padding: 28, textAlign: "center" }}>Memuat...</div>
      ) : items.length === 0 ? (
        <div className="muted" style={{ padding: 28, textAlign: "center" }}>Belum ada caption.</div>
      ) : (
        <div className="caption-grid">
          {items.map((item) => {
            const scopeKey = item.batch_scope || "per_image";
            return (
              <div key={item.id} className="caption-card">
                <div className="caption-card-top">
                  {item.image_id && (
                    <img
                      className="thumb-sm"
                      loading="lazy"
                      src={`/api/image?id=${item.image_id}`}
                      alt={item.file_name || "foto"}
                      onClick={() => onPreviewImage({ id: item.image_id, file_name: item.file_name, visual_summary: item.visual_summary })}
                    />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row" style={{ gap: 4 }}>
                      <span className="badge blue">{item.angle_name}</span>
                      <span className="badge">v{item.version_no}</span>
                      <span className="badge">{SCOPE_LABELS[scopeKey] || scopeKey}</span>
                      <span className={`badge ${item.usage_status === "posted" ? "green" : "amber"}`}>
                        {item.usage_status === "posted" ? "Posted" : "Siap"}
                      </span>
                    </div>
                    <div className="muted" style={{ marginTop: 3, fontSize: 11 }}>{item.clean_topic}</div>
                  </div>
                </div>

                {editingId === item.id ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <textarea rows="3" value={draftText} onChange={(e) => setDraftText(e.target.value)} />
                    <div className="row">
                      <button className="btn success sm" onClick={() => handleSaveEdit(item.id)}>Simpan</button>
                      <button className="btn ghost sm" onClick={() => setEditingId(null)}>Batal</button>
                    </div>
                  </div>
                ) : (
                  <div className="caption-text-box">{item.caption_text}</div>
                )}

                <div className="row" style={{ justifyContent: "space-between", paddingTop: 2 }}>
                  <div className="row" style={{ gap: 5 }}>
                    <button className="btn primary sm" onClick={() => handleCopyCaption(item)}>
                      {copyBadge.id === item.id && copyBadge.kind === "cap" ? "Tersalin!" : "Salin Teks"}
                    </button>
                    {item.image_id ? (
                      <button
                        className="btn secondary sm"
                        onClick={() => handleCopyImage(item)}
                        title="Salin gambar ke clipboard — tinggal Ctrl+V di kotak posting Facebook"
                      >
                        {copyBadge.id === item.id && copyBadge.kind === "img" ? "Gambar Tersalin! (Ctrl+V)" : "Salin Gambar"}
                      </button>
                    ) : scopeKey === "per_review" ? (
                      <button
                        className="btn secondary sm"
                        onClick={() =>
                          onOpenImages({
                            productId: String(item.product_id),
                            reviewRef: item.review_ref || "",
                            label: `Foto ulasan (${item.clean_topic})`,
                          })
                        }
                      >
                        Lihat Gambar Ulasan &rarr;
                      </button>
                    ) : (
                      <button
                        className="btn secondary sm"
                        onClick={() =>
                          onOpenImages({
                            productId: String(item.product_id),
                            reviewRef: "",
                            label: `Semua foto (${item.clean_topic})`,
                          })
                        }
                      >
                        Lihat Gambar Produk &rarr;
                      </button>
                    )}
                  </div>
                  <div className="row" style={{ gap: 2 }}>
                    <button className="btn ghost sm" onClick={() => handleTogglePosted(item)}>
                      {item.usage_status === "posted" ? "Batal Post" : "Tandai Post"}
                    </button>
                    <button
                      className="btn ghost sm"
                      onClick={() => { setEditingId(item.id); setDraftText(item.caption_text); }}
                    >
                      Edit
                    </button>
                    <button className="btn ghost sm" style={{ color: "#fca5a5" }} onClick={() => handleDelete(item.id)}>
                      ×
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="pagination">
        <span className="muted">Hal {page}/{totalPages} ({total.toLocaleString("id-ID")} data)</span>
        <div className="row">
          <select style={{ width: "auto" }} value={limit} onChange={(e) => { setPage(1); setLimit(Number(e.target.value)); }}>
            <option value="24">24 / hal</option>
            <option value="48">48 / hal</option>
            <option value="100">100 / hal</option>
          </select>
          <button className="btn secondary sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</button>
          <button className="btn secondary sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * TAB 4: DB IMAGES (TABEL PER PRODUK + SALIN GAMBAR)
 * ==========================================================================*/
function ImagesDbTab({ products, preset, onClearPreset, onPreviewImage }) {
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [limit, setLimit] = useState(24);
  const [productId, setProductId] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [reviewRef, setReviewRef] = useState("");
  const [presetLabel, setPresetLabel] = useState("");
  const [fallbackUsed, setFallbackUsed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copiedId, setCopiedId] = useState(null);
  const [copyErr, setCopyErr] = useState("");

  useEffect(() => {
    if (!preset) return;
    setPage(1);
    setProductId(preset.productId || "");
    setReviewRef(preset.reviewRef || "");
    setPresetLabel(preset.label || "");
    setSearch("");
    setStatus("");
  }, [preset]);

  const fetchImages = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (productId) qs.set("product_id", productId);
      if (status) qs.set("status", status);
      if (search.trim()) qs.set("q", search.trim());
      if (reviewRef) qs.set("review_ref", reviewRef);

      const res = await apiFetch(`/api/images?${qs.toString()}`);
      setItems(res.items || []);
      setTotal(res.total || 0);
      setTotalPages(res.total_pages || 1);
      setFallbackUsed(!!res.fallback_to_product);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [page, limit, productId, status, search, reviewRef]);

  useEffect(() => {
    const t = setTimeout(fetchImages, 150);
    return () => clearTimeout(t);
  }, [fetchImages]);

  const handleCopyImg = async (im) => {
    setCopyErr("");
    try {
      await copyImageToClipboard(im.id);
      setCopiedId(im.id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch (err) {
      setCopyErr("Gagal salin gambar: " + err.message);
    }
  };

  const resetReviewFilter = () => {
    setReviewRef("");
    setPresetLabel("");
    setPage(1);
    if (onClearPreset) onClearPreset();
  };

  const resetAllFilters = () => {
    setProductId("");
    setStatus("");
    setSearch("");
    resetReviewFilter();
  };

  // Group current page images by product_id to display tables per product cleanly
  const groupedByProduct = items.reduce((acc, im) => {
    const key = String(im.product_id);
    if (!acc[key]) {
      acc[key] = {
        product_id: im.product_id,
        clean_topic: im.clean_topic,
        product_name: im.product_name,
        rows: [],
      };
    }
    acc[key].rows.push(im);
    return acc;
  }, {});
  const productGroups = Object.values(groupedByProduct);

  return (
    <div className="card">
      <div className="card-title">
        <span>DB Images ({total.toLocaleString("id-ID")} foto)</span>
        {(productId || reviewRef || search || status) && (
          <button className="btn secondary sm" onClick={resetAllFilters}>Tampilkan Semua</button>
        )}
      </div>

      {/* Filters */}
      <div className="row" style={{ gap: 8 }}>
        <div style={{ flex: "2 1 200px" }}>
          <input
            placeholder="Cari nama file, author, atau isi ulasan..."
            value={search}
            onChange={(e) => { setPage(1); setSearch(e.target.value); }}
          />
        </div>
        <div style={{ flex: "1 1 180px" }}>
          <select
            value={productId}
            onChange={(e) => {
              setPage(1);
              setProductId(e.target.value);
              setReviewRef("");
              setPresetLabel("");
            }}
          >
            <option value="">Semua Produk</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>{p.clean_topic} ({p.total_images})</option>
            ))}
          </select>
        </div>
        <div style={{ flex: "1 1 130px" }}>
          <select value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }}>
            <option value="">Semua Status</option>
            <option value="done">Done</option>
            <option value="pending">Pending</option>
            <option value="failed">Failed</option>
          </select>
        </div>
      </div>

      {reviewRef && (
        <div className="alert ok" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <span>
            {fallbackUsed
              ? "Ulasan ini tidak melampirkan foto khusus — menampilkan seluruh foto produk terkait."
              : `Menampilkan foto khusus untuk: ${presetLabel || "ulasan terpilih"}`}
          </span>
          <button className="btn ghost sm" onClick={resetReviewFilter}>Lihat Semua Foto Produk Ini</button>
        </div>
      )}

      {copyErr && <div className="alert err">{copyErr}</div>}

      {loading ? (
        <div className="muted" style={{ padding: 28, textAlign: "center" }}>Memuat gambar...</div>
      ) : productGroups.length === 0 ? (
        <div className="muted" style={{ padding: 28, textAlign: "center" }}>Tidak ada gambar yang cocok.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {productGroups.map((grp) => (
            <div key={grp.product_id} style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-md)", overflow: "hidden" }}>
              <div style={{ background: "var(--surface-2)", padding: "8px 12px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div>
                  <span style={{ fontWeight: 600 }}>{grp.clean_topic}</span>
                  <span className="muted" style={{ marginLeft: 8, fontSize: 11 }}>{grp.product_name}</span>
                </div>
                <span className="badge">{grp.rows.length} foto di halaman ini</span>
              </div>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: 68 }}>Foto</th>
                      <th>File & Status</th>
                      <th>Ulasan Pembeli</th>
                      <th style={{ width: 150, textAlign: "right" }}>Aksi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {grp.rows.map((im) => (
                      <tr key={im.id}>
                        <td>
                          <img
                            className="thumb-sm"
                            loading="lazy"
                            src={`/api/image?id=${im.id}`}
                            alt={im.file_name}
                            onClick={() => onPreviewImage(im)}
                          />
                        </td>
                        <td>
                          <div style={{ fontWeight: 500 }}>#{im.id} · {im.file_name}</div>
                          <div className="row" style={{ gap: 4, marginTop: 3 }}>
                            <span className={`badge ${im.caption_status === "done" ? "green" : im.caption_status === "failed" ? "amber" : ""}`}>
                              {im.caption_status}
                            </span>
                            <span className="muted" style={{ fontSize: 11 }}>{Math.round((im.file_size || 0) / 1024)} KB</span>
                            <span className="muted" style={{ fontSize: 11 }}>· {im.caption_count} caption</span>
                          </div>
                        </td>
                        <td>
                          {im.review_author || im.review_text ? (
                            <div style={{ maxWidth: 380 }}>
                              {im.review_author && <div style={{ fontWeight: 500, fontSize: 11.5 }}>{im.review_author}</div>}
                              {im.review_text && <div className="muted" style={{ fontSize: 11.5 }}>{im.review_text.slice(0, 140)}</div>}
                            </div>
                          ) : (
                            <span className="muted">-</span>
                          )}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            className="btn primary sm"
                            onClick={() => handleCopyImg(im)}
                            title="Salin gambar ke clipboard — tinggal Ctrl+V di kotak posting Facebook"
                          >
                            {copiedId === im.id ? "Tersalin! (Ctrl+V)" : "Salin Gambar"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="pagination">
        <span className="muted">Hal {page}/{totalPages} ({total.toLocaleString("id-ID")} foto)</span>
        <div className="row">
          <select style={{ width: "auto" }} value={limit} onChange={(e) => { setPage(1); setLimit(Number(e.target.value)); }}>
            <option value="24">24 / hal</option>
            <option value="48">48 / hal</option>
            <option value="100">100 / hal</option>
          </select>
          <button className="btn secondary sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</button>
          <button className="btn secondary sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * SETTINGS & DATABASE MAINTENANCE MODAL
 * ==========================================================================*/
function SettingsModal({ settings, stats, workerState, onClose, onSaved }) {
  const [form, setForm] = useState(settings);
  const [status, setStatus] = useState("");

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const provider = form.provider || "nvidia";
  const visionList = VISION_PRESETS[provider] || [];
  const textList = TEXT_PRESETS[provider] || [];

  const handleSave = async (e) => {
    e.preventDefault();
    setStatus("Menyimpan...");
    try {
      await apiFetch("/api/settings", { method: "POST", body: JSON.stringify(form) });
      if (form.api_key) localStorage.setItem("nv_api_key", form.api_key);
      setStatus("Tersimpan.");
      await onSaved();
    } catch (err) {
      setStatus("Gagal: " + err.message);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()}>
        <div className="card-title">
          <span>Pengaturan AI & Database</span>
          <button className="btn ghost sm" onClick={onClose}>Tutup</button>
        </div>

        <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="grid-2">
            <div className="field">
              <label>Provider AI</label>
              <select
                value={provider}
                onChange={(e) => {
                  const p = e.target.value;
                  setForm({
                    ...form,
                    provider: p,
                    vision_model: (VISION_PRESETS[p]?.[0]?.id) || form.vision_model,
                    text_model: (TEXT_PRESETS[p]?.[0]?.id) || form.text_model,
                  });
                }}
              >
                <option value="nvidia">NVIDIA NIM</option>
                <option value="openai">OpenAI (ChatGPT)</option>
                <option value="deepseek">DeepSeek AI</option>
                <option value="custom">Custom / OpenRouter</option>
              </select>
            </div>

            <div className="field">
              <label>API Key</label>
              <input
                type="password"
                value={form.api_key || ""}
                onChange={(e) => setForm({ ...form, api_key: e.target.value })}
                placeholder="nvapi-... / sk-..."
              />
            </div>
          </div>

          {provider === "custom" && (
            <div className="field">
              <label>Custom Endpoint URL</label>
              <input
                value={form.endpoint || ""}
                onChange={(e) => setForm({ ...form, endpoint: e.target.value })}
                placeholder="https://openrouter.ai/api/v1/chat/completions"
              />
            </div>
          )}

          <div className="grid-2">
            <div className="field">
              <label>Model Vision (Image-to-Text)</label>
              {visionList.length > 0 && (
                <select
                  value={visionList.some((m) => m.id === form.vision_model) ? form.vision_model : "__custom"}
                  onChange={(e) => e.target.value !== "__custom" && setForm({ ...form, vision_model: e.target.value })}
                >
                  {visionList.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  <option value="__custom">Custom...</option>
                </select>
              )}
              <input
                value={form.vision_model || ""}
                onChange={(e) => setForm({ ...form, vision_model: e.target.value })}
              />
            </div>

            <div className="field">
              <label>Model Text-to-Text</label>
              {textList.length > 0 && (
                <select
                  value={textList.some((m) => m.id === form.text_model) ? form.text_model : "__custom"}
                  onChange={(e) => e.target.value !== "__custom" && setForm({ ...form, text_model: e.target.value })}
                >
                  {textList.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  <option value="__custom">Custom...</option>
                </select>
              )}
              <input
                value={form.text_model || ""}
                onChange={(e) => setForm({ ...form, text_model: e.target.value })}
              />
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label>Paralel Worker (1–4) & Delay (ms)</label>
              <div className="row">
                <input
                  type="number"
                  min="1"
                  max="4"
                  value={form.concurrency || "2"}
                  onChange={(e) => setForm({ ...form, concurrency: e.target.value })}
                  style={{ width: 70 }}
                />
                <input
                  type="number"
                  min="0"
                  step="100"
                  value={form.delay_ms || "1200"}
                  onChange={(e) => setForm({ ...form, delay_ms: e.target.value })}
                  style={{ flex: 1 }}
                />
              </div>
            </div>

            <div className="field">
              <label>Max Retry & Default Versi</label>
              <div className="row">
                <input
                  type="number"
                  min="0"
                  max="10"
                  value={form.max_retries || "3"}
                  onChange={(e) => setForm({ ...form, max_retries: e.target.value })}
                  style={{ flex: 1 }}
                />
                <input
                  type="number"
                  min="1"
                  max="10"
                  value={form.versions_per_angle || "3"}
                  onChange={(e) => setForm({ ...form, versions_per_angle: e.target.value })}
                  style={{ flex: 1 }}
                />
              </div>
            </div>
          </div>

          <div className="field">
            <label>Instruksi Tambahan Global</label>
            <input
              value={form.custom_rules || ""}
              onChange={(e) => setForm({ ...form, custom_rules: e.target.value })}
              placeholder="Opsional..."
            />
          </div>

          <div className="row" style={{ justifyContent: "space-between" }}>
            <span className="muted">{status}</span>
            <button type="submit" className="btn primary">Simpan Pengaturan</button>
          </div>
        </form>

        <div className="divider" />

        <div className="card-title">
          <span>Manajemen Database</span>
          <span className="muted" style={{ fontSize: 11 }}>{stats.db_size_mb} MB</span>
        </div>
        <ClearDatabaseControls workerState={workerState} onCleared={onSaved} compact={false} />
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
