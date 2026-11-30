(() => {
  if (window.__friendAdderLoaded) return;
  window.__friendAdderLoaded = true;

  const LABELS = ["add friend", "tambah teman", "tambahkan teman"];
  const state = {
    running: false,
    phase: "idle", // idle | running | resting | done
    sent: 0,
    startedAt: 0,
    message: "Siap.",
    nextActionAt: 0,
  };
  let config = null;
  let runId = 0;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (min, max) => min + Math.random() * (max - min);
  const today = () => new Date().toISOString().slice(0, 10);

  function publish(message) {
    if (message) state.message = message;
    try {
      chrome.runtime.sendMessage({ type: "status", state: { ...state } }, () => void chrome.runtime.lastError);
    } catch (_) {}
  }

  async function getDaily() {
    const { daily } = await chrome.storage.local.get("daily");
    return daily && daily.date === today() ? daily : { date: today(), count: 0 };
  }

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  const norm = (s) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  // Facebook ID: aria-label="Tambahkan Teman <Nama>", teks="Tambah jadi teman"
  const ADD_PREFIXES = ["tambahkan teman", "tambah jadi teman", "tambah teman", "add friend"];
  const isAdd = (t) => ADD_PREFIXES.some((p) => norm(t).startsWith(p));

  function findButtons() {
    return [...document.querySelectorAll('[role="button"], button')].filter(
      (el) =>
        !el.dataset.faDone &&
        isVisible(el) &&
        el.getAttribute("aria-disabled") !== "true" &&
        (isAdd(el.getAttribute("aria-label")) || isAdd(el.innerText || el.textContent))
    );
  }

  function realClick(el) {
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, composed: true, view: window,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    el.focus?.();
    for (const t of ["pointerover", "pointerenter", "pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      const Ctor = t.startsWith("pointer") ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Ctor(t, { ...o, pointerId: 1, pointerType: "mouse", isPrimary: true }));
    }
  }

  function looksSent(el) {
    if (!el.isConnected) return true;
    return !isAdd(el.getAttribute("aria-label")) && !isAdd(el.innerText || el.textContent);
  }

  function stop(phase, message) {
    state.running = false;
    state.phase = phase;
    publish(message);
  }

  async function interruptibleSleep(ms, id) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (id !== runId || !state.running) return false;
      await sleep(Math.min(500, end - Date.now()));
    }
    return true;
  }

  async function run(cfg) {
    config = cfg;
    const id = ++runId;
    Object.assign(state, { running: true, phase: "running", sent: 0, startedAt: Date.now() });
    publish("Memulai…");
    let sinceBreak = 0;
    let emptyScrolls = 0;

    while (state.running && id === runId) {
      const daily = await getDaily();
      if (state.sent >= config.maxRequests) return stop("done", "Selesai: target jumlah tercapai.");
      if (daily.count >= config.dailyLimit) return stop("done", "Selesai: batas harian tercapai.");
      if (config.durationMin > 0 && Date.now() - state.startedAt >= config.durationMin * 60000)
        return stop("done", "Selesai: durasi sesi habis.");

      if (config.breakEvery > 0 && sinceBreak >= config.breakEvery) {
        state.phase = "resting";
        const secs = Math.round(rand(config.breakMin, config.breakMax) * 60);
        publish(`Istirahat ${secs} detik…`);
        if (!(await interruptibleSleep(secs * 1000, id))) return;
        state.phase = "running";
        sinceBreak = 0;
      }

      const btn = findButtons()[0];
      if (!btn) {
        if (++emptyScrolls > 6) return stop("done", "Selesai: tidak ada tombol tambah teman lagi.");
        publish("Mencari lebih banyak…");
        window.scrollBy({ top: window.innerHeight * 0.8, behavior: "smooth" });
        if (!(await interruptibleSleep(2000, id))) return;
        continue;
      }
      emptyScrolls = 0;

      btn.dataset.faDone = "1";
      btn.scrollIntoView({ block: "center", behavior: "smooth" });

      const isFast = config.delayMax < 1;
      const preClickWait = isFast ? Math.max(30, config.delayMin * 300) : rand(500, 1200);
      if (!(await interruptibleSleep(preClickWait, id))) return;

      realClick(btn);

      const postClickWait = isFast ? Math.max(100, config.delayMax * 400) : 1200;
      await sleep(postClickWait);

      if (!looksSent(btn)) {
        btn.click();
        const retryWait = isFast ? Math.max(80, config.delayMax * 300) : 800;
        await sleep(retryWait);
      }

      if (!looksSent(btn)) {
        state.failed = (state.failed || 0) + 1;
        publish(`Klik tidak berefek (gagal ${state.failed}). Mencoba berikutnya…`);
        if (state.failed >= 5) return stop("done", "Berhenti: 5 klik berturut-turut tidak berefek. Selector mungkin perlu disesuaikan.");
        continue;
      }
      state.failed = 0;
      state.sent++;
      sinceBreak++;
      daily.count++;
      await chrome.storage.local.set({ daily });
      publish(`Terkirim ${state.sent}/${config.maxRequests}`);

      const wait = rand(config.delayMin, config.delayMax) * 1000;
      state.nextActionAt = Date.now() + wait;
      if (!(await interruptibleSleep(wait, id))) return;
    }
  }

  // ==========================================
  // AUTO COMMENT RUNNER
  // ==========================================
  const commentState = {
    running: false,
    phase: "idle", // idle | running | resting | done
    sent: 0,
    startedAt: 0,
    message: "Siap.",
    nextActionAt: 0,
  };
  let commentConfig = null;
  let commentRunId = 0;

  function publishComment(message) {
    if (message) commentState.message = message;
    try {
      chrome.runtime.sendMessage(
        { type: "commentStatus", state: { ...commentState } },
        () => void chrome.runtime.lastError
      );
    } catch (_) {}
  }

  async function getDailyComments() {
    const { dailyComments } = await chrome.storage.local.get("dailyComments");
    return dailyComments && dailyComments.date === today()
      ? dailyComments
      : { date: today(), count: 0 };
  }

  function stopComment(phase, message) {
    commentState.running = false;
    commentState.phase = phase;
    publishComment(message);
  }

  async function commentInterruptibleSleep(ms, id) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (id !== commentRunId || !commentState.running) return false;
      await sleep(Math.min(300, end - Date.now()));
    }
    return true;
  }

  function findPostCommentButtons() {
    const found = [];
    // 1. data-ad-rendering-role="comment_button" (from bottom-posting-screen.html)
    document.querySelectorAll('[data-ad-rendering-role="comment_button"]').forEach((el) => {
      const btn = el.closest('[role="button"], div[tabindex="0"]') || el;
      if (btn && isVisible(btn) && !btn.dataset.faCommentDone) {
        if (!found.includes(btn)) found.push(btn);
      }
    });

    // 2. aria-label matching comment pattern (from bottom-posting-screen.html: "Comment on ...'s post", "Komentari postingan...", etc.)
    document.querySelectorAll('[role="button"][aria-label], div[tabindex="0"][aria-label]').forEach((btn) => {
      if (btn.dataset.faCommentDone || !isVisible(btn)) return;
      const label = (btn.getAttribute("aria-label") || "").toLowerCase();
      const isCommentBtn =
        (label.includes("comment on") ||
         label.includes("komentari") ||
         label.includes("tulis komentar") ||
         label.includes("beri komentar") ||
         label.includes("leave a comment")) &&
        !label.includes("stiker") &&
        !label.includes("emoji") &&
        !label.includes("avatar") &&
        !label.includes("tutup") &&
        !label.includes("close");
      if (isCommentBtn && !found.includes(btn)) {
        found.push(btn);
      }
    });

    return found;
  }

  async function typeIntoLexical(el, text) {
    el.focus();
    await sleep(200);

    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (_) {}

    let ok = false;
    try {
      ok = document.execCommand("insertText", false, text);
    } catch (_) {}

    if (!ok) {
      try {
        el.dispatchEvent(new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: text,
        }));
      } catch (_) {}
    }

    await sleep(400);
  }

  async function submitComment(inputEl) {
    const submitBtn = document.querySelector(
      '#focused-state-composer-submit [role="button"], [aria-label="Posting komentar" i], [aria-label="Post comment" i], [aria-label="Kirim komentar" i], [aria-label="Kirim" i]'
    );

    if (submitBtn && submitBtn.getAttribute("aria-disabled") !== "true") {
      realClick(submitBtn);
      await sleep(1500);
      return true;
    }

    inputEl.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    }));
    await sleep(1500);
    return true;
  }

  async function closeCommentSection() {
    const closeBtns = [
      ...document.querySelectorAll(
        '[role="dialog"] [role="button"][aria-label="Tutup" i], [role="dialog"] [role="button"][aria-label="Close" i], [aria-label="Tutup"][role="button"], [aria-label="Close"][role="button"]'
      )
    ].filter(isVisible);

    if (closeBtns.length > 0) {
      realClick(closeBtns[0]);
      await sleep(600);
    }
  }

  const MAX_PASTE_PER_VARIATION = 2;
  const AUTO_GEN_TRIGGER_VARIATIONS = 3;

  function getMatchingPool(savedComments, category) {
    if (!savedComments || typeof savedComments !== "object") return [];
    const keys = category && category !== "all" ? [category] : Object.keys(savedComments);
    const pool = [];
    for (const catId of keys) {
      const list = savedComments[catId];
      if (!Array.isArray(list)) continue;
      for (let i = 0; i < list.length; i++) {
        const entry = typeof list[i] === "string" ? { text: list[i], usedCount: 0 } : list[i];
        if (!entry || !entry.text) continue;
        list[i] = entry;
        if ((entry.usedCount || 0) < MAX_PASTE_PER_VARIATION) {
          pool.push({ catId, idx: i, item: entry });
        }
      }
    }
    return pool;
  }

  async function pickAndConsumeVariation(category) {
    const { savedComments } = await chrome.storage.local.get("savedComments");
    const pool = getMatchingPool(savedComments, category);
    if (!pool.length) {
      return { chosenText: null, remainingVariations: 0 };
    }

    const fresh = pool.filter((p) => (p.item.usedCount || 0) === 0);
    const candidates = fresh.length ? fresh : pool;
    const picked = candidates[Math.floor(Math.random() * candidates.length)];

    picked.item.usedCount = (picked.item.usedCount || 0) + 1;
    await chrome.storage.local.set({ savedComments });

    const remainingVariations = getMatchingPool(savedComments, category).length;
    return { chosenText: picked.item.text, remainingVariations };
  }

  async function runAutoComment(cfg) {
    commentConfig = cfg;
    const id = ++commentRunId;
    Object.assign(commentState, {
      running: true,
      phase: "running",
      sent: 0,
      startedAt: Date.now(),
    });
    publishComment("Memulai auto comment…");

    const { savedComments: initialSaved } = await chrome.storage.local.get("savedComments");
    if (!getMatchingPool(initialSaved, commentConfig.category).length) {
      return stopComment("done", "Gagal: Tidak ada variasi komentar yang tersedia (semua sudah 2x pakai atau kosong).");
    }

    let emptyScrolls = 0;
    let autoGenPromise = null;
    let lastAutoGenError = null;

    const triggerAutoGenerate = (remainingVariations) => {
      if (!commentConfig.autoGenerate || autoGenPromise) return;
      if (remainingVariations > AUTO_GEN_TRIGGER_VARIATIONS) return;

      publishComment(`Sisa ${remainingVariations} variasi, memicu Auto Generate AI…`);
      autoGenPromise = chrome.runtime
        .sendMessage({ type: "autoGenerateComments" })
        .then((res) => {
          if (!res?.ok) {
            throw new Error(res?.error || "Auto Generate gagal.");
          }
          lastAutoGenError = null;
          publishComment("Auto Generate selesai! Variasi baru siap digunakan.");
          return res;
        })
        .catch((err) => {
          lastAutoGenError = err?.message || "Auto Generate gagal.";
          publishComment(`Auto Generate gagal: ${lastAutoGenError}`);
          return null;
        })
        .finally(() => {
          autoGenPromise = null;
        });
    };

    while (commentState.running && id === commentRunId) {
      const daily = await getDailyComments();
      if (commentState.sent >= commentConfig.maxRequests) {
        return stopComment("done", "Selesai: target jumlah komentar tercapai.");
      }
      if (daily.count >= commentConfig.dailyLimit) {
        return stopComment("done", "Selesai: batas harian komentar tercapai.");
      }
      if (commentConfig.durationMin > 0 && Date.now() - commentState.startedAt >= commentConfig.durationMin * 60000) {
        return stopComment("done", "Selesai: durasi sesi komentar habis.");
      }

      const btn = findPostCommentButtons()[0];
      if (!btn) {
        if (++emptyScrolls > 6) {
          return stopComment("done", "Selesai: tidak ada postingan baru untuk dikomentari.");
        }
        publishComment("Mencari postingan berikutnya…");
        window.scrollBy({ top: window.innerHeight * 0.8, behavior: "smooth" });
        if (!(await commentInterruptibleSleep(2000, id))) return;
        continue;
      }

      emptyScrolls = 0;
      btn.dataset.faCommentDone = "1";
      btn.scrollIntoView({ block: "center", behavior: "smooth" });

      const isFast = commentConfig.delayMax < 1;
      const preClickWait = isFast ? Math.max(50, commentConfig.delayMin * 300) : rand(500, 1000);
      if (!(await commentInterruptibleSleep(preClickWait, id))) return;

      publishComment("Membuka kolom komentar…");
      realClick(btn);
      await sleep(isFast ? 600 : 1200);
      if (id !== commentRunId || !commentState.running) return;

      let inputEl = document.querySelector(
        '[contenteditable="true"][role="textbox"][data-lexical-editor="true"], [contenteditable="true"][role="textbox"]'
      );

      if (!inputEl) {
        await sleep(isFast ? 400 : 1000);
        inputEl = document.querySelector('[contenteditable="true"][role="textbox"]');
      }

      if (!inputEl || !isVisible(inputEl)) {
        publishComment("Kolom komentar tidak ditemukan, melewati…");
        await closeCommentSection();
        continue;
      }

      let pick = await pickAndConsumeVariation(commentConfig.category);
      if (!pick.chosenText && commentConfig.autoGenerate) {
        if (!autoGenPromise) triggerAutoGenerate(0);
        if (autoGenPromise) {
          publishComment("Menunggu Auto Generate AI selesai…");
          await autoGenPromise;
          if (id !== commentRunId || !commentState.running) return;
          pick = await pickAndConsumeVariation(commentConfig.category);
        }
      }

      if (!pick.chosenText) {
        await closeCommentSection();
        const reason = lastAutoGenError
          ? `Berhenti: ${lastAutoGenError}`
          : "Selesai: Semua variasi komentar sudah mencapai batas pakai (2x).";
        return stopComment("done", reason);
      }

      triggerAutoGenerate(pick.remainingVariations);

      const chosenTemplate = pick.chosenText;
      publishComment(`Mengetik: "${chosenTemplate.slice(0, 25)}..."`);

      await typeIntoLexical(inputEl, chosenTemplate);
      if (id !== commentRunId || !commentState.running) return;

      publishComment("Mengirim komentar…");
      await submitComment(inputEl);
      if (id !== commentRunId || !commentState.running) return;

      await closeCommentSection();

      commentState.sent++;
      daily.count++;
      await chrome.storage.local.set({ dailyComments: daily });
      publishComment(`Komentar terkirim ${commentState.sent}/${commentConfig.maxRequests}`);

      const wait = rand(commentConfig.delayMin, commentConfig.delayMax) * 1000;
      commentState.nextActionAt = Date.now() + wait;
      if (!(await commentInterruptibleSleep(wait, id))) return;
    }
  }

  // ==========================================
  // 3. AUTO WARM-UP LOGIC
  // ==========================================

  const warmUpState = {
    running: false,
    phase: "idle", // idle | running | reading | scrolling | liking | done
    startedAt: 0,
    durationMs: 0,
    scrolls: 0,
    likes: 0,
    message: "Siap untuk pemanasan akun.",
    nextActionAt: 0,
  };
  let warmUpConfig = null;
  let warmUpRunId = 0;

  function publishWarmUp(message) {
    if (message) warmUpState.message = message;
    try {
      chrome.runtime.sendMessage({ type: "warmUpStatus", state: { ...warmUpState } }, () => void chrome.runtime.lastError);
    } catch (_) {}
  }

  function stopWarmUp(phase = "idle", msg = "Pemanasan selesai.") {
    warmUpState.running = false;
    warmUpState.phase = phase;
    warmUpState.nextActionAt = 0;
    publishWarmUp(msg);
  }

  async function warmUpInterruptibleSleep(ms, id) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (id !== warmUpRunId || !warmUpState.running) return false;
      await sleep(150);
    }
    return id === warmUpRunId && warmUpState.running;
  }

  async function humanSmoothScroll(distance, steps = 14) {
    const stepDist = distance / steps;
    for (let i = 0; i < steps; i++) {
      window.scrollBy(0, stepDist);
      await sleep(rand(16, 36));
    }
  }

  function findVisibleLikeButton() {
    const candidates = [
      ...document.querySelectorAll(
        '[aria-label*="Suka" i][role="button"], [aria-label*="Like" i][role="button"], [aria-label*="Tanggapi" i][role="button"], [aria-label*="Beri tanggapan" i][role="button"], [aria-label*="React" i][role="button"]'
      ),
    ].filter((el) => {
      if (!isVisible(el)) return false;
      if (el.getAttribute("aria-pressed") === "true") return false;
      if (el.dataset.wuLiked === "true") return false;
      const rect = el.getBoundingClientRect();
      return rect.top >= 60 && rect.bottom <= window.innerHeight - 40;
    });

    return candidates.length ? candidates[Math.floor(Math.random() * candidates.length)] : null;
  }

  function findVisibleCommentButton() {
    const candidates = [
      ...document.querySelectorAll(
        '[aria-label*="Tulis komentar" i][role="button"], [aria-label*="Komentar" i][role="button"], [aria-label*="Comment" i][role="button"], [aria-label*="Leave a comment" i][role="button"]'
      ),
    ].filter((el) => {
      if (!isVisible(el)) return false;
      if (el.dataset.wuViewed === "true") return false;
      const rect = el.getBoundingClientRect();
      return rect.top >= 80 && rect.bottom <= window.innerHeight - 60;
    });

    return candidates.length ? candidates[0] : null;
  }

  async function runWarmUp(cfg) {
    warmUpConfig = cfg || {};
    const id = ++warmUpRunId;
    const durationMin = Math.max(1, Number(warmUpConfig.duration) || 3);
    const durationMs = durationMin * 60 * 1000;

    Object.assign(warmUpState, {
      running: true,
      phase: "running",
      startedAt: Date.now(),
      durationMs: durationMs,
      scrolls: 0,
      likes: 0,
      message: "Memulai pemanasan akun...",
    });
    publishWarmUp("Memulai pemanasan akun...");

    let paceMin = 3;
    let paceMax = 6;
    if (warmUpConfig.pace === "relaxed") {
      paceMin = 5;
      paceMax = 9;
    } else if (warmUpConfig.pace === "active") {
      paceMin = 2;
      paceMax = 4;
    }

    const autoLike = warmUpConfig.autoLike !== false;
    const maxLikes = Math.max(1, Number(warmUpConfig.maxLikes) || 3);
    const likeChance = Math.max(0.05, Math.min(1, (Number(warmUpConfig.likeChance) || 35) / 100));
    const openComments = !!warmUpConfig.openComments;

    while (warmUpState.running && id === warmUpRunId) {
      const elapsed = Date.now() - warmUpState.startedAt;
      if (elapsed >= durationMs) {
        return stopWarmUp("done", `Selesai! Pemanasan akun selesai (${durationMin} menit).`);
      }

      const remainingMin = Math.ceil((durationMs - elapsed) / 60000);

      // 1. Scrolling bertahap
      warmUpState.phase = "scrolling";
      const scrollDistance = Math.floor(rand(260, 520));
      await humanSmoothScroll(scrollDistance, 14);
      warmUpState.scrolls++;
      publishWarmUp(`Scrolling feed (${warmUpState.scrolls}x) · Sisa ~${remainingMin} mnt`);

      if (id !== warmUpRunId || !warmUpState.running) return;

      // Kemungkinan 18% scrolling naik sedikit (seperti re-reading)
      if (Math.random() < 0.18 && window.scrollY > 300) {
        await sleep(rand(600, 1200));
        await humanSmoothScroll(-rand(80, 160), 8);
        await sleep(rand(800, 1500));
      }

      // 2. Jeda membaca postingan
      warmUpState.phase = "reading";
      const readWait = rand(paceMin, paceMax) * 1000;
      warmUpState.nextActionAt = Date.now() + readWait;
      publishWarmUp("Membaca postingan beranda...");
      if (!(await warmUpInterruptibleSleep(readWait, id))) return;

      // 3. Like / Reaction acak jika memenuhi syarat
      if (autoLike && warmUpState.likes < maxLikes && Math.random() < likeChance) {
        const likeBtn = findVisibleLikeButton();
        if (likeBtn) {
          warmUpState.phase = "liking";
          publishWarmUp("Memberikan like pada postingan feed...");
          await sleep(rand(800, 1600));

          likeBtn.dataset.wuLiked = "true";
          realClick(likeBtn);
          warmUpState.likes++;
          publishWarmUp(`Menyukai postingan (${warmUpState.likes}/${maxLikes} like)`);

          const postLikeWait = rand(1500, 3000);
          if (!(await warmUpInterruptibleSleep(postLikeWait, id))) return;
        }
      }

      // 4. Intip komentar acak
      if (openComments && Math.random() < 0.22) {
        const commentBtn = findVisibleCommentButton();
        if (commentBtn) {
          commentBtn.dataset.wuViewed = "true";
          publishWarmUp("Melihat komentar postingan...");
          realClick(commentBtn);

          const commentReadWait = rand(3500, 6500);
          if (!(await warmUpInterruptibleSleep(commentReadWait, id))) return;

          await closeCommentSection();
          await sleep(800);
        }
      }
    }
  }

  chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (msg.type === "start") {
      if (!state.running) run(msg.config);
      sendResponse({ ok: true });
    } else if (msg.type === "stop") {
      runId++;
      stop("idle", "Dihentikan oleh pengguna.");
      sendResponse({ ok: true });
    } else if (msg.type === "getStatus") {
      getDaily().then((d) => sendResponse({ state: { ...state }, daily: d.count }));
      return true;
    } else if (msg.type === "clearRecap") {
      const resetDaily = { date: today(), count: 0 };
      chrome.storage.local.set({ daily: resetDaily }).then(() => {
        state.sent = 0;
        if (!state.running) {
          state.startedAt = 0;
          state.message = "Siap.";
        }
        sendResponse({ ok: true, state: { ...state }, daily: 0 });
      });
      return true;
    } else if (msg.type === "startComment") {
      if (!commentState.running) runAutoComment(msg.config);
      sendResponse({ ok: true });
    } else if (msg.type === "stopComment") {
      commentRunId++;
      stopComment("idle", "Dihentikan oleh pengguna.");
      sendResponse({ ok: true });
    } else if (msg.type === "getCommentStatus") {
      getDailyComments().then((d) => sendResponse({ state: { ...commentState }, daily: d.count }));
      return true;
    } else if (msg.type === "clearCommentRecap") {
      const resetDaily = { date: today(), count: 0 };
      chrome.storage.local.set({ dailyComments: resetDaily }).then(() => {
        commentState.sent = 0;
        if (!commentState.running) {
          commentState.startedAt = 0;
          commentState.message = "Siap.";
        }
        sendResponse({ ok: true, state: { ...commentState }, daily: 0 });
      });
      return true;
    } else if (msg.type === "startWarmUp") {
      if (!warmUpState.running) runWarmUp(msg.config);
      sendResponse({ ok: true });
    } else if (msg.type === "stopWarmUp") {
      warmUpRunId++;
      stopWarmUp("idle", "Dihentikan oleh pengguna.");
      sendResponse({ ok: true });
    } else if (msg.type === "getWarmUpStatus") {
      sendResponse({ ok: true, state: { ...warmUpState } });
      return true;
    } else if (msg.type === "clearWarmUpRecap") {
      warmUpState.scrolls = 0;
      warmUpState.likes = 0;
      if (!warmUpState.running) {
        warmUpState.startedAt = 0;
        warmUpState.message = "Siap untuk pemanasan akun.";
      }
      sendResponse({ ok: true, state: { ...warmUpState } });
      return true;
    } else if (msg.type === "pauseMedia") {
      document.querySelectorAll("video, audio").forEach((m) => {
        try {
          m.pause();
          m.removeAttribute("autoplay");
        } catch (_) {}
      });
      sendResponse({ ok: true });
    }
  });
})();
