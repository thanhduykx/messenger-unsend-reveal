// Copyright (c) Thanh Duy-Steve Author (@thanhduykx) - original contributions. https://github.com/thanhduykx
(() => {
  "use strict";

  const MAIN_SOURCE = "__MUR_MAIN__";
  const CONTENT_SOURCE = "__MUR_CONTENT__";

  let settings = {
    enabled: true,
    inlineReveal: true,
    cacheMediaBlobs: true,
    toastNotification: true,
    maxMessages: 5000
  };

  function syncSettingsToMain() {
    try {
      window.postMessage(
        {
          source: CONTENT_SOURCE,
          type: "SETTINGS_SYNC",
          enabled: settings.enabled,
          cacheMediaBlobs: settings.cacheMediaBlobs
        },
        "*"
      );
    } catch (_) {}
  }

  function safeSendMessage(msg) {
    return new Promise((resolve) => {
      try {
        if (!chrome?.runtime?.id) {
          resolve(null);
          return;
        }
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            resolve(null);
          } else {
            resolve(res || null);
          }
        });
      } catch (_) {
        resolve(null);
      }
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

  function isDarkTheme() {
    try {
      const root = document.documentElement;
      if (root.classList && root.classList.contains("__fb-dark-mode")) return true;
      const bodyBg = window.getComputedStyle && document.body
        ? window.getComputedStyle(document.body).backgroundColor
        : "";
      const m = bodyBg && bodyBg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (m) {
        const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
        return lum < 110;
      }
      if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
        return true;
      }
    } catch (_) {}
    return false;
  }

  function formatTime(ts) {
    try {
      const d = new Date(ts || Date.now());
      return d.toLocaleTimeString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      });
    } catch (_) {
      return "";
    }
  }

  function showToast(text) {
    if (!settings.toastNotification) return;
    const mount = () => {
      if (!document.body) return;
      const existing = document.querySelector(".mur-toast");
      if (existing) existing.remove();

      const toast = document.createElement("div");
      toast.className = "mur-toast" + (isDarkTheme() ? " mur-dark" : "");
      toast.setAttribute("data-mur-injected", "1");
      toast.textContent = text;
      document.body.appendChild(toast);

      setTimeout(() => toast.classList.add("mur-toast-visible"), 15);
      setTimeout(() => {
        toast.classList.remove("mur-toast-visible");
        setTimeout(() => toast.remove(), 250);
      }, 3400);
    };

    if (document.body) {
      mount();
    } else {
      document.addEventListener("DOMContentLoaded", mount, { once: true });
    }
  }

  function openLightbox(src, label) {
    if (!src || !document.body) return;
    const prev = document.querySelector(".mur-lightbox");
    if (prev) prev.remove();

    const overlay = document.createElement("div");
    overlay.className = "mur-lightbox";
    overlay.setAttribute("data-mur-injected", "1");

    const img = document.createElement("img");
    img.src = src;
    img.alt = label || "Recovered image";

    const actions = document.createElement("div");
    actions.className = "mur-lightbox-actions";

    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "mur-lb-btn";
    dlBtn.textContent = "Tải ảnh";
    dlBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      safeSendMessage({
        type: "DOWNLOAD_MEDIA",
        url: src,
        filename: `fb-recovered-${Date.now()}.png`
      });
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "mur-lb-btn mur-lb-close";
    closeBtn.textContent = "Đóng";
    closeBtn.addEventListener("click", () => overlay.remove());

    actions.appendChild(dlBtn);
    actions.appendChild(closeBtn);
    overlay.appendChild(img);
    overlay.appendChild(actions);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) overlay.remove();
    });

    document.body.appendChild(overlay);
  }

  function buildRevealCard(record) {
    const card = document.createElement("div");
    card.className =
      "mur-reveal-card" +
      (isDarkTheme() ? " mur-dark" : "") +
      (record.isOutgoing ? " mur-outgoing" : "");
    card.setAttribute("data-mur-injected", "1");
    card.setAttribute("data-mur-record-id", record.id);

    const header = document.createElement("div");
    header.className = "mur-card-header";

    const badge = document.createElement("span");
    badge.className = "mur-badge";
    const who = record.senderName && record.senderName !== "Người dùng Facebook" ? `${record.senderName} • ` : "";
    badge.textContent = `🔓 ${who}Đã thu hồi • ${formatTime(record.deletedAt || record.updatedAt)}`;

    const actions = document.createElement("div");
    actions.className = "mur-header-actions";

    if (record.text) {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "mur-icon-btn";
      copyBtn.title = "Sao chép nội dung";
      copyBtn.textContent = "📋";
      copyBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(record.text).catch(() => {});
        }
        copyBtn.textContent = "✓";
        setTimeout(() => {
          copyBtn.textContent = "📋";
        }, 1200);
      });
      actions.appendChild(copyBtn);
    }

    const collapseBtn = document.createElement("button");
    collapseBtn.type = "button";
    collapseBtn.className = "mur-icon-btn";
    collapseBtn.title = "Thu gọn / Mở rộng";
    collapseBtn.textContent = "▾";
    actions.appendChild(collapseBtn);

    header.appendChild(badge);
    header.appendChild(actions);
    card.appendChild(header);

    const body = document.createElement("div");
    body.className = "mur-card-body";

    collapseBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const collapsed = body.style.display === "none";
      body.style.display = collapsed ? "block" : "none";
      collapseBtn.textContent = collapsed ? "▾" : "▸";
    });

    if (record.text) {
      const textEl = document.createElement("div");
      textEl.className = "mur-text";
      textEl.textContent = record.text;
      body.appendChild(textEl);
    }

    if (Array.isArray(record.editHistory) && record.editHistory.length > 0) {
      const editWrap = document.createElement("div");
      editWrap.className = "mur-edit-history";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "mur-edit-toggle";
      toggle.textContent = `Đã chỉnh sửa ${record.editHistory.length} lần`;

      const list = document.createElement("div");
      list.className = "mur-edit-list";
      list.style.display = "none";
      for (const ed of record.editHistory) {
        const item = document.createElement("div");
        item.className = "mur-edit-item";
        item.textContent = `[${formatTime(ed.timestamp)}] ${ed.text}`;
        list.appendChild(item);
      }

      toggle.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        list.style.display = list.style.display === "none" ? "block" : "none";
      });

      editWrap.appendChild(toggle);
      editWrap.appendChild(list);
      body.appendChild(editWrap);
    }

    if (Array.isArray(record.media) && record.media.length > 0) {
      const mediaGrid = document.createElement("div");
      mediaGrid.className = "mur-media-grid";

      for (const m of record.media) {
        const src = m.dataUrl || m.url;
        if (!src) continue;

        if (m.type === "image" || m.type === "sticker" || m.type === "gif") {
          const imgWrap = document.createElement("div");
          imgWrap.className =
            "mur-media-img-wrap" + (m.type === "sticker" ? " mur-sticker" : "");
          const img = document.createElement("img");
          img.src = src;
          img.alt = m.label || "Ảnh đã thu hồi";
          img.loading = "lazy";
          img.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            openLightbox(src, m.label);
          });
          imgWrap.appendChild(img);
          mediaGrid.appendChild(imgWrap);
        } else if (m.type === "audio") {
          const audioWrap = document.createElement("div");
          audioWrap.className = "mur-audio-wrap";
          const audio = document.createElement("audio");
          audio.controls = true;
          audio.src = src;
          const dl = document.createElement("button");
          dl.type = "button";
          dl.className = "mur-dl-chip";
          dl.textContent = "⬇ Tải ghi âm";
          dl.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            safeSendMessage({
              type: "DOWNLOAD_MEDIA",
              url: src,
              filename: `fb-voice-${Date.now()}.m4a`
            });
          });
          audioWrap.appendChild(audio);
          audioWrap.appendChild(dl);
          mediaGrid.appendChild(audioWrap);
        } else if (m.type === "video") {
          const vid = document.createElement("video");
          vid.controls = true;
          vid.className = "mur-video";
          vid.src = src;
          mediaGrid.appendChild(vid);
        } else if (m.type === "link") {
          if (!isSafeHttpUrl(m.url)) continue;
          const a = document.createElement("a");
          a.className = "mur-link-chip";
          a.href = m.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = `🔗 ${m.label || m.url}`;
          mediaGrid.appendChild(a);
        } else if (isSafeHttpUrl(src)) {
          const a = document.createElement("a");
          a.className = "mur-link-chip";
          a.href = src;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = `📎 ${m.label || "Tệp đính kèm"}`;
          mediaGrid.appendChild(a);
        }
      }

      body.appendChild(mediaGrid);
    }

    card.appendChild(body);
    return card;
  }

  function injectCardIntoRow(domUid, record) {
    if (!settings.inlineReveal || !record) return;
    const row = document.querySelector(`[data-mur-dom-uid="${domUid}"]`);
    if (!row) return;

    const existing = row.querySelector(`[data-mur-record-id="${record.id}"]`);
    if (existing) return;

    const prevCards = row.querySelectorAll("[data-mur-injected]");
    for (let i = 0; i < prevCards.length; i++) {
      prevCards[i].remove();
    }

    const card = buildRevealCard(record);
    const cell = row.querySelector('[role="gridcell"], [data-scope="messages_table"]') || row;
    cell.appendChild(card);
  }

  function toggleAllInjectedCards(visible) {
    const cards = document.querySelectorAll(".mur-reveal-card");
    for (let i = 0; i < cards.length; i++) {
      cards[i].style.display = visible ? "" : "none";
    }
  }

  function removeAllInjectedCards() {
    const cards = document.querySelectorAll("[data-mur-injected]");
    for (let i = 0; i < cards.length; i++) {
      cards[i].remove();
    }
  }

  // Listen to MAIN world messages
  window.addEventListener("message", async (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.source !== MAIN_SOURCE) return;
    if (!settings.enabled) return;

    const { type } = event.data;

    if (type === "MESSAGES_CAPTURED") {
      const messages = event.data.messages;
      if (Array.isArray(messages) && messages.length > 0) {
        await safeSendMessage({ type: "UPSERT_MESSAGES", messages });
      }
      return;
    }

    if (type === "TOMBSTONE_DETECTED") {
      const { domUid, query } = event.data;
      const res = await safeSendMessage({ type: "RESOLVE_TOMBSTONE", query });
      if (res && res.matched && res.record) {
        if (settings.inlineReveal) {
          injectCardIntoRow(domUid, res.record);
        }
        if (res.newlyDeleted && settings.toastNotification) {
          const who = res.record.senderName || "Ai đó";
          showToast(`🔓 Đã khôi phục tin nhắn thu hồi từ ${who}`);
        }
      }
      return;
    }

    if (type === "NETWORK_UNSENT") {
      const { messageId, offlineThreadingId, threadId } = event.data;
      if (messageId || offlineThreadingId) {
        const res = await safeSendMessage({
          type: "RESOLVE_TOMBSTONE",
          query: { id: messageId, offlineThreadingId, threadId }
        });
        if (res && res.matched && res.newlyDeleted && settings.toastNotification && res.record) {
          const who = res.record.senderName || "Ai đó";
          showToast(`🔓 Đã khôi phục tin nhắn thu hồi từ ${who}`);
        }
      }
    }
  });

  // Listen to background updates
  if (chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || !msg.type) return;
      if (msg.type === "SETTINGS_UPDATED") {
        settings = { ...settings, ...(msg.settings || {}) };
        syncSettingsToMain();
        toggleAllInjectedCards(settings.enabled && settings.inlineReveal);
      } else if (msg.type === "HISTORY_CLEARED") {
        removeAllInjectedCards();
        try {
          window.postMessage({ source: CONTENT_SOURCE, type: "HISTORY_CLEARED" }, "*");
        } catch (_) {}
      }
    });
  }

  // Initial settings load
  safeSendMessage({ type: "GET_SETTINGS" }).then((res) => {
    if (res && res.settings) {
      settings = { ...settings, ...res.settings };
    }
    syncSettingsToMain();
  });
})();
