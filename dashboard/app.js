const { useState, useEffect, useCallback, useMemo, useRef } = React;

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
 * ERROR BOUNDARY (Task 10)
 * ==========================================================================*/
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }
  componentDidCatch(error, errorInfo) {
    console.error("ErrorBoundary caught an error:", error, errorInfo);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="card" style={{ padding: 28, margin: "16px 0", textAlign: "center" }}>
          <div style={{ fontSize: 32, marginBottom: 8 }}>⚠️</div>
          <h3 style={{ color: "var(--danger)", marginBottom: 8 }}>Terjadi kendala pada tampilan menu ini</h3>
          <p className="muted" style={{ maxWidth: 520, margin: "0 auto 16px", fontSize: 12 }}>
            {String(this.state.error?.message || this.state.error)}
          </p>
          <button
            className="btn primary sm"
            onClick={() => this.setState({ hasError: false, error: null })}
          >
            Muat Ulang Tampilan
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

/* ============================================================================
 * ROOT APP (MINIMALIST SHELL)
 * ==========================================================================*/
function App() {
  const [mainMenu, setMainMenu] = useState("caption"); // "caption" | "content_mgmt"
  const [activeTab, setActiveTab] = useState("studio");
  const [stats, setStats] = useState({
    products: 0,
    images: { total: 0, pending: 0, processing: 0, done: 0, failed: 0, visual_cached: 0 },
    captions: { total: 0, unused: 0, posted: 0, archived: 0 },
    accounts: 0,
    schedules: 0,
    db_size_mb: 0,
  });
  const [products, setProducts] = useState([]);
  const [angles, setAngles] = useState([]);
  const [settings, setSettings] = useState({});
  const [jobStatus, setJobStatus] = useState({ worker_state: "idle", job: null, logs: [] });
  const [showSettings, setShowSettings] = useState(false);
  const [modalImage, setModalImage] = useState(null);
  const [dbImagesPreset, setDbImagesPreset] = useState(null);
  const [schedulePreset, setSchedulePreset] = useState(null);

  const openDbImagesFor = useCallback((preset) => {
    setDbImagesPreset({ ...preset, ts: Date.now() });
    setMainMenu("caption");
    setActiveTab("images");
  }, []);

  const openScheduleForAccount = useCallback((accId) => {
    setSchedulePreset({ accountId: accId, openModal: true, ts: Date.now() });
    setMainMenu("content_mgmt");
    setActiveTab("schedules");
  }, []);

  const openScheduleWithCaption = useCallback((captionText, imageUrl) => {
    setSchedulePreset({ captionText, imageUrl, ts: Date.now() });
    setMainMenu("content_mgmt");
    setActiveTab("schedules");
  }, []);

  const handleClearSchedulePreset = useCallback(() => {
    setSchedulePreset(null);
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
            <span><b>{stats.accounts || 0}</b> Akun</span>
            <span className="sep">·</span>
            <span><b>{stats.schedules || 0}</b> Jadwal</span>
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

          <button
            className="btn-icon danger-hover"
            title="Matikan Server Dashboard"
            onClick={async () => {
              if (!window.confirm("Matikan server Dashboard? Setelah dimatikan, Anda dapat menutup tab browser ini.")) return;
              try {
                await apiFetch("/api/server/shutdown", { method: "POST" });
                alert("Server telah dinonaktifkan. Anda dapat menutup tab browser ini.");
              } catch (_) {
                alert("Server telah dinonaktifkan. Anda dapat menutup tab browser ini.");
              }
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
              <line x1="12" y1="2" x2="12" y2="12" />
            </svg>
          </button>
        </div>
      </header>

      {/* 2-Level Navigation Bar (Task 9) */}
      <div className="nav-container">
        {/* Level 1: Main Menu Switcher */}
        <div className="main-menu-bar">
          <button
            className={`main-menu-btn ${mainMenu === "caption" ? "active" : ""}`}
            onClick={() => {
              setMainMenu("caption");
              if (activeTab === "accounts" || activeTab === "schedules") setActiveTab("studio");
            }}
          >
            <span>✍️</span> Caption
          </button>
          <button
            className={`main-menu-btn ${mainMenu === "content_mgmt" ? "active" : ""}`}
            onClick={() => {
              setMainMenu("content_mgmt");
              if (activeTab !== "accounts" && activeTab !== "schedules") setActiveTab("accounts");
            }}
          >
            <span>📅</span> Manajemen Konten
          </button>
        </div>

        {/* Level 2: Sub-tabs */}
        <nav className="nav-bar" style={{ flexWrap: "wrap" }}>
          {mainMenu === "caption" ? (
            <>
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
              <button className={`nav-btn ${activeTab === "non_extract_text" ? "active" : ""}`} onClick={() => setActiveTab("non_extract_text")}>
                Non Extract (Text)
              </button>
              <button className={`nav-btn ${activeTab === "non_extract_images" ? "active" : ""}`} onClick={() => setActiveTab("non_extract_images")}>
                Non Extract (Images)
              </button>
            </>
          ) : (
            <>
              <button className={`nav-btn ${activeTab === "accounts" ? "active" : ""}`} onClick={() => setActiveTab("accounts")}>
                Akun ({stats.accounts || 0})
              </button>
              <button className={`nav-btn ${activeTab === "schedules" ? "active" : ""}`} onClick={() => setActiveTab("schedules")}>
                Penjadwalan ({stats.schedules || 0})
              </button>
            </>
          )}
        </nav>
      </div>

      <ErrorBoundary>
        {mainMenu === "caption" && activeTab === "import" && (
          <ImportTab products={products} workerState={jobStatus.worker_state} onRefresh={loadCoreData} />
        )}
        {mainMenu === "caption" && activeTab === "studio" && (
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
        {mainMenu === "caption" && activeTab === "database" && (
          <DatabaseTab
            products={products}
            angles={angles}
            workerState={jobStatus.worker_state}
            onRefreshStats={loadCoreData}
            onPreviewImage={setModalImage}
            onOpenImages={openDbImagesFor}
            onScheduleCaption={(item) =>
              openScheduleWithCaption(
                item.caption_text,
                item.image_id ? `/api/image?id=${item.image_id}` : ""
              )
            }
          />
        )}
        {mainMenu === "caption" && activeTab === "images" && (
          <ImagesDbTab
            products={products}
            preset={dbImagesPreset}
            onClearPreset={() => setDbImagesPreset(null)}
            onPreviewImage={setModalImage}
          />
        )}
        {mainMenu === "caption" && activeTab === "non_extract_text" && (
          <NonExtractTextTab
            angles={angles}
            onRefreshStats={loadCoreData}
            onOpenCaptions={() => setActiveTab("database")}
            onScheduleCaption={(txt) => openScheduleWithCaption(txt, "")}
          />
        )}
        {mainMenu === "caption" && activeTab === "non_extract_images" && (
          <NonExtractImagesTab
            onRefreshStats={loadCoreData}
            onOpenDbImages={() => setActiveTab("images")}
            onScheduleImage={(url) => openScheduleWithCaption("", url)}
          />
        )}
        {mainMenu === "content_mgmt" && activeTab === "accounts" && (
          <AccountsTab
            onOpenSchedule={openScheduleForAccount}
            onRefreshStats={loadCoreData}
          />
        )}
        {mainMenu === "content_mgmt" && activeTab === "schedules" && (
          <SchedulesTab
            preset={schedulePreset}
            onClearPreset={handleClearSchedulePreset}
            onPreviewImage={setModalImage}
            onRefreshStats={loadCoreData}
          />
        )}
      </ErrorBoundary>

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
              <span>{modalImage.file_name || "Preview Foto"}</span>
              <button className="btn secondary sm" onClick={() => setModalImage(null)}>Tutup</button>
            </div>
            <img
              src={modalImage.url || (modalImage.id ? `/api/image?id=${modalImage.id}` : "")}
              alt={modalImage.file_name || "preview"}
            />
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

function DatabaseTab({ products, angles, workerState, onRefreshStats, onPreviewImage, onOpenImages, onScheduleCaption }) {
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
                    {onScheduleCaption && (
                      <button
                        className="btn ghost sm"
                        title="Jadwalkan postingan dengan caption ini"
                        onClick={() => onScheduleCaption(item)}
                      >
                        📅 Jadwalkan
                      </button>
                    )}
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

  const handleToggleHideReview = async (im) => {
    try {
      const res = await apiFetch("/api/images/toggle-review-hide", {
        method: "POST",
        body: JSON.stringify({ image_id: im.id }),
      });
      setItems((prev) =>
        prev.map((item) => (item.id === im.id ? { ...item, hide_review: res.hide_review } : item))
      );
    } catch (err) {
      alert("Gagal mengubah status ulasan: " + err.message);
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

              {/* 2-Column Sub-tables Split (Task 9) */}
              <div className="sub-tables-split" style={{ padding: 10 }}>
                {/* Sub-table Kolom Kiri */}
                <div className="sub-table-col">
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: 62 }}>Foto</th>
                        <th>File & Status</th>
                        <th style={{ width: 140, textAlign: "right" }}>Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {grp.rows.filter((_, idx) => idx % 2 === 0).map((im) => (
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
                            <div style={{ fontWeight: 600, fontSize: 12 }}>#{im.id} · {im.file_name}</div>
                            <div className="row" style={{ gap: 4, marginTop: 2, flexWrap: "wrap" }}>
                              <span className={`badge ${im.caption_status === "done" ? "green" : im.caption_status === "failed" ? "amber" : ""}`}>
                                {im.caption_status}
                              </span>
                              <span className="muted" style={{ fontSize: 11 }}>{Math.round((im.file_size || 0) / 1024)} KB</span>
                              <span className="muted" style={{ fontSize: 11 }}>· {im.caption_count} caption</span>
                            </div>
                            {!im.hide_review && (im.review_author || im.review_text) && (
                              <div className="image-review-snippet">
                                {im.review_author && <div style={{ fontWeight: 600 }}>{im.review_author}</div>}
                                {im.review_text && <div className="muted">{im.review_text.slice(0, 110)}</div>}
                              </div>
                            )}
                            {!!im.hide_review && (
                              <div className="muted" style={{ fontSize: 10.5, fontStyle: "italic", marginTop: 4 }}>
                                (Ulasan disembunyikan dari tabel)
                              </div>
                            )}
                          </td>
                          <td style={{ textAlign: "right", verticalAlign: "top" }}>
                            <div style={{ display: "flex", flexDirection: "column", gap: 5, alignItems: "flex-end" }}>
                              <button
                                className="btn primary sm"
                                style={{ whiteSpace: "nowrap", width: "100%", justifyContent: "center" }}
                                onClick={() => handleCopyImg(im)}
                                title="Salin gambar ke clipboard — tinggal Ctrl+V di kotak posting Facebook"
                              >
                                {copiedId === im.id ? "Tersalin!" : "Salin Gambar"}
                              </button>
                              {(im.review_author || im.review_text) && (
                                <button
                                  className="btn ghost sm"
                                  style={{ fontSize: 10.5, padding: "3px 6px", whiteSpace: "nowrap" }}
                                  onClick={() => handleToggleHideReview(im)}
                                  title={im.hide_review ? "Tampilkan kembali ulasan di sub-tabel" : "Sembunyikan ulasan dari sub-tabel (tetap tersimpan di database)"}
                                >
                                  {im.hide_review ? "Tampilkan Ulasan" : "Hapus/Sembunyikan"}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Sub-table Kolom Kanan */}
                <div className="sub-table-col">
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: 62 }}>Foto</th>
                        <th>File & Status</th>
                        <th style={{ width: 140, textAlign: "right" }}>Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {grp.rows.filter((_, idx) => idx % 2 === 1).length === 0 ? (
                        <tr>
                          <td colSpan="3" className="muted" style={{ textAlign: "center", padding: 20, fontSize: 11 }}>
                            -
                          </td>
                        </tr>
                      ) : (
                        grp.rows.filter((_, idx) => idx % 2 === 1).map((im) => (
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
                              <div style={{ fontWeight: 600, fontSize: 12 }}>#{im.id} · {im.file_name}</div>
                              <div className="row" style={{ gap: 4, marginTop: 2, flexWrap: "wrap" }}>
                                <span className={`badge ${im.caption_status === "done" ? "green" : im.caption_status === "failed" ? "amber" : ""}`}>
                                  {im.caption_status}
                                </span>
                                <span className="muted" style={{ fontSize: 11 }}>{Math.round((im.file_size || 0) / 1024)} KB</span>
                                <span className="muted" style={{ fontSize: 11 }}>· {im.caption_count} caption</span>
                              </div>
                              {!im.hide_review && (im.review_author || im.review_text) && (
                                <div className="image-review-snippet">
                                  {im.review_author && <div style={{ fontWeight: 600 }}>{im.review_author}</div>}
                                  {im.review_text && <div className="muted">{im.review_text.slice(0, 110)}</div>}
                                </div>
                              )}
                              {!!im.hide_review && (
                                <div className="muted" style={{ fontSize: 10.5, fontStyle: "italic", marginTop: 4 }}>
                                  (Ulasan disembunyikan dari tabel)
                                </div>
                              )}
                            </td>
                            <td style={{ textAlign: "right", verticalAlign: "top" }}>
                              <div style={{ display: "flex", flexDirection: "column", gap: 5, alignItems: "flex-end" }}>
                                <button
                                  className="btn primary sm"
                                  style={{ whiteSpace: "nowrap", width: "100%", justifyContent: "center" }}
                                  onClick={() => handleCopyImg(im)}
                                  title="Salin gambar ke clipboard — tinggal Ctrl+V di kotak posting Facebook"
                                >
                                  {copiedId === im.id ? "Tersalin!" : "Salin Gambar"}
                                </button>
                                {(im.review_author || im.review_text) && (
                                  <button
                                    className="btn ghost sm"
                                    style={{ fontSize: 10.5, padding: "3px 6px", whiteSpace: "nowrap" }}
                                    onClick={() => handleToggleHideReview(im)}
                                    title={im.hide_review ? "Tampilkan kembali ulasan di sub-tabel" : "Sembunyikan ulasan dari sub-tabel (tetap tersimpan di database)"}
                                  >
                                    {im.hide_review ? "Tampilkan Ulasan" : "Hapus/Sembunyikan"}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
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
 * HELPER: DATE FORMATTING & PICKERS (Task 9)
 * ==========================================================================*/
function formatDateIndo(dateStr) {
  if (!dateStr) return "-";
  try {
    const parts = dateStr.split("-");
    if (parts.length === 3) {
      const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
      return d.toLocaleDateString("id-ID", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
    }
    return dateStr;
  } catch (_) {
    return dateStr;
  }
}

function CaptionPickerModal({ onSelect, onClose }) {
  const [captions, setCaptions] = useState([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    const fetchCap = async () => {
      setLoading(true);
      try {
        const qs = new URLSearchParams({ limit: "30" });
        if (search.trim()) qs.set("q", search.trim());
        const res = await apiFetch(`/api/captions?${qs.toString()}`);
        if (active) setCaptions(res.items || []);
      } catch (e) {
        console.error(e);
      } finally {
        if (active) setLoading(false);
      }
    };
    const t = setTimeout(fetchCap, 150);
    return () => { active = false; clearTimeout(t); };
  }, [search]);

  return (
    <div className="modal-backdrop" onClick={onClose} style={{ zIndex: 1050 }}>
      <div className="modal-content" style={{ maxWidth: 640, maxHeight: "80vh" }} onClick={(e) => e.stopPropagation()}>
        <div className="card-title">
          <span>Pilih Caption dari Database</span>
          <button className="btn ghost sm" onClick={onClose}>✕</button>
        </div>
        <input
          placeholder="Cari caption, topik, angle..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          autoFocus
        />
        {loading ? (
          <div className="muted" style={{ padding: 24, textAlign: "center" }}>Memuat caption...</div>
        ) : captions.length === 0 ? (
          <div className="muted" style={{ padding: 24, textAlign: "center" }}>Tidak ada caption ditemukan.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: 420, overflowY: "auto", paddingRight: 4 }}>
            {captions.map((c) => (
              <div key={c.id} style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", padding: 10, background: "var(--surface-2)" }}>
                <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                  <div className="row" style={{ gap: 4 }}>
                    <span className="badge blue">{c.angle_name}</span>
                    <span className="muted" style={{ fontSize: 11 }}>{c.clean_topic}</span>
                  </div>
                  <button
                    className="btn primary sm"
                    style={{ fontSize: 11, padding: "2px 8px" }}
                    onClick={() => {
                      onSelect(c.caption_text, c.image_id ? `/api/image?id=${c.image_id}` : "");
                      onClose();
                    }}
                  >
                    Gunakan Ini
                  </button>
                </div>
                <div style={{ fontSize: 12, lineHeight: 1.45, whiteSpace: "pre-wrap", color: "var(--text)" }}>
                  {c.caption_text}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ImagePickerModal({ onSelect, onClose }) {
  const [images, setImages] = useState([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    const fetchImg = async () => {
      setLoading(true);
      try {
        const qs = new URLSearchParams({ limit: "36" });
        if (search.trim()) qs.set("q", search.trim());
        const res = await apiFetch(`/api/images?${qs.toString()}`);
        if (active) setImages(res.items || []);
      } catch (e) {
        console.error(e);
      } finally {
        if (active) setLoading(false);
      }
    };
    const t = setTimeout(fetchImg, 150);
    return () => { active = false; clearTimeout(t); };
  }, [search]);

  return (
    <div className="modal-backdrop" onClick={onClose} style={{ zIndex: 1050 }}>
      <div className="modal-content" style={{ maxWidth: 680, maxHeight: "80vh" }} onClick={(e) => e.stopPropagation()}>
        <div className="card-title">
          <span>Pilih Foto dari Database</span>
          <button className="btn ghost sm" onClick={onClose}>✕</button>
        </div>
        <input
          placeholder="Cari foto berdasarkan nama file, produk, atau ulasan..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          autoFocus
        />
        {loading ? (
          <div className="muted" style={{ padding: 24, textAlign: "center" }}>Memuat foto...</div>
        ) : images.length === 0 ? (
          <div className="muted" style={{ padding: 24, textAlign: "center" }}>Tidak ada foto ditemukan.</div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))", gap: 10, maxHeight: 420, overflowY: "auto", padding: 4 }}>
            {images.map((im) => (
              <div
                key={im.id}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-sm)",
                  padding: 6,
                  background: "var(--surface-2)",
                  cursor: "pointer",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 4,
                  textAlign: "center",
                }}
                onClick={() => {
                  onSelect(`/api/image?id=${im.id}`);
                  onClose();
                }}
                title={`Pilih foto: ${im.file_name}`}
              >
                <img
                  src={`/api/image?id=${im.id}`}
                  alt={im.file_name}
                  loading="lazy"
                  style={{ width: "100%", height: 75, objectFit: "cover", borderRadius: 4 }}
                />
                <span className="muted" style={{ fontSize: 10, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", width: "100%" }}>
                  {im.file_name}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
 * TAB: NON EXTRACT (TEXT) - Task 10
 * ==========================================================================*/
function NonExtractTextTab({ angles, onRefreshStats, onOpenCaptions, onScheduleCaption }) {
  const [topic, setTopic] = useState("");
  const [selectedAngles, setSelectedAngles] = useState([
    "relatable_story",
    "tips_edukatif",
    "curhat_emak",
    "solusi_masalah"
  ]);
  const [customAngleInput, setCustomAngleInput] = useState("");
  const [versionsCount, setVersionsCount] = useState(2);
  const [extraRules, setExtraRules] = useState("");
  const [copied, setCopied] = useState(false);
  const [jsonInput, setJsonInput] = useState("");
  const [parseError, setParseError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState(null);

  const defaultAnglePresets = useMemo(() => [
    { slug: "relatable_story", label: "Relatable Story / Curhat" },
    { slug: "tips_edukatif", label: "Tips Edukatif / How-To" },
    { slug: "curhat_emak", label: "Curhat Emak-Emak" },
    { slug: "solusi_masalah", label: "Solusi Masalah Nyata" },
    { slug: "humor_santai", label: "Humor Santai / Ringan" },
    { slug: "rekomendasi_jujur", label: "Rekomendasi Jujur (Soft)" },
    { slug: "mitos_vs_fakta", label: "Mitos vs Fakta" },
    { slug: "resep_kreatif", label: "Ide Kreatif / Lifehack" }
  ], []);

  const allAvailableAngles = useMemo(() => {
    const map = new Map();
    defaultAnglePresets.forEach(a => map.set(a.slug, a.label));
    (angles || []).forEach(a => {
      if (!map.has(a.slug)) {
        map.set(a.slug, a.name || a.slug);
      }
    });
    return Array.from(map.entries()).map(([slug, label]) => ({ slug, label }));
  }, [defaultAnglePresets, angles]);

  const toggleAngle = (slug) => {
    if (selectedAngles.includes(slug)) {
      if (selectedAngles.length === 1) {
        alert("Minimal pilih 1 sudut pandang (angle).");
        return;
      }
      setSelectedAngles(selectedAngles.filter(s => s !== slug));
    } else {
      setSelectedAngles([...selectedAngles, slug]);
    }
  };

  const handleAddCustomAngle = (e) => {
    e.preventDefault();
    const clean = customAngleInput.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
    if (!clean) return;
    if (!selectedAngles.includes(clean)) {
      setSelectedAngles([...selectedAngles, clean]);
    }
    setCustomAngleInput("");
  };

  const generatedPrompt = useMemo(() => {
    const cleanTopic = topic.trim() || "[TULIS TOPIK / PRODUK / NICHE ANDA DI SINI]";
    const angleList = selectedAngles.length > 0 ? selectedAngles : ["relatable_story"];
    
    const exampleJsonObj = {};
    angleList.forEach(a => {
      exampleJsonObj[a] = Array.from({ length: Number(versionsCount) || 2 }, (_, i) => `[Teks caption variasi ${i + 1} dengan sudut pandang ${a}...]`);
    });
    const exampleJsonStr = JSON.stringify(exampleJsonObj, null, 2);

    return `Anda adalah seorang Social Media Copywriter organik profesional untuk Facebook Group dan Fanpage Indonesia.
Tugas Anda adalah menulis caption bertema empati, edukatif, atau cerita nyata (Zero-Selling Organic FB) yang mengundang interaksi, like, share, dan komentar tanpa terkesan jualan sama sekali (tidak ada harga, tidak ada link, tidak ada CTA hard-selling).

TOPIK / NICHE:
"${cleanTopic}"

SUDUT PANDANG (ANGLES) YANG DIBUTUHKAN:
${angleList.map(a => `- ${a}`).join("\n")}

JUMLAH VARIASI PER ANGLE:
${versionsCount} variasi teks caption untuk masing-masing sudut pandang di atas.

ATURAN WAJIB:
1. Gaya bahasa santai, manusiawi, hangat, dan sangat relatable bagi audiens Facebook Indonesia.
2. Gunakan line break yang nyaman dibaca di layar HP, emoji secukupnya (tidak berlebihan).
3. HINDARI SEMUA BENTUK HARD SELLING: Jangan sebut harga, jangan gunakan kata promo, diskon, stok terbatas, atau "order sekarang".
${extraRules.trim() ? `4. ATURAN TAMBAHAN DARI PENGGUNA:\n${extraRules.trim()}\n` : ""}
FORMAT OUTPUT (WAJIB JSON MURNI TANPA TEKS LAIN ATAU BACKTICK KODE):
Kirimkan jawaban Anda HANYA dalam format JSON valid dengan key berupa slug angle persis seperti struktur berikut:
${exampleJsonStr}`;
  }, [topic, selectedAngles, versionsCount, extraRules]);

  const handleCopyPrompt = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(generatedPrompt);
      } else {
        const ta = document.createElement("textarea");
        ta.value = generatedPrompt;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch (_) {
      alert("Gagal menyalin otomatis, silakan salin teks prompt secara manual dari kotak preview.");
    }
  };

  const handleSaveJson = async () => {
    setParseError("");
    setSaveResult(null);
    const raw = jsonInput.trim();
    if (!raw) {
      setParseError("Silakan paste JSON hasil dari AI terlebih dahulu.");
      return;
    }

    let parsed = null;
    try {
      let clean = raw;
      if (clean.startsWith("```")) {
        clean = clean.replace(/^```[a-zA-Z]*\n?/, "").replace(/\n?```$/, "").trim();
      }
      parsed = JSON.parse(clean);
    } catch (e) {
      setParseError("Format JSON tidak valid: " + e.message);
      return;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      setParseError('JSON harus berupa objek dengan key per angle, contoh: {"relatable_story": ["..."]}');
      return;
    }

    let totalItems = 0;
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) {
        totalItems += v.length;
      }
    }
    if (totalItems === 0) {
      setParseError("JSON tidak memiliki daftar caption yang valid di dalamnya.");
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch("/api/captions/non-extract-text", {
        method: "POST",
        body: JSON.stringify({
          topic: topic.trim() || "Konten Non-Extract",
          angles_map: parsed,
          instructions: extraRules.trim()
        })
      });

      setSaveResult(res);
      setJsonInput("");
      if (onRefreshStats) onRefreshStats();
    } catch (err) {
      setParseError("Gagal menyimpan ke database: " + (err.message || String(err)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="tab-content" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Header Info */}
      <div className="card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 700, margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
            <span>📝</span> Non Extract (Text)
          </h2>
          <p className="muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
            Buat prompt empati zero-selling untuk AI luar (ChatGPT/Gemini/Claude), lalu simpan hasil JSON langsung ke database.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn btn-sm" onClick={() => onOpenCaptions && onOpenCaptions()}>
            📚 Buka Tab Captions
          </button>
        </div>
      </div>

      {/* 2-Column Split Workspace */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))", gap: 16, alignItems: "start" }}>
        {/* Kolom 1: Konfigurasi & Prompt Generator */}
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontWeight: 600, fontSize: 13, color: "var(--text-bright)" }}>
              1. Konfigurasi Parameter Prompt
            </span>
            <span className="muted" style={{ fontSize: 11 }}>
              {selectedAngles.length} Angle Terpilih
            </span>
          </div>

          <div>
            <label className="field-label">Topik / Niche Konten</label>
            <input
              type="text"
              className="field-input"
              placeholder="misal: Wajan Anti Lengket & Tips Merawat Dapur Rumah Tangga"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
            />
          </div>

          <div>
            <label className="field-label">Pilih Sudut Pandang (Angles)</label>
            <div className="angle-chip-list" style={{ marginBottom: 8 }}>
              {allAvailableAngles.map((item) => {
                const active = selectedAngles.includes(item.slug);
                return (
                  <button
                    key={item.slug}
                    type="button"
                    className={`angle-chip ${active ? "active" : ""}`}
                    onClick={() => toggleAngle(item.slug)}
                    title={`Klik untuk ${active ? "menonaktifkan" : "mengaktifkan"} sudut pandang ini`}
                  >
                    {active ? "✓ " : "+ "}{item.label}
                  </button>
                );
              })}
            </div>

            <form onSubmit={handleAddCustomAngle} style={{ display: "flex", gap: 6 }}>
              <input
                type="text"
                className="field-input"
                style={{ fontSize: 11, padding: "4px 8px" }}
                placeholder="Tambah custom angle (misal: lifehack_dapur)..."
                value={customAngleInput}
                onChange={(e) => setCustomAngleInput(e.target.value)}
              />
              <button type="submit" className="btn btn-sm" style={{ whiteSpace: "nowrap" }}>
                + Tambah
              </button>
            </form>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div>
              <label className="field-label">Jumlah Variasi / Angle</label>
              <select
                className="field-input"
                value={versionsCount}
                onChange={(e) => setVersionsCount(Number(e.target.value))}
              >
                <option value={1}>1 Versi</option>
                <option value={2}>2 Versi</option>
                <option value={3}>3 Versi</option>
                <option value={4}>4 Versi</option>
                <option value={5}>5 Versi</option>
              </select>
            </div>
            <div>
              <label className="field-label">Format Output</label>
              <input
                type="text"
                className="field-input"
                disabled
                value="JSON (Key per Angle)"
                style={{ opacity: 0.8 }}
              />
            </div>
          </div>

          <div>
            <label className="field-label">Aturan Tambahan (Opsional)</label>
            <textarea
              className="field-input"
              rows={2}
              style={{ resize: "vertical", fontSize: 11 }}
              placeholder="misal: Hindari kata 'wajib dicoba', gunakan sapaan 'Bund', gaya santai ala ibu rumah tangga..."
              value={extraRules}
              onChange={(e) => setExtraRules(e.target.value)}
            />
          </div>

          {/* Prompt Preview & Copy Button */}
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <label className="field-label" style={{ margin: 0 }}>Template Prompt Siap Pakai</label>
              <button
                type="button"
                className={`btn btn-sm ${copied ? "btn-success" : "btn-primary"}`}
                onClick={handleCopyPrompt}
                style={{ padding: "4px 10px", fontSize: 11 }}
              >
                {copied ? "✓ Tersalin ke Clipboard!" : "📋 Salin Prompt"}
              </button>
            </div>
            <pre className="prompt-preview-box">{generatedPrompt}</pre>
          </div>
        </div>

        {/* Kolom 2: Input JSON & Save to DB */}
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontWeight: 600, fontSize: 13, color: "var(--text-bright)" }}>
              2. Paste & Simpan Hasil JSON AI
            </span>
            <span className="muted" style={{ fontSize: 11 }}>
              Format: {`{ "angle_slug": ["caption 1", ...] }`}
            </span>
          </div>

          <div>
            <label className="field-label">Paste JSON dari AI (ChatGPT / Claude / Gemini)</label>
            <textarea
              className="field-input"
              rows={14}
              style={{
                fontFamily: '"JetBrains Mono", monospace',
                fontSize: 11,
                lineHeight: 1.5,
                whiteSpace: "pre",
                resize: "vertical"
              }}
              placeholder={`Contoh format yang diharapkan:\n{\n  "relatable_story": [\n    "Pagi-pagi udah dibikin galau sama wajan gosong...",\n    "Pernah gak sih Bun lagi buru-buru masak tapi malah lengket..."\n  ],\n  "tips_edukatif": [\n    "3 Cara merawat wajan anti lengket biar tahan bertahun-tahun..."\n  ]\n}`}
              value={jsonInput}
              onChange={(e) => {
                setJsonInput(e.target.value);
                setParseError("");
              }}
            />
          </div>

          {parseError && (
            <div className="alert alert-danger" style={{ fontSize: 11.5, margin: 0 }}>
              ⚠️ {parseError}
            </div>
          )}

          <button
            type="button"
            className="btn btn-primary"
            onClick={handleSaveJson}
            disabled={saving || !jsonInput.trim()}
            style={{ width: "100%", justifyContent: "center" }}
          >
            {saving ? "Menyimpan ke Database..." : "💾 Simpan ke Database Caption"}
          </button>

          {/* Save Result Feedback Card */}
          {saveResult && (
            <div
              style={{
                border: "1px solid var(--border-success, #059669)",
                background: "rgba(16, 185, 129, 0.08)",
                borderRadius: "var(--radius-sm)",
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 8
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ color: "#10b981", fontWeight: 600, fontSize: 12 }}>
                  ✓ Berhasil menyimpan {saveResult.saved_count} caption ke database!
                </span>
                <span className="muted" style={{ fontSize: 11 }}>
                  Produk ID: #{saveResult.product_id}
                </span>
              </div>

              {saveResult.items && saveResult.items.length > 0 && (
                <div style={{ maxHeight: 220, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
                  {saveResult.items.map((it, idx) => (
                    <div
                      key={it.id || idx}
                      style={{
                        background: "var(--surface)",
                        border: "1px solid var(--border)",
                        borderRadius: "var(--radius-sm)",
                        padding: 8,
                        fontSize: 11
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                        <span className="badge" style={{ fontSize: 9.5 }}>{it.angle_slug}</span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ padding: "1px 6px", fontSize: 10 }}
                          onClick={() => onScheduleCaption && onScheduleCaption(it.caption_text)}
                        >
                          📅 Jadwalkan
                        </button>
                      </div>
                      <div style={{ color: "var(--text)", whiteSpace: "pre-wrap", lineHeight: 1.4 }}>
                        {it.caption_text}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onOpenCaptions && onOpenCaptions()}
                  style={{ flex: 1, justifyContent: "center" }}
                >
                  Lihat di Tab Captions
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * TAB: NON EXTRACT (IMAGES) - Task 10
 * ==========================================================================*/
function NonExtractImagesTab({ onRefreshStats, onOpenDbImages, onScheduleImage }) {
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({ current: 0, total: 0 });
  const [uploadResults, setUploadResults] = useState([]);
  const [dragActive, setDragActive] = useState(false);
  const [copiedId, setCopiedId] = useState(null);
  const fileInputRef = useRef(null);

  const handleFiles = (fileList) => {
    const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) {
      alert("Harap pilih file gambar (JPG, PNG, WebP, dll).");
      return;
    }
    const newItems = files.map((file) => ({
      file,
      previewUrl: URL.createObjectURL(file),
      name: file.name,
      size: file.size,
    }));
    setSelectedFiles((prev) => [...prev, ...newItems]);
  };

  const removeSelected = (idx) => {
    setSelectedFiles((prev) => {
      const copy = [...prev];
      const item = copy.splice(idx, 1)[0];
      if (item && item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      return copy;
    });
  };

  const clearSelected = () => {
    selectedFiles.forEach((f) => f.previewUrl && URL.revokeObjectURL(f.previewUrl));
    setSelectedFiles([]);
  };

  const handleUploadAll = async () => {
    if (selectedFiles.length === 0) return;
    setUploading(true);
    setUploadProgress({ current: 0, total: selectedFiles.length });
    const successfulSaves = [];

    const batchSize = 5;
    for (let i = 0; i < selectedFiles.length; i += batchSize) {
      const slice = selectedFiles.slice(i, i + batchSize);

      const payloadImages = await Promise.all(
        slice.map((item) => {
          return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve({ name: item.name, data: reader.result });
            reader.onerror = reject;
            reader.readAsDataURL(item.file);
          });
        })
      );

      try {
        const res = await apiFetch("/api/images/upload-non-extract", {
          method: "POST",
          body: JSON.stringify({ images: payloadImages }),
        });
        if (res.saved && Array.isArray(res.saved)) {
          successfulSaves.push(...res.saved);
        }
      } catch (err) {
        console.error("Upload batch error:", err);
      }

      setUploadProgress({ current: Math.min(i + batchSize, selectedFiles.length), total: selectedFiles.length });
    }

    clearSelected();
    setUploading(false);
    setUploadResults((prev) => [...successfulSaves, ...prev]);
    if (onRefreshStats) onRefreshStats();
  };

  const copyFileName = async (fileName, id) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(fileName);
      } else {
        const ta = document.createElement("textarea");
        ta.value = fileName;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch (_) {}
  };

  return (
    <div className="tab-content" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Header Info */}
      <div className="card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 700, margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
            <span>🖼️</span> Non Extract (Images)
          </h2>
          <p className="muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
            Upload foto manual (single / bulk). Foto otomatis dikonversi ke format <b>.webp</b>, dikompresi <b>&lt; 200 KB</b>, dan diberi nama <b>8-Karakter NanoID</b> (Galeri Umum).
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn btn-sm" onClick={() => onOpenDbImages && onOpenDbImages()}>
            🖼️ Buka DB Images
          </button>
        </div>
      </div>

      {/* Upload Zone Card */}
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <input
          type="file"
          multiple
          accept="image/*"
          ref={fileInputRef}
          style={{ display: "none" }}
          onChange={(e) => {
            if (e.target.files) handleFiles(e.target.files);
            e.target.value = "";
          }}
        />

        <div
          className={`upload-drop-zone ${dragActive ? "active" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            if (e.dataTransfer.files) handleFiles(e.dataTransfer.files);
          }}
          onClick={() => fileInputRef.current && fileInputRef.current.click()}
        >
          <div style={{ fontSize: 32 }}>☁️</div>
          <div style={{ fontWeight: 600, fontSize: 13, color: "var(--text-bright)" }}>
            Tarik & Lepas Foto di Sini, atau Klik untuk Memilih
          </div>
          <div className="muted" style={{ fontSize: 11 }}>
            Mendukung JPG, PNG, WEBP, GIF (Single atau Bulk Multi-Select)
          </div>
        </div>

        {/* Selected Files Queue */}
        {selectedFiles.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <span style={{ fontWeight: 600, fontSize: 12 }}>
                Antrean Siap Upload ({selectedFiles.length} foto)
              </span>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={clearSelected}
                  disabled={uploading}
                >
                  Hapus Semua
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleUploadAll}
                  disabled={uploading}
                >
                  {uploading
                    ? `Mengunggah & Mengonversi (${uploadProgress.current}/${uploadProgress.total})...`
                    : "🚀 Upload & Konversi Sekarang"}
                </button>
              </div>
            </div>

            <div className="upload-preview-grid">
              {selectedFiles.map((item, idx) => (
                <div key={idx} className="upload-preview-card">
                  <img src={item.previewUrl} alt={item.name} />
                  <button
                    type="button"
                    className="upload-preview-remove"
                    title="Hapus dari antrean"
                    onClick={() => removeSelected(idx)}
                    disabled={uploading}
                  >
                    ✕
                  </button>
                  <div className="upload-preview-info">
                    <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 }}>
                      {item.name}
                    </div>
                    <div className="muted" style={{ fontSize: 10 }}>
                      {(item.size / 1024).toFixed(1)} KB
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Upload Results Gallery */}
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <span style={{ fontWeight: 600, fontSize: 13, color: "var(--text-bright)" }}>
              Foto Hasil Upload & Konversi (Sesi Ini)
            </span>
            <span className="muted" style={{ fontSize: 11, marginLeft: 8 }}>
              Tersimpan di data/images sebagai .webp &lt; 200 KB
            </span>
          </div>
          <span className="badge">{uploadResults.length} Foto</span>
        </div>

        {uploadResults.length === 0 ? (
          <div className="muted" style={{ textAlign: "center", padding: "28px 16px", fontSize: 12 }}>
            Belum ada foto yang diupload pada sesi ini. Pilih atau tarik foto di atas untuk mulai memproses.
          </div>
        ) : (
          <div className="upload-preview-grid">
            {uploadResults.map((im) => {
              const kbSize = im.file_size ? (im.file_size / 1024).toFixed(1) : "-";
              const isCopied = copiedId === im.id;
              const imgUrl = `/api/image?id=${im.id}`;
              return (
                <div key={im.id} className="upload-preview-card">
                  <img src={imgUrl} alt={im.file_name} loading="lazy" />
                  <div className="upload-preview-info" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600, color: "var(--text-bright)" }}>
                      {im.file_name}
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 10 }}>
                      <span className="badge" style={{ fontSize: 9 }}>WEBP</span>
                      <span className="muted">{kbSize} KB</span>
                    </div>
                    <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ flex: 1, padding: "2px 4px", fontSize: 9.5, justifyContent: "center" }}
                        onClick={() => copyFileName(im.file_name, im.id)}
                        title="Salin nama file NanoID"
                      >
                        {isCopied ? "✓ Tersalin" : "📋 Salin"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ flex: 1, padding: "2px 4px", fontSize: 9.5, justifyContent: "center" }}
                        onClick={() => onScheduleImage && onScheduleImage(imgUrl)}
                        title="Jadwalkan posting dengan foto ini"
                      >
                        📅 Jadwal
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
 * TAB: MANAJEMEN AKUN (Task 9)
 * ==========================================================================*/
function AccountsTab({ onOpenSchedule, onRefreshStats }) {
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState(null);
  const [formData, setFormData] = useState({
    name: "",
    niche: "",
    account_type: "Personal",
    status: "active",
    notes: "",
  });
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    try {
      const qs = statusFilter ? `?status=${statusFilter}` : "";
      const res = await apiFetch(`/api/accounts${qs}`);
      setAccounts(res.accounts || []);
    } catch (e) {
      console.error("Gagal memuat akun:", e);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    loadAccounts();
  }, [loadAccounts]);

  const handleOpenAdd = () => {
    setEditingAccount(null);
    setFormData({
      name: "",
      niche: "",
      account_type: "Personal",
      status: "active",
      notes: "",
    });
    setErrorMsg("");
    setShowModal(true);
  };

  const handleOpenEdit = (acc) => {
    setEditingAccount(acc);
    setFormData({
      name: acc.name,
      niche: acc.niche || "",
      account_type: acc.account_type || "Personal",
      status: acc.status || "active",
      notes: acc.notes || "",
    });
    setErrorMsg("");
    setShowModal(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!formData.name.trim()) {
      setErrorMsg("Nama akun wajib diisi.");
      return;
    }
    setSaving(true);
    setErrorMsg("");
    try {
      if (editingAccount) {
        await apiFetch(`/api/accounts/${editingAccount.id}`, {
          method: "PATCH",
          body: JSON.stringify(formData),
        });
      } else {
        await apiFetch("/api/accounts", {
          method: "POST",
          body: JSON.stringify(formData),
        });
      }
      setShowModal(false);
      loadAccounts();
      if (onRefreshStats) onRefreshStats();
    } catch (err) {
      setErrorMsg("Gagal menyimpan akun: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (acc) => {
    if (!window.confirm(`Hapus akun "${acc.name}"? Postingan terjadwal akun ini juga akan terhapus.`)) return;
    try {
      await apiFetch(`/api/accounts/${acc.id}`, { method: "DELETE" });
      loadAccounts();
      if (onRefreshStats) onRefreshStats();
    } catch (err) {
      alert("Gagal menghapus akun: " + err.message);
    }
  };

  const filtered = accounts.filter((a) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      a.name.toLowerCase().includes(q) ||
      (a.niche || "").toLowerCase().includes(q) ||
      (a.notes || "").toLowerCase().includes(q)
    );
  });

  return (
    <div className="card">
      <div className="card-title">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span>Manajemen Akun ({accounts.length})</span>
        </div>
        <button className="btn primary sm" onClick={handleOpenAdd}>
          + Tambah Akun
        </button>
      </div>

      <div className="row" style={{ gap: 8 }}>
        <div style={{ flex: "2 1 220px" }}>
          <input
            placeholder="Cari nama akun, niche, atau catatan..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div style={{ flex: "1 1 150px" }}>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">Semua Status</option>
            <option value="active">Aktif</option>
            <option value="inactive">Non-aktif</option>
          </select>
        </div>
      </div>

      {loading ? (
        <div className="muted" style={{ padding: 28, textAlign: "center" }}>Memuat daftar akun...</div>
      ) : filtered.length === 0 ? (
        <div className="muted" style={{ padding: 28, textAlign: "center" }}>
          {accounts.length === 0 ? "Belum ada akun. Klik '+ Tambah Akun' untuk memulai." : "Tidak ada akun yang cocok dengan pencarian."}
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Nama Akun & Niche</th>
                <th style={{ width: 120 }}>Jenis Akun</th>
                <th style={{ width: 100 }}>Status</th>
                <th>Catatan</th>
                <th style={{ width: 120, textAlign: "center" }}>Jadwal</th>
                <th style={{ width: 180, textAlign: "right" }}>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((acc) => {
                const typeClass =
                  acc.account_type === "Fanspage"
                    ? "badge-type-fanspage"
                    : acc.account_type === "Grup"
                    ? "badge-type-grup"
                    : "badge-type-personal";

                return (
                  <tr key={acc.id}>
                    <td>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>{acc.name}</div>
                      {acc.niche ? (
                        <div className="muted" style={{ fontSize: 11.5 }}>Topik: {acc.niche}</div>
                      ) : (
                        <div className="muted" style={{ fontSize: 11, fontStyle: "italic" }}>Tanpa topik spesifik</div>
                      )}
                    </td>
                    <td>
                      <span className={`badge ${typeClass}`}>{acc.account_type}</span>
                    </td>
                    <td>
                      <span className={`badge ${acc.status === "active" ? "badge-status-active" : "badge-status-inactive"}`}>
                        {acc.status === "active" ? "Aktif" : "Non-aktif"}
                      </span>
                    </td>
                    <td>
                      <div style={{ maxWidth: 300, fontSize: 12, color: acc.notes ? "var(--text)" : "var(--text-dim)" }}>
                        {acc.notes || "-"}
                      </div>
                    </td>
                    <td style={{ textAlign: "center" }}>
                      <span className="badge" style={{ fontSize: 11 }}>
                        {acc.schedule_count || 0} konten
                      </span>
                    </td>
                    <td style={{ textAlign: "right" }}>
                      <div className="row" style={{ justifyContent: "flex-end", gap: 4 }}>
                        <button
                          className="btn primary sm"
                          style={{ fontSize: 11, padding: "3px 8px" }}
                          onClick={() => onOpenSchedule(acc.id)}
                          title="Buka / buat jadwal untuk akun ini"
                        >
                          Jadwalkan
                        </button>
                        <button
                          className="btn ghost sm"
                          style={{ fontSize: 11, padding: "3px 8px" }}
                          onClick={() => handleOpenEdit(acc)}
                        >
                          Edit
                        </button>
                        <button
                          className="btn ghost sm"
                          style={{ fontSize: 11, padding: "3px 8px", color: "var(--danger)" }}
                          onClick={() => handleDelete(acc)}
                        >
                          Hapus
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Modal Add / Edit Account */}
      {showModal && (
        <div className="modal-backdrop" onClick={() => setShowModal(false)}>
          <div className="modal-content" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-title">
              <span>{editingAccount ? "Edit Akun" : "Tambah Akun Baru"}</span>
              <button className="btn ghost sm" onClick={() => setShowModal(false)}>✕</button>
            </div>

            {errorMsg && <div className="alert err">{errorMsg}</div>}

            <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}>
                  Nama Akun *
                </label>
                <input
                  type="text"
                  placeholder="Misal: Dapur Mama Idaman, Budi Santoso"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  autoFocus
                />
              </div>

              <div className="grid-2">
                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}>
                    Niche / Topik
                  </label>
                  <input
                    type="text"
                    placeholder="Misal: Alat Masak, Rumah Tangga"
                    value={formData.niche}
                    onChange={(e) => setFormData({ ...formData, niche: e.target.value })}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}>
                    Jenis Akun
                  </label>
                  <select
                    value={formData.account_type}
                    onChange={(e) => setFormData({ ...formData, account_type: e.target.value })}
                  >
                    <option value="Personal">Personal</option>
                    <option value="Fanspage">Fanspage</option>
                    <option value="Grup">Grup</option>
                  </select>
                </div>
              </div>

              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}>
                  Status Akun
                </label>
                <select
                  value={formData.status}
                  onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                >
                  <option value="active">Aktif (Digunakan)</option>
                  <option value="inactive">Non-aktif (Istirahat / Cadangan)</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}>
                  Catatan Akun
                </label>
                <textarea
                  rows="3"
                  placeholder="Catatan strategi, target grup, jadwal posting harian, dll."
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                />
              </div>

              <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
                <button type="button" className="btn ghost sm" onClick={() => setShowModal(false)}>
                  Batal
                </button>
                <button type="submit" className="btn primary sm" disabled={saving}>
                  {saving ? "Menyimpan..." : "Simpan Akun"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * TAB: PENJADWALAN KONTEN (Task 9 - Tree Structure Opsi A)
 * ==========================================================================*/
function SchedulesTab({ preset, onClearPreset, onPreviewImage, onRefreshStats }) {
  const [schedules, setSchedules] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(false);
  const [accountFilter, setAccountFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [collapsedDates, setCollapsedDates] = useState({});
  const [copiedId, setCopiedId] = useState(null);

  // Add / Edit Modal state
  const [showModal, setShowModal] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState(null);
  const [formData, setFormData] = useState({
    account_id: "",
    schedule_date: new Date().toISOString().slice(0, 10),
    schedule_time: "09:00",
    caption_text: "",
    image_url: "",
    status: "draft",
    notes: "",
  });
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  // Helper pickers
  const [showCaptionPicker, setShowCaptionPicker] = useState(false);
  const [showImagePicker, setShowImagePicker] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (accountFilter) qs.set("account_id", accountFilter);
      if (statusFilter) qs.set("status", statusFilter);

      const [resSch, resAcc] = await Promise.all([
        apiFetch(`/api/schedules?${qs.toString()}`),
        apiFetch("/api/accounts"),
      ]);
      setSchedules(Array.isArray(resSch.schedules) ? resSch.schedules : []);
      setAccounts(Array.isArray(resAcc.accounts) ? resAcc.accounts : []);
    } catch (e) {
      console.error("Gagal memuat jadwal:", e);
      setSchedules([]);
      setAccounts([]);
    } finally {
      setLoading(false);
    }
  }, [accountFilter, statusFilter]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Handle incoming preset (e.g. from Akun "Jadwalkan" or DB Captions "Jadwalkan")
  useEffect(() => {
    if (!preset) return;
    if (preset.accountId) {
      setAccountFilter(String(preset.accountId));
    }
    if (preset.openModal) {
      setEditingSchedule(null);
      setFormData({
        account_id: String(preset.accountId),
        schedule_date: new Date().toISOString().slice(0, 10),
        schedule_time: "09:00",
        caption_text: "",
        image_url: "",
        status: "draft",
        notes: "",
      });
      setShowModal(true);
    } else if (preset.captionText !== undefined) {
      setEditingSchedule(null);
      setFormData({
        account_id: preset.accountId ? String(preset.accountId) : "",
        schedule_date: new Date().toISOString().slice(0, 10),
        schedule_time: "09:00",
        caption_text: preset.captionText || "",
        image_url: preset.imageUrl || "",
        status: "draft",
        notes: "",
      });
      setShowModal(true);
    }
    if (onClearPreset) onClearPreset();
  }, [preset]);

  const toggleDate = (date) => {
    setCollapsedDates((prev) => ({ ...prev, [date]: !prev[date] }));
  };

  const handleOpenAdd = (targetDate = "") => {
    setEditingSchedule(null);
    setFormData({
      account_id: accountFilter || (accounts.length > 0 ? String(accounts[0].id) : ""),
      schedule_date: targetDate || new Date().toISOString().slice(0, 10),
      schedule_time: "09:00",
      caption_text: "",
      image_url: "",
      status: "draft",
      notes: "",
    });
    setErrorMsg("");
    setShowModal(true);
  };

  const handleOpenEdit = (s) => {
    setEditingSchedule(s);
    setFormData({
      account_id: s.account_id ? String(s.account_id) : "",
      schedule_date: s.schedule_date || new Date().toISOString().slice(0, 10),
      schedule_time: s.schedule_time || "09:00",
      caption_text: s.caption_text || "",
      image_url: s.image_url || "",
      status: s.status || "draft",
      notes: s.notes || "",
    });
    setErrorMsg("");
    setShowModal(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!formData.schedule_date) {
      setErrorMsg("Tanggal jadwal wajib diisi.");
      return;
    }
    setSaving(true);
    setErrorMsg("");
    try {
      const payload = {
        ...formData,
        account_id: formData.account_id ? Number(formData.account_id) : null,
      };
      if (editingSchedule) {
        await apiFetch(`/api/schedules/${editingSchedule.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch("/api/schedules", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      setShowModal(false);
      loadData();
      if (onRefreshStats) onRefreshStats();
    } catch (err) {
      setErrorMsg("Gagal menyimpan jadwal: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (s) => {
    if (!window.confirm("Hapus postingan terjadwal ini?")) return;
    try {
      await apiFetch(`/api/schedules/${s.id}`, { method: "DELETE" });
      loadData();
      if (onRefreshStats) onRefreshStats();
    } catch (err) {
      alert("Gagal menghapus jadwal: " + err.message);
    }
  };

  const handleQuickStatus = async (scheduleId, newStatus) => {
    try {
      await apiFetch(`/api/schedules/${scheduleId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: newStatus }),
      });
      loadData();
      if (onRefreshStats) onRefreshStats();
    } catch (err) {
      alert("Gagal mengubah status: " + err.message);
    }
  };

  const handleCopyCaption = async (s) => {
    if (!s.caption_text) return;
    try {
      await navigator.clipboard.writeText(s.caption_text);
      setCopiedId(s.id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch (_) {
      alert("Gagal menyalin caption.");
    }
  };

  const safeSchedules = Array.isArray(schedules) ? schedules : [];
  const safeAccounts = Array.isArray(accounts) ? accounts : [];

  // Filter schedules locally by search
  const filteredSchedules = useMemo(() => {
    return safeSchedules.filter((s) => {
      if (!s) return false;
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (
        (s.caption_text || "").toLowerCase().includes(q) ||
        (s.account_name || "").toLowerCase().includes(q) ||
        (s.notes || "").toLowerCase().includes(q) ||
        (s.schedule_date || "").includes(q)
      );
    });
  }, [safeSchedules, search]);

  // Group schedules by schedule_date (Tree Root: Date, Tree Branches: Schedules)
  const groupedByDate = useMemo(() => {
    const map = {};
    for (const s of filteredSchedules) {
      if (!s) continue;
      const d = s.schedule_date || "Tanpa Tanggal";
      if (!map[d]) map[d] = [];
      map[d].push(s);
    }
    return map;
  }, [filteredSchedules]);

  const sortedDates = useMemo(() => {
    return Object.keys(groupedByDate).sort();
  }, [groupedByDate]);

  return (
    <div className="card">
      <div className="card-title">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span>Penjadwalan Konten ({filteredSchedules.length} postingan)</span>
        </div>
        <button className="btn primary sm" onClick={() => handleOpenAdd()}>
          + Buat Jadwal Baru
        </button>
      </div>

      {/* Filter Bar */}
      <div className="row" style={{ gap: 8 }}>
        <div style={{ flex: "2 1 200px" }}>
          <input
            placeholder="Cari teks caption, akun, atau tanggal (YYYY-MM-DD)..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div style={{ flex: "1 1 160px" }}>
          <select value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)}>
            <option value="">Semua Akun</option>
            {safeAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.account_type})
              </option>
            ))}
          </select>
        </div>
        <div style={{ flex: "1 1 130px" }}>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">Semua Status</option>
            <option value="draft">Draft</option>
            <option value="ready">Siap Posting</option>
            <option value="posted">Terposting</option>
          </select>
        </div>
      </div>

      {loading ? (
        <div className="muted" style={{ padding: 28, textAlign: "center" }}>Memuat jadwal...</div>
      ) : sortedDates.length === 0 ? (
        <div className="card" style={{ padding: 36, textAlign: "center", border: "1px dashed var(--border)", margin: "14px 0" }}>
          <div style={{ fontSize: 36, marginBottom: 10 }}>📅</div>
          <h3 style={{ fontSize: 15, marginBottom: 8 }}>Belum Ada Postingan Terjadwal</h3>
          <p className="muted" style={{ maxWidth: 460, margin: "0 auto 16px", fontSize: 12 }}>
            {accountFilter
              ? "Akun terpilih belum memiliki postingan terjadwal. Klik tombol di bawah untuk membuat jadwal postingan pertama untuk akun ini."
              : "Akun Anda sudah terdaftar. Jadwalkan postingan caption dan foto Anda agar teratur dipublikasikan ke Facebook."}
          </p>
          <div className="row" style={{ justifyContent: "center", gap: 8 }}>
            <button className="btn primary" onClick={() => handleOpenAdd()}>
              + Buat Jadwal Baru Sekarang
            </button>
            {accountFilter && (
              <button className="btn secondary" onClick={() => setAccountFilter("")}>
                Tampilkan Semua Akun
              </button>
            )}
          </div>
        </div>
      ) : (
        /* YouTube Comment-Style Tree Structure (Option A) */
        <div className="schedule-tree">
          {sortedDates.map((dateStr) => {
            const items = groupedByDate[dateStr] || [];
            const isCollapsed = !!collapsedDates[dateStr];

            return (
              <div key={dateStr} className="tree-root-card">
                {/* Root Node: Date Header */}
                <div className="tree-root-header" onClick={() => toggleDate(dateStr)}>
                  <div className="tree-root-title">
                    <span style={{ fontSize: 16 }}>📅</span>
                    <span>{formatDateIndo(dateStr)}</span>
                    <span className="muted" style={{ fontSize: 11.5, fontWeight: 400 }}>({dateStr})</span>
                    <span className="badge" style={{ marginLeft: 6 }}>
                      {items.length} postingan
                    </span>
                  </div>

                  <div className="row" style={{ gap: 8 }}>
                    <button
                      className="btn primary sm"
                      style={{ fontSize: 11, padding: "3px 8px" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenAdd(dateStr);
                      }}
                      title="Tambah postingan di tanggal ini"
                    >
                      + Tambah di Tanggal Ini
                    </button>
                    <span className="tree-toggle-btn">
                      {isCollapsed ? `Lihat ${items.length} postingan ▼` : "Sembunyikan ▲"}
                    </span>
                  </div>
                </div>

                {/* Branches / Replies: Scheduled Post Items */}
                {!isCollapsed && (
                  <div className="tree-branches-wrap">
                    <div className="tree-vertical-line" />
                    {items.map((s) => {
                      const isCopied = copiedId === s.id;
                      return (
                        <div key={s.id} className="tree-item">
                          {s.image_url ? (
                            <img
                              className="tree-thumb"
                              src={s.image_url}
                              alt="Foto postingan"
                              loading="lazy"
                              onClick={() => onPreviewImage({ file_name: "Foto Jadwal #" + s.id, url: s.image_url })}
                              onError={(e) => { e.target.style.display = "none"; }}
                            />
                          ) : (
                            <div
                              className="tree-thumb"
                              style={{ display: "grid", placeItems: "center", color: "var(--text-dim)", fontSize: 11 }}
                            >
                              Tanpa Foto
                            </div>
                          )}

                          <div className="tree-content">
                            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                              <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                                <span className="time-badge">⏰ {s.schedule_time || "09:00"} WIB</span>
                                <span className={`badge ${s.status === "posted" ? "status-posted" : s.status === "ready" ? "status-ready" : "status-draft"}`}>
                                  {s.status === "posted" ? "✓ Terposting" : s.status === "ready" ? "Siap Posting" : "Draft"}
                                </span>
                                {s.account_name ? (
                                  <span className="badge" style={{ fontWeight: 500 }}>
                                    👤 {s.account_name} ({s.account_type || "Personal"})
                                  </span>
                                ) : (
                                  <span className="muted" style={{ fontSize: 11 }}>Tanpa Akun</span>
                                )}
                              </div>

                              <div className="row" style={{ gap: 4 }}>
                                <select
                                  style={{ padding: "2px 6px", fontSize: 11, height: 24, width: "auto" }}
                                  value={s.status}
                                  onChange={(e) => handleQuickStatus(s.id, e.target.value)}
                                  title="Ubah status cepat"
                                >
                                  <option value="draft">Draft</option>
                                  <option value="ready">Siap</option>
                                  <option value="posted">Terposting</option>
                                </select>
                                <button
                                  className="btn ghost sm"
                                  style={{ fontSize: 11, padding: "2px 6px" }}
                                  onClick={() => handleOpenEdit(s)}
                                >
                                  Edit
                                </button>
                                <button
                                  className="btn ghost sm"
                                  style={{ fontSize: 11, padding: "2px 6px", color: "var(--danger)" }}
                                  onClick={() => handleDelete(s)}
                                >
                                  Hapus
                                </button>
                              </div>
                            </div>

                            {s.caption_text ? (
                              <div className="tree-caption-text">{s.caption_text}</div>
                            ) : (
                              <div className="muted" style={{ fontStyle: "italic", fontSize: 11 }}>(Caption masih kosong)</div>
                            )}

                            {s.notes && (
                              <div style={{ fontSize: 11, color: "var(--text-muted)", display: "flex", alignItems: "center", gap: 4 }}>
                                <span>💡</span> <span>{s.notes}</span>
                              </div>
                            )}

                            <div className="row" style={{ marginTop: 2 }}>
                              <button
                                className="btn primary sm"
                                style={{ fontSize: 11, padding: "3px 10px" }}
                                onClick={() => handleCopyCaption(s)}
                              >
                                {isCopied ? "Caption Tersalin!" : "Salin Caption"}
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Modal Add / Edit Schedule */}
      {showModal && (
        <div className="modal-backdrop" onClick={() => setShowModal(false)}>
          <div className="modal-content" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-title">
              <span>{editingSchedule ? "Edit Jadwal Postingan" : "Buat Jadwal Baru"}</span>
              <button className="btn ghost sm" onClick={() => setShowModal(false)}>✕</button>
            </div>

            {errorMsg && <div className="alert err">{errorMsg}</div>}

            <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="grid-2">
                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}>
                    Akun Facebook
                  </label>
                  <select
                    value={formData.account_id}
                    onChange={(e) => setFormData({ ...formData, account_id: e.target.value })}
                  >
                    <option value="">-- Pilih Akun (Opsional) --</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.account_type})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}>
                    Status Jadwal
                  </label>
                  <select
                    value={formData.status}
                    onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                  >
                    <option value="draft">Draft (Konsep)</option>
                    <option value="ready">Siap Posting</option>
                    <option value="posted">Sudah Terposting</option>
                  </select>
                </div>
              </div>

              <div className="grid-2">
                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}>
                    Tanggal Posting (Root) *
                  </label>
                  <input
                    type="date"
                    value={formData.schedule_date}
                    onChange={(e) => setFormData({ ...formData, schedule_date: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}>
                    Jam Posting (WIB)
                  </label>
                  <input
                    type="time"
                    value={formData.schedule_time}
                    onChange={(e) => setFormData({ ...formData, schedule_time: e.target.value })}
                  />
                </div>
              </div>

              <div>
                <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                  <label style={{ fontSize: 11.5, fontWeight: 600 }}>Teks Caption</label>
                  <button
                    type="button"
                    className="btn secondary sm"
                    style={{ fontSize: 10.5, padding: "2px 8px" }}
                    onClick={() => setShowCaptionPicker(true)}
                  >
                    📋 Pilih dari DB Caption
                  </button>
                </div>
                <textarea
                  rows="4"
                  placeholder="Tuliskan teks caption atau pilih dari database caption..."
                  value={formData.caption_text}
                  onChange={(e) => setFormData({ ...formData, caption_text: e.target.value })}
                />
              </div>

              <div>
                <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                  <label style={{ fontSize: 11.5, fontWeight: 600 }}>Lampiran Foto / URL Gambar</label>
                  <button
                    type="button"
                    className="btn secondary sm"
                    style={{ fontSize: 10.5, padding: "2px 8px" }}
                    onClick={() => setShowImagePicker(true)}
                  >
                    🖼️ Pilih dari DB Images
                  </button>
                </div>
                <input
                  type="text"
                  placeholder="Misal: /api/image?id=12 atau URL gambar langsung"
                  value={formData.image_url}
                  onChange={(e) => setFormData({ ...formData, image_url: e.target.value })}
                />
                {formData.image_url && (
                  <div style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 10 }}>
                    <img
                      src={formData.image_url}
                      alt="Preview"
                      style={{ width: 48, height: 48, objectFit: "cover", borderRadius: 4, border: "1px solid var(--border)" }}
                      onError={(e) => { e.target.style.display = "none"; }}
                    />
                    <span className="muted" style={{ fontSize: 11 }}>Preview foto lampiran terpilih</span>
                  </div>
                )}
              </div>

              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 4 }}>
                  Catatan / Instruksi
                </label>
                <input
                  type="text"
                  placeholder="Misal: Posting manual di grup memasak, tag fanspage, dsb."
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                />
              </div>

              <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
                <button type="button" className="btn ghost sm" onClick={() => setShowModal(false)}>
                  Batal
                </button>
                <button type="submit" className="btn primary sm" disabled={saving}>
                  {saving ? "Menyimpan..." : "Simpan Jadwal"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Helper Caption Picker Modal */}
      {showCaptionPicker && (
        <CaptionPickerModal
          onSelect={(captionText, imageUrl) => {
            setFormData((prev) => ({
              ...prev,
              caption_text: captionText,
              image_url: prev.image_url || imageUrl || "",
            }));
          }}
          onClose={() => setShowCaptionPicker(false)}
        />
      )}

      {/* Helper Image Picker Modal */}
      {showImagePicker && (
        <ImagePickerModal
          onSelect={(imageUrl) => {
            setFormData((prev) => ({ ...prev, image_url: imageUrl }));
          }}
          onClose={() => setShowImagePicker(false)}
        />
      )}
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
