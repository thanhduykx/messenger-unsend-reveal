// Copyright (c) Thanh Duy-Steve Author (@thanhduykx) - original contributions. https://github.com/thanhduykx
(() => {
  "use strict";

  const toggleEnabled = document.getElementById("toggleEnabled");
  const statusText = document.getElementById("statusText");
  const badgeDeleted = document.getElementById("badgeDeleted");

  const tabBtns = document.querySelectorAll(".tab-btn");
  const tabPanels = document.querySelectorAll(".tab-panel");

  const searchDeleted = document.getElementById("searchDeleted");
  const deletedFilters = document.getElementById("deletedFilters");
  const deletedList = document.getElementById("deletedList");
  const deletedEmpty = document.getElementById("deletedEmpty");

  const statCached = document.getElementById("statCached");
  const statDeleted = document.getElementById("statDeleted");
  const statSize = document.getElementById("statSize");
  const searchCached = document.getElementById("searchCached");
  const cachedList = document.getElementById("cachedList");
  const cachedEmpty = document.getElementById("cachedEmpty");

  const optInlineReveal = document.getElementById("optInlineReveal");
  const optCacheMedia = document.getElementById("optCacheMedia");
  const optToast = document.getElementById("optToast");
  const optMaxMessages = document.getElementById("optMaxMessages");

  const btnExport = document.getElementById("btnExport");
  const btnImport = document.getElementById("btnImport");
  const importFileInput = document.getElementById("importFileInput");
  const btnClearAll = document.getElementById("btnClearAll");
  const settingsStatus = document.getElementById("settingsStatus");

  let activeFilter = "all";
  let clearConfirmTimer = null;

  function sendBg(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (res) => {
        resolve(res || { ok: false });
      });
    });
  }

  function formatTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    return d.toLocaleString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "2-digit"
    });
  }

  function isSafeHttpUrl(url) {
    if (!url || typeof url !== "string") return false;
    try {
      const u = new URL(url);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch (_) {
      return false;
    }
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 1024) return `${bytes || 0} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function renderMessageCard(rec, isDeletedTab) {
    const card = document.createElement("div");
    card.className = "msg-card" + (rec.deleted ? " deleted-card" : "");

    const top = document.createElement("div");
    top.className = "msg-card-top";

    const meta = document.createElement("div");
    meta.className = "msg-meta";

    const sender = document.createElement("div");
    sender.className = "msg-sender";
    sender.textContent = rec.senderName || (rec.isOutgoing ? "Bạn" : "Người dùng");

    const thread = document.createElement("div");
    thread.className = "msg-thread";
    thread.textContent = rec.threadName ? `💬 ${rec.threadName}` : `Thread: ${rec.threadId}`;

    meta.appendChild(sender);
    meta.appendChild(thread);

    const time = document.createElement("div");
    time.className = "msg-time";
    time.textContent = isDeletedTab
      ? `Thu hồi: ${formatTime(rec.deletedAt || rec.updatedAt)}`
      : formatTime(rec.updatedAt || rec.capturedAt);

    top.appendChild(meta);
    top.appendChild(time);
    card.appendChild(top);

    if (rec.text) {
      const txt = document.createElement("div");
      txt.className = "msg-text";
      txt.textContent = rec.text;
      card.appendChild(txt);
    }

    if (Array.isArray(rec.editHistory) && rec.editHistory.length > 0) {
      const edBox = document.createElement("div");
      edBox.className = "msg-thread";
      edBox.style.marginTop = "4px";
      edBox.textContent = `Đã sửa ${rec.editHistory.length} lần (bản đầu: "${rec.editHistory[0].text}")`;
      card.appendChild(edBox);
    }

    if (Array.isArray(rec.media) && rec.media.length > 0) {
      const mediaWrap = document.createElement("div");
      mediaWrap.className = "msg-media";
      for (const m of rec.media) {
        const src = m.dataUrl || m.url;
        if (!src) continue;
        if (m.type === "image" || m.type === "sticker" || m.type === "gif") {
          const img = document.createElement("img");
          img.src = src;
          img.alt = m.label || "Ảnh";
          img.addEventListener("click", () => {
            if (src.startsWith("http")) {
              chrome.tabs.create({ url: src });
            } else {
              sendBg({
                type: "DOWNLOAD_MEDIA",
                url: src,
                filename: `fb-recovered-${Date.now()}.png`
              });
            }
          });
          mediaWrap.appendChild(img);
        } else if (m.type === "audio") {
          const aud = document.createElement("audio");
          aud.controls = true;
          aud.src = src;
          mediaWrap.appendChild(aud);
        } else if (m.type === "video") {
          const vid = document.createElement("video");
          vid.controls = true;
          vid.style.maxWidth = "220px";
          vid.style.maxHeight = "160px";
          vid.style.borderRadius = "6px";
          vid.src = src;
          mediaWrap.appendChild(vid);
        } else if (m.type === "link") {
          if (!isSafeHttpUrl(m.url)) continue;
          const a = document.createElement("a");
          a.href = m.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.style.color = "#38bdf8";
          a.textContent = `🔗 ${m.label || m.url}`;
          mediaWrap.appendChild(a);
        } else if (isSafeHttpUrl(src)) {
          const a = document.createElement("a");
          a.href = src;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.style.color = "#38bdf8";
          a.textContent = `📎 ${m.label || "Tệp đính kèm"}`;
          mediaWrap.appendChild(a);
        }
      }
      card.appendChild(mediaWrap);
    }

    const actions = document.createElement("div");
    actions.className = "msg-actions";

    if (rec.text) {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "mini-btn";
      copyBtn.textContent = "Sao chép";
      copyBtn.addEventListener("click", () => {
        navigator.clipboard.writeText(rec.text).catch(() => {});
        copyBtn.textContent = "Đã chép ✓";
        setTimeout(() => (copyBtn.textContent = "Sao chép"), 1200);
      });
      actions.appendChild(copyBtn);
    }

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "mini-btn del";
    delBtn.textContent = "Xóa";
    delBtn.addEventListener("click", async () => {
      await sendBg({ type: "DELETE_RECORD", id: rec.id });
      await refreshLists();
    });
    actions.appendChild(delBtn);

    card.appendChild(actions);
    return card;
  }

  async function loadDeletedList() {
    const res = await sendBg({
      type: "LIST_MESSAGES",
      options: {
        onlyDeleted: true,
        search: searchDeleted.value,
        mediaType: activeFilter,
        limit: 150
      }
    });
    const items = res.items || [];
    deletedList.innerHTML = "";
    if (items.length === 0) {
      deletedEmpty.style.display = "block";
    } else {
      deletedEmpty.style.display = "none";
      for (const item of items) {
        deletedList.appendChild(renderMessageCard(item, true));
      }
    }
  }

  async function loadCachedList() {
    const [listRes, statsRes] = await Promise.all([
      sendBg({
        type: "LIST_MESSAGES",
        options: {
          onlyDeleted: false,
          search: searchCached.value,
          limit: 100
        }
      }),
      sendBg({ type: "GET_STATS" })
    ]);

    if (statsRes && statsRes.stats) {
      statCached.textContent = String(statsRes.stats.totalCached || 0);
      statDeleted.textContent = String(statsRes.stats.totalDeleted || 0);
      statSize.textContent = formatBytes(statsRes.stats.approxBytes || 0);
      badgeDeleted.textContent = String(statsRes.stats.totalDeleted || 0);
    }

    const items = listRes.items || [];
    cachedList.innerHTML = "";
    if (items.length === 0) {
      cachedEmpty.style.display = "block";
    } else {
      cachedEmpty.style.display = "none";
      for (const item of items) {
        cachedList.appendChild(renderMessageCard(item, false));
      }
    }
  }

  async function refreshLists() {
    await Promise.all([loadDeletedList(), loadCachedList()]);
  }

  function updateStatusUI(enabled) {
    statusText.textContent = enabled ? "Đang hoạt động (Lightspeed + E2EE)" : "Đã tạm dừng";
    statusText.classList.toggle("off", !enabled);
  }

  async function loadSettings() {
    const res = await sendBg({ type: "GET_SETTINGS" });
    if (res && res.settings) {
      const s = res.settings;
      toggleEnabled.checked = Boolean(s.enabled);
      optInlineReveal.checked = Boolean(s.inlineReveal);
      optCacheMedia.checked = Boolean(s.cacheMediaBlobs);
      optToast.checked = Boolean(s.toastNotification);
      optMaxMessages.value = String(s.maxMessages || 5000);
      updateStatusUI(Boolean(s.enabled));
    }
  }

  async function saveCurrentSettings() {
    const next = {
      enabled: toggleEnabled.checked,
      inlineReveal: optInlineReveal.checked,
      cacheMediaBlobs: optCacheMedia.checked,
      toastNotification: optToast.checked,
      maxMessages: Number(optMaxMessages.value) || 5000
    };
    updateStatusUI(next.enabled);
    await sendBg({ type: "SAVE_SETTINGS", settings: next });
    showSettingsStatus("Đã lưu cài đặt ✓");
  }

  function showSettingsStatus(text) {
    settingsStatus.textContent = text;
    setTimeout(() => {
      if (settingsStatus.textContent === text) settingsStatus.textContent = "";
    }, 2500);
  }

  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      tabBtns.forEach((b) => b.classList.toggle("active", b === btn));
      tabPanels.forEach((p) => p.classList.toggle("active", p.id === `tab-${target}`));
      if (target === "deleted") loadDeletedList();
      if (target === "cached") loadCachedList();
    });
  });

  deletedFilters.addEventListener("click", (e) => {
    const btn = e.target.closest(".chip");
    if (!btn) return;
    activeFilter = btn.dataset.filter || "all";
    deletedFilters.querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === btn));
    loadDeletedList();
  });

  searchDeleted.addEventListener("input", () => loadDeletedList());
  searchCached.addEventListener("input", () => loadCachedList());

  [toggleEnabled, optInlineReveal, optCacheMedia, optToast, optMaxMessages].forEach((el) => {
    el.addEventListener("change", saveCurrentSettings);
  });

  btnExport.addEventListener("click", async () => {
    const res = await sendBg({ type: "EXPORT_DATA" });
    if (!res || !res.payload) return;
    const blob = new Blob([JSON.stringify(res.payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `messenger-unsend-reveal-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showSettingsStatus(`Đã xuất ${res.payload.records.length} tin nhắn ✓`);
  });

  btnImport.addEventListener("click", () => importFileInput.click());
  importFileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const txt = await file.text();
      const parsed = JSON.parse(txt);
      const records = Array.isArray(parsed) ? parsed : parsed.records || [];
      const res = await sendBg({ type: "IMPORT_DATA", records });
      await refreshLists();
      showSettingsStatus(`Đã nhập ${res.imported || 0} tin nhắn ✓`);
    } catch (_) {
      showSettingsStatus("File JSON không hợp lệ");
    }
    importFileInput.value = "";
  });

  btnClearAll.addEventListener("click", async () => {
    if (!btnClearAll.classList.contains("confirming")) {
      btnClearAll.classList.add("confirming");
      btnClearAll.textContent = "⚠️ Bấm lần nữa để xác nhận xóa hết";
      clearConfirmTimer = setTimeout(() => {
        btnClearAll.classList.remove("confirming");
        btnClearAll.textContent = "🗑 Xóa toàn bộ lịch sử";
      }, 3000);
      return;
    }

    if (clearConfirmTimer) clearTimeout(clearConfirmTimer);
    btnClearAll.classList.remove("confirming");
    btnClearAll.textContent = "🗑 Xóa toàn bộ lịch sử";
    await sendBg({ type: "CLEAR_ALL" });
    await refreshLists();
    showSettingsStatus("Đã xóa toàn bộ lịch sử ✓");
  });

  sendBg({ type: "RESET_BADGE" });
  loadSettings();
  refreshLists();
})();
