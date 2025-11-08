// Copyright (c) Thanh Duy-Steve Author (@thanhduykx) - original contributions. https://github.com/thanhduykx
(() => {
  "use strict";

  const MAIN_SOURCE = "__MUR_MAIN__";
  const CONTENT_SOURCE = "__MUR_CONTENT__";

  const MAX_BLOB_BYTES = 8 * 1024 * 1024; // 8 MB per blob
  const DOWNSCALE_THRESHOLD_BYTES = 2.5 * 1024 * 1024; // Downscale images > 2.5 MB
  const MAX_CACHE_ENTRIES = 80;
  const MAX_CACHE_TOTAL_BYTES = 35 * 1024 * 1024; // 35 MB

  const TOMBSTONE_RE_VI =
    /(đã thu hồi một tin nhắn|bạn đã thu hồi một tin nhắn|đã gỡ một tin nhắn|bạn đã gỡ một tin nhắn|tin nhắn đã bị thu hồi|tin nhắn đã bị gỡ|tin nhắn này đã bị gỡ)/i;
  const TOMBSTONE_RE_EN =
    /(unsent a message|you unsent a message|removed a message|you removed a message|this message was removed|message unsent|message removed)/i;

  const STATUS_TEXT_RE =
    /^(đã gửi|đã nhận|đã xem|đang gửi|sent|delivered|seen|sending|bạn đã gửi|you sent)$/i;

  const state = {
    enabled: true,
    cacheMediaBlobs: true
  };

  // Contact directory populated from Lightspeed verifyContactRowExists
  const contactsById = new Map(); // userId -> { id, name, avatarUrl }

  // --- 1. E2EE Blob Media Snapshot Cache ---
  const blobCache = new Map(); // blobUrl -> { dataUrl, mimeType, size, pending, promise, ts }
  let totalCacheBytes = 0;

  function evictBlobCacheIfNeeded() {
    while (
      blobCache.size > MAX_CACHE_ENTRIES ||
      totalCacheBytes > MAX_CACHE_TOTAL_BYTES
    ) {
      const oldestKey = blobCache.keys().next().value;
      if (!oldestKey) break;
      const entry = blobCache.get(oldestKey);
      if (entry && entry.size) totalCacheBytes = Math.max(0, totalCacheBytes - entry.size);
      blobCache.delete(oldestKey);
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve) => {
      try {
        if (typeof FileReader !== "undefined") {
          const reader = new FileReader();
          reader.onloadend = () => {
            resolve(typeof reader.result === "string" ? reader.result : null);
          };
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
          return;
        }
        if (typeof blob.arrayBuffer === "function") {
          blob.arrayBuffer().then((buf) => {
            const bytes = new Uint8Array(buf);
            let bin = "";
            for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(buf).toString("base64");
            resolve(`data:${blob.type || "application/octet-stream"};base64,${b64}`);
          }).catch(() => resolve(null));
          return;
        }
      } catch (_) {}
      resolve(null);
    });
  }

  function downscaleImageBlobIfNeeded(blob, blobUrl) {
    const mime = (blob.type || "").toLowerCase();
    if (!mime.startsWith("image/") || blob.size <= DOWNSCALE_THRESHOLD_BYTES || typeof Image === "undefined" || typeof document === "undefined") {
      return blobToDataUrl(blob);
    }
    return new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          try {
            const maxDim = 1080;
            let w = img.naturalWidth || img.width;
            let h = img.naturalHeight || img.height;
            if (!w || !h) {
              blobToDataUrl(blob).then(resolve);
              return;
            }
            if (w > maxDim || h > maxDim) {
              if (w >= h) {
                h = Math.round((h * maxDim) / w);
                w = maxDim;
              } else {
                w = Math.round((w * maxDim) / h);
                h = maxDim;
              }
            }
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
              blobToDataUrl(blob).then(resolve);
              return;
            }
            ctx.drawImage(img, 0, 0, w, h);
            resolve(canvas.toDataURL("image/jpeg", 0.85));
          } catch (_) {
            blobToDataUrl(blob).then(resolve);
          }
        };
        img.onerror = () => blobToDataUrl(blob).then(resolve);
        img.src = blobUrl;
      } catch (_) {
        blobToDataUrl(blob).then(resolve);
      }
    });
  }

  function cacheBlobForUrl(blobUrl, blob) {
    if (!state.cacheMediaBlobs) return;
    if (!blobUrl || !blob) return;
    const mime = (blob.type || "").toLowerCase();
    const isSupported =
      mime.startsWith("image/") ||
      mime.startsWith("audio/") ||
      mime.startsWith("video/");
    if (!isSupported) return;
    if (!blob.size || blob.size > MAX_BLOB_BYTES) return;
    if (blobCache.has(blobUrl)) return;

    const entry = {
      dataUrl: null,
      mimeType: mime,
      size: blob.size,
      pending: true,
      promise: null,
      ts: Date.now()
    };

    const p = downscaleImageBlobIfNeeded(blob, blobUrl).then((dataUrl) => {
      entry.pending = false;
      if (dataUrl) {
        entry.dataUrl = dataUrl;
        totalCacheBytes += entry.size;
        evictBlobCacheIfNeeded();
      } else {
        blobCache.delete(blobUrl);
      }
      return dataUrl;
    });

    entry.promise = p;
    blobCache.set(blobUrl, entry);
  }

  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  if (typeof origCreateObjectURL === "function") {
    URL.createObjectURL = function (obj) {
      const result = origCreateObjectURL.apply(this, arguments);
      try {
        if (state.enabled && state.cacheMediaBlobs && obj && typeof obj === "object" && "size" in obj && "type" in obj) {
          cacheBlobForUrl(result, obj);
        }
      } catch (_) {}
      return result;
    };
  }

  if (typeof origRevokeObjectURL === "function") {
    URL.revokeObjectURL = function (url) {
      try {
        const entry = blobCache.get(url);
        if (entry && entry.pending && entry.promise) {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            try {
              origRevokeObjectURL.call(URL, url);
            } catch (_) {}
          };
          entry.promise.then(finish, finish);
          setTimeout(finish, 1500);
          return;
        }
      } catch (_) {}
      return origRevokeObjectURL.apply(this, arguments);
    };
  }

  async function resolveBlobDataUrl(url) {
    if (!url || !url.startsWith("blob:")) return null;
    const cached = blobCache.get(url);
    if (cached) {
      if (cached.dataUrl) return cached.dataUrl;
      if (cached.pending && cached.promise) return await cached.promise;
    }
    if (!state.cacheMediaBlobs || typeof fetch !== "function") return null;
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      if (blob && blob.size > 0 && blob.size <= MAX_BLOB_BYTES) {
        const dataUrl = await downscaleImageBlobIfNeeded(blob, url);
        if (dataUrl) {
          blobCache.set(url, {
            dataUrl,
            mimeType: blob.type || "",
            size: blob.size,
            pending: false,
            promise: null,
            ts: Date.now()
          });
          totalCacheBytes += blob.size;
          evictBlobCacheIfNeeded();
          return dataUrl;
        }
      }
    } catch (_) {}
    return null;
  }

  // Hook HTMLMediaElement to associate audio/voice URLs with message rows
  const mediaElementUrls = new WeakMap();
  try {
    const origPlay = HTMLMediaElement.prototype.play;
    if (typeof origPlay === "function") {
      HTMLMediaElement.prototype.play = function () {
        try {
          const src = this.currentSrc || this.src;
          if (src) {
            mediaElementUrls.set(this, src);
            const row = this.closest ? this.closest('[role="row"]') : null;
            if (row) queueRowScan(row);
          }
        } catch (_) {}
        return origPlay.apply(this, arguments);
      };
    }
    const srcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
    if (srcDesc && srcDesc.set) {
      Object.defineProperty(HTMLMediaElement.prototype, "src", {
        configurable: true,
        enumerable: srcDesc.enumerable,
        get: srcDesc.get,
        set: function (val) {
          try {
            if (val) {
              mediaElementUrls.set(this, val);
              const row = this.closest ? this.closest('[role="row"]') : null;
              if (row) queueRowScan(row);
            }
          } catch (_) {}
          return srcDesc.set.call(this, val);
        }
      });
    }
  } catch (_) {}

  // --- 2. Messaging Bridge to Content Script ---
  function postToContent(type, payload) {
    try {
      window.postMessage({ source: MAIN_SOURCE, type, ...payload }, "*");
    } catch (_) {}
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.source !== CONTENT_SOURCE) return;
    if (event.data.type === "SETTINGS_SYNC") {
      if (typeof event.data.enabled === "boolean") state.enabled = event.data.enabled;
      if (typeof event.data.cacheMediaBlobs === "boolean") {
        state.cacheMediaBlobs = event.data.cacheMediaBlobs;
      }
      if (state.enabled) {
        scanAllVisibleRows();
      }
    } else if (event.data.type === "HISTORY_CLEARED") {
      // Clear in-memory caches when user clears history
      recentlyUnmounted.length = 0;
    }
  });

  // --- 3. Full Lightspeed WebSocket & GraphQL Interceptor ---
  const textDecoder = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8", { fatal: false }) : null;

  function unwrapFacebookLink(href) {
    if (!href || typeof href !== "string") return href;
    try {
      const origin = typeof location !== "undefined" && location.origin ? location.origin : "https://www.messenger.com";
      const u = new URL(href, origin);
      if (
        (u.hostname === "l.facebook.com" || u.hostname === "lm.facebook.com") &&
        u.pathname === "/l.php"
      ) {
        const target = u.searchParams.get("u");
        if (target && (target.startsWith("http://") || target.startsWith("https://"))) {
          return target;
        }
      }
    } catch (_) {}
    return href;
  }

  function unwrapLSValue(val) {
    if (val == null) return null;
    if (Array.isArray(val)) {
      const tag = val[0];
      if (tag === 9) return null; // Undefined in Lightspeed
      if (tag === 19) return val[1] != null ? String(val[1]) : null; // 64-bit int as string
      if (tag === 17 || tag === 18) return val[1] != null ? Number(val[1]) : null;
      return val;
    }
    return val;
  }

  function collectLSProcedures(node, out = []) {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      if (node[0] === 5 && typeof node[1] === "string") {
        out.push(node.map(unwrapLSValue));
      } else {
        for (let i = 0; i < node.length; i++) {
          collectLSProcedures(node[i], out);
        }
      }
      return out;
    }
    const keys = Object.keys(node);
    for (let i = 0; i < keys.length; i++) {
      collectLSProcedures(node[keys[i]], out);
    }
    return out;
  }

  function isMsgIdStr(v) {
    return typeof v === "string" && (v.startsWith("mid.$") || v.startsWith("m_"));
  }

  function processLightspeedPayload(payloadObj) {
    const procs = collectLSProcedures(payloadObj);
    if (procs.length === 0) return false;

    const deletedIds = new Set();
    const reinsertedWithContent = new Set();
    const capturedByMid = new Map();

    const mergeIntoBatch = (mid, partial) => {
      const prev = capturedByMid.get(mid) || {
        id: mid,
        messageId: mid,
        threadId: getThreadIdFromUrl(),
        media: [],
        capturedAt: Date.now(),
        source: "lightspeed-ws"
      };
      for (const k of ["threadId", "senderId", "senderName", "senderAvatar", "text", "capturedAt", "source"]) {
        if (partial[k] && (!prev[k] || prev[k] === "unknown")) {
          prev[k] = partial[k];
        }
      }
      if (Array.isArray(partial.media) && partial.media.length > 0) {
        prev.media = prev.media.concat(partial.media);
      }
      capturedByMid.set(mid, prev);
    };

    for (const arr of procs) {
      const op = arr[1];

      if (op === "verifyContactRowExists") {
        const contactId = arr[2] != null ? String(arr[2]) : null;
        const avatarUrl = typeof arr[5] === "string" && arr[5].startsWith("http") ? arr[5] : null;
        const name =
          typeof arr[8] === "string" && arr[8].trim()
            ? arr[8].trim()
            : typeof arr[7] === "string" && arr[7].trim()
            ? arr[7].trim()
            : null;
        if (contactId && name) {
          contactsById.set(contactId, { id: contactId, name, avatarUrl });
        }
        continue;
      }

      const msgId = arr.find((item) => isMsgIdStr(item));

      if (op === "insertMessage" || op === "upsertMessage") {
        if (!msgId) continue;
        const text = typeof arr[2] === "string" && !isMsgIdStr(arr[2]) ? arr[2] : "";
        const threadKey = arr[5] != null ? String(arr[5]) : arr[4] != null ? String(arr[4]) : null;
        const senderId = arr[10] != null ? String(arr[10]) : arr[9] != null ? String(arr[9]) : null;
        const timestamp =
          typeof arr[6] === "number" && arr[6] > 1e12
            ? arr[6]
            : typeof arr[7] === "number" && arr[7] > 1e12
            ? arr[7]
            : Date.now();
        const contact = senderId ? contactsById.get(senderId) : null;

        if (text && !isTombstoneText(text)) {
          reinsertedWithContent.add(msgId);
        }

        if (text || senderId || threadKey) {
          mergeIntoBatch(msgId, {
            threadId: threadKey || getThreadIdFromUrl(),
            senderId,
            senderName: contact?.name || null,
            senderAvatar: contact?.avatarUrl || null,
            text,
            capturedAt: timestamp,
            source: "lightspeed-ws"
          });
        }
      } else if (op === "insertBlobAttachment") {
        if (!msgId) continue;
        const rawType = typeof arr[2] === "string" ? arr[2].split("-")[0].toLowerCase() : "file";
        const attType =
          rawType === "audioclip"
            ? "audio"
            : rawType === "image" || rawType === "gif" || rawType === "video"
            ? rawType
            : "file";
        const url = typeof arr[4] === "string" ? arr[4] : typeof arr[5] === "string" ? arr[5] : null;
        if (url) {
          reinsertedWithContent.add(msgId);
          mergeIntoBatch(msgId, {
            media: [{ type: attType, url, dataUrl: null, mimeType: null, label: attType }],
            source: "lightspeed-ws"
          });
        }
      } else if (op === "insertStickerAttachment") {
        if (!msgId) continue;
        const url = typeof arr[2] === "string" ? arr[2] : null;
        if (url) {
          reinsertedWithContent.add(msgId);
          mergeIntoBatch(msgId, {
            media: [{ type: "sticker", url, dataUrl: null, mimeType: null, label: "Sticker" }],
            source: "lightspeed-ws"
          });
        }
      } else if (op === "insertAttachmentCta" || op === "insertXmaAttachment") {
        if (!msgId) continue;
        const kind = typeof arr[5] === "string" ? arr[5] : "";
        const url = typeof arr[6] === "string" && arr[6].startsWith("http") ? arr[6] : null;
        if (kind === "xma_live_location_sharing" && arr[7]) {
          mergeIntoBatch(msgId, {
            media: [
              {
                type: "link",
                url: `https://www.google.com/maps/search/${encodeURIComponent(String(arr[7]))}`,
                dataUrl: null,
                mimeType: null,
                label: "Vị trí được chia sẻ"
              }
            ],
            source: "lightspeed-ws"
          });
        } else if (url) {
          const cleanUrl = unwrapFacebookLink(url);
          mergeIntoBatch(msgId, {
            media: [{ type: "link", url: cleanUrl, dataUrl: null, mimeType: null, label: cleanUrl }],
            source: "lightspeed-ws"
          });
        }
      } else if (
        op === "deleteThenInsertMessage" ||
        op === "deleteMessage" ||
        op === "markMessageUnsent" ||
        op === "unsendMessage"
      ) {
        if (msgId) {
          deletedIds.add(msgId);
        }
      }
    }

    const capturedList = Array.from(capturedByMid.values()).filter(
      (m) => (m.text && !isTombstoneText(m.text)) || (m.media && m.media.length > 0)
    );
    if (capturedList.length > 0) {
      postToContent("MESSAGES_CAPTURED", { messages: capturedList });
    }

    for (const delId of deletedIds) {
      if (!reinsertedWithContent.has(delId)) {
        postToContent("NETWORK_UNSENT", {
          messageId: delId,
          threadId: getThreadIdFromUrl(),
          timestamp: Date.now()
        });
      }
    }

    return true;
  }

  function tryParseLightspeedPayload(rawStr) {
    if (!rawStr || typeof rawStr !== "string" || rawStr.length < 20) return;
    if (
      !rawStr.includes("insertMessage") &&
      !rawStr.includes("upsertMessage") &&
      !rawStr.includes("verifyContactRowExists") &&
      !rawStr.includes("insertBlobAttachment") &&
      !rawStr.includes("insertStickerAttachment") &&
      !rawStr.includes("insertXmaAttachment") &&
      !rawStr.includes("deleteThenInsertMessage") &&
      !rawStr.includes("LSDeleteThenInsertMessage") &&
      !rawStr.includes("deleteMessage") &&
      !rawStr.includes("markMessageUnsent") &&
      !rawStr.includes("unsendMessage")
    ) {
      return;
    }

    // Attempt full structured Lightspeed JSON parse first
    const jsonStart = rawStr.indexOf("{");
    if (jsonStart !== -1) {
      try {
        const envelope = JSON.parse(rawStr.slice(jsonStart));
        const payload =
          typeof envelope?.payload === "string"
            ? JSON.parse(envelope.payload)
            : envelope?.payload || envelope;
        if (payload && typeof payload === "object" && processLightspeedPayload(payload)) {
          return;
        }
      } catch (_) {}
    }

    // Fallback: regex mid.$... extraction for delete/unsend payloads
    const midMatches = rawStr.match(/mid\.\$[A-Za-z0-9_:-]{6,}/g);
    if (!midMatches || midMatches.length === 0) return;

    const isDelete =
      rawStr.includes("deleteMessage") ||
      rawStr.includes("markMessageUnsent") ||
      rawStr.includes("unsendMessage") ||
      rawStr.includes("LSDeleteThenInsertMessage") ||
      rawStr.includes("deleteThenInsertMessage");

    if (isDelete) {
      for (const mid of new Set(midMatches)) {
        postToContent("NETWORK_UNSENT", {
          messageId: mid,
          threadId: getThreadIdFromUrl(),
          timestamp: Date.now()
        });
      }
    }
  }

  try {
    const OrigWebSocket = window.WebSocket;
    if (typeof OrigWebSocket === "function") {
      const WrappedWebSocket = function (url, protocols) {
        const ws =
          protocols !== undefined
            ? new OrigWebSocket(url, protocols)
            : new OrigWebSocket(url);
        try {
          const urlStr = String(url || "");
          if (
            urlStr.includes("facebook.com") ||
            urlStr.includes("messenger.com") ||
            urlStr.includes("edge-chat")
          ) {
            ws.addEventListener("message", async (evt) => {
              if (!state.enabled) return;
              try {
                let str = "";
                if (typeof evt.data === "string") {
                  str = evt.data;
                } else if (evt.data instanceof ArrayBuffer && textDecoder) {
                  str = textDecoder.decode(evt.data);
                } else if (ArrayBuffer.isView(evt.data) && textDecoder) {
                  str = textDecoder.decode(evt.data);
                } else if (typeof Blob !== "undefined" && evt.data instanceof Blob && textDecoder) {
                  const buf = await evt.data.arrayBuffer();
                  str = textDecoder.decode(buf);
                }
                if (str) tryParseLightspeedPayload(str);
              } catch (_) {}
            });
          }
        } catch (_) {}
        return ws;
      };
      WrappedWebSocket.prototype = OrigWebSocket.prototype;
      try {
        Object.defineProperty(WrappedWebSocket.prototype, "constructor", {
          value: WrappedWebSocket,
          configurable: true,
          writable: true
        });
      } catch (_) {}
      WrappedWebSocket.CONNECTING = OrigWebSocket.CONNECTING;
      WrappedWebSocket.OPEN = OrigWebSocket.OPEN;
      WrappedWebSocket.CLOSING = OrigWebSocket.CLOSING;
      WrappedWebSocket.CLOSED = OrigWebSocket.CLOSED;
      window.WebSocket = WrappedWebSocket;
    }
  } catch (_) {}

  try {
    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = async function (...args) {
        const res = await origFetch.apply(this, args);
        try {
          if (state.enabled) {
            const reqUrl = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
            if (reqUrl.includes("/api/graphql") || reqUrl.includes("/messaging/")) {
              const len = Number(res.headers?.get?.("content-length") || 0);
              if (!len || len < 4 * 1024 * 1024) {
                const cloned = res.clone();
                cloned.text().then((txt) => tryParseLightspeedPayload(txt)).catch(() => {});
              }
            }
          }
        } catch (_) {}
        return res;
      };
    }
  } catch (_) {}

  // --- 3b. Passive IndexedDB Inspector (Messenger client-side DB) ---
  function inspectIdbValue(val) {
    if (!state.enabled) return;
    try {
      if (!val || typeof val !== "object") return;
      if (val instanceof ArrayBuffer || ArrayBuffer.isView(val)) return;
      const mid = val.messageId || val.message_id;
      if (!mid || typeof mid !== "string") return;

      const text = typeof val.text === "string" ? val.text : typeof val.body === "string" ? val.body : "";
      const isUnsent = Boolean(val.isUnsent || val.unsentTimestampMs);
      const threadId = val.threadKey != null ? String(val.threadKey) : getThreadIdFromUrl();
      const senderId = val.senderId != null ? String(val.senderId) : null;
      const otid = val.offlineThreadingId || val.offline_threading_id || null;
      const contact = senderId ? contactsById.get(senderId) : null;

      if (isUnsent) {
        postToContent("NETWORK_UNSENT", {
          messageId: mid,
          offlineThreadingId: otid,
          threadId,
          timestamp: Date.now()
        });
      } else if (text && !isTombstoneText(text)) {
        postToContent("MESSAGES_CAPTURED", {
          messages: [
            {
              id: mid,
              messageId: mid,
              offlineThreadingId: otid,
              threadId,
              senderId,
              senderName: contact?.name || null,
              senderAvatar: contact?.avatarUrl || null,
              text: text.trim(),
              media: [],
              capturedAt: val.timestampMs || val.timestamp || Date.now(),
              source: "indexeddb"
            }
          ]
        });
      }
    } catch (_) {}
  }

  try {
    if (typeof IDBObjectStore !== "undefined" && IDBObjectStore.prototype) {
      for (const method of ["put", "add"]) {
        const orig = IDBObjectStore.prototype[method];
        if (typeof orig === "function") {
          IDBObjectStore.prototype[method] = function (value) {
            inspectIdbValue(value);
            return orig.apply(this, arguments);
          };
        }
      }
    }
  } catch (_) {}

  // --- 3c. requireLazy Hook for MWV2ChatUnsentMessage.react ---
  function tryHookRequireLazy() {
    if (typeof window.requireLazy !== "function") return;
    try {
      window.requireLazy(["MWV2ChatUnsentMessage.react"], (mod) => {
        if (!mod || typeof mod.MWV2ChatUnsentMessage !== "function" || mod.__murHooked) return;
        const orig = mod.MWV2ChatUnsentMessage;
        mod.__murHooked = true;
        mod.MWV2ChatUnsentMessage = function (props) {
          try {
            const msg = props?.message;
            if (state.enabled && msg && msg.messageId && msg.isUnsent) {
              postToContent("NETWORK_UNSENT", {
                messageId: msg.messageId,
                offlineThreadingId: msg.offlineThreadingId || null,
                threadId: msg.threadKey != null ? String(msg.threadKey) : getThreadIdFromUrl(),
                timestamp: Date.now()
              });
            }
          } catch (_) {}
          return orig.apply(this, arguments);
        };
      });
    } catch (_) {}
  }

  // --- 4. Helpers: Hashing, Thread & Tombstone Detection ---
  function isTombstoneText(str) {
    if (!str || typeof str !== "string") return false;
    const trimmed = str.trim();
    if (!trimmed || trimmed.length > 160) return false;
    return TOMBSTONE_RE_VI.test(trimmed) || TOMBSTONE_RE_EN.test(trimmed);
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function getThreadIdFromUrl() {
    try {
      const p = window.location.pathname || "";
      const e2eeMatch = p.match(/\/e2ee\/t\/([^/?#]+)/);
      if (e2eeMatch) return `e2ee:${e2eeMatch[1]}`;
      const tMatch = p.match(/\/t\/([^/?#]+)/);
      if (tMatch) return tMatch[1];
      const msgMatch = p.match(/\/messages\/([^/?#]+)/);
      if (msgMatch && msgMatch[1] !== "t") return msgMatch[1];
    } catch (_) {}
    return "unknown";
  }

  function getThreadNameFromDom() {
    try {
      const main = document.querySelector('[role="main"]') || document;
      const headerLink = main.querySelector('h1, h2, [role="banner"] a[role="link"] span, a[aria-current="page"] span');
      if (headerLink && headerLink.textContent) {
        const txt = headerLink.textContent.trim();
        if (txt && txt.length < 80) return txt;
      }
      const title = document.title || "";
      const cleaned = title.replace(/^\(\d+\)\s*/, "").replace(/\s*\|\s*(Messenger|Facebook).*$/i, "").trim();
      if (cleaned && !/^(Messenger|Facebook)$/i.test(cleaned)) return cleaned;
    } catch (_) {}
    return "";
  }

  // --- 5. React Fiber Metadata Extractor ---
  function getFiberFromElement(el) {
    if (!el || typeof el !== "object") return null;
    try {
      const keys = Object.keys(el);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")) {
          return el[k];
        }
      }
    } catch (_) {}
    return null;
  }

  function getReactPropsFromElement(el) {
    if (!el || typeof el !== "object") return null;
    try {
      const keys = Object.keys(el);
      for (let i = 0; i < keys.length; i++) {
        if (keys[i].startsWith("__reactProps$")) return el[keys[i]];
      }
    } catch (_) {}
    return null;
  }

  function looksLikeMessageId(val) {
    if (typeof val === "number" && Number.isFinite(val) && val > 1e11) return String(val);
    if (typeof val !== "string") return null;
    const s = val.trim();
    if (/^mid\.\$[A-Za-z0-9_:-]{4,}$/.test(s)) return s;
    if (/^m_[A-Za-z0-9_:-]{4,}$/.test(s)) return s;
    if (/^\d{12,24}$/.test(s)) return s;
    return null;
  }

  function extractFromPropsObject(props, meta) {
    if (!props || typeof props !== "object") return;
    const candidates = [props, props.message, props.msg, props.data, props.item];
    for (const obj of candidates) {
      if (!obj || typeof obj !== "object") continue;

      if (!meta.messageId) {
        const mid =
          looksLikeMessageId(obj.messageId) ||
          looksLikeMessageId(obj.id) ||
          looksLikeMessageId(obj.offlineThreadingId) ||
          looksLikeMessageId(obj.otid);
        if (mid) meta.messageId = mid;
      }

      if (!meta.offlineThreadingId) {
        const otid = obj.offlineThreadingId || obj.otid;
        if (typeof otid === "string" || typeof otid === "number") {
          meta.offlineThreadingId = String(otid);
        }
      }

      if (!meta.threadId) {
        const tid = obj.threadKey || obj.threadId || obj.chatKey;
        if (typeof tid === "string" && tid.length > 0) meta.threadId = tid;
        else if (typeof tid === "number" && Number.isFinite(tid)) meta.threadId = String(tid);
      }

      if (!meta.senderId) {
        const sid = obj.senderId || obj.author || obj.actorId;
        if (typeof sid === "string" || typeof sid === "number") meta.senderId = String(sid);
      }

      if (!meta.senderName) {
        const sname = obj.senderName || obj.authorName;
        if (typeof sname === "string" && sname.trim()) meta.senderName = sname.trim();
      }

      if (meta.isOutgoing === null) {
        if (obj.isOutgoing === true || obj.outgoing === true || obj.direction === "outgoing") {
          meta.isOutgoing = true;
        } else if (obj.isOutgoing === false || obj.outgoing === false || obj.direction === "incoming") {
          meta.isOutgoing = false;
        }
      }

      if (!meta.isUnsent) {
        if (
          obj.isUnsent === true ||
          obj.unsent === true ||
          (obj.unsentTimestampMs && Number(obj.unsentTimestampMs) > 0) ||
          (obj.tombstone && typeof obj.tombstone === "object")
        ) {
          meta.isUnsent = true;
        }
      }

      if (!meta.fiberText && !meta.isUnsent && typeof obj.text === "string" && obj.text.trim()) {
        if (!isTombstoneText(obj.text)) {
          meta.fiberText = obj.text.trim();
        }
      }
    }
  }

  function extractFiberMeta(rowEl) {
    const meta = {
      messageId: null,
      offlineThreadingId: null,
      threadId: null,
      senderId: null,
      senderName: null,
      senderAvatar: null,
      isOutgoing: null,
      isUnsent: false,
      fiberText: null
    };

    const directProps = getReactPropsFromElement(rowEl);
    if (directProps) extractFromPropsObject(directProps, meta);

    let fiber = getFiberFromElement(rowEl);
    if (!fiber && rowEl.querySelector) {
      const inner = rowEl.querySelector('[data-scope="messages_table"], [dir="auto"], div');
      if (inner) fiber = getFiberFromElement(inner);
    }

    let steps = 0;
    while (fiber && steps < 35) {
      if (!meta.messageId && fiber.key) {
        const keyMid = looksLikeMessageId(String(fiber.key));
        if (keyMid) meta.messageId = keyMid;
      }

      const typeName =
        (fiber.type && (fiber.type.displayName || fiber.type.name)) || "";
      if (typeof typeName === "string" && /Tombstone|UnsentMessage|RemovedMessage/i.test(typeName)) {
        meta.isUnsent = true;
      }

      if (fiber.memoizedProps) extractFromPropsObject(fiber.memoizedProps, meta);
      if (fiber.pendingProps) extractFromPropsObject(fiber.pendingProps, meta);

      fiber = fiber.return;
      steps++;
    }

    if (meta.senderId && contactsById.has(meta.senderId)) {
      const contact = contactsById.get(meta.senderId);
      if (!meta.senderName) meta.senderName = contact.name;
      if (!meta.senderAvatar && contact.avatarUrl) meta.senderAvatar = contact.avatarUrl;
    }

    if (!meta.threadId) meta.threadId = getThreadIdFromUrl();
    return meta;
  }

  // --- 6. DOM Content Extractor ---
  function isIgnoredElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hasAttribute && el.hasAttribute("data-mur-injected")) return true;
    const role = el.getAttribute ? el.getAttribute("role") : null;
    if (role === "toolbar") return true;
    if (role === "button") {
      const label = (el.getAttribute("aria-label") || "").toLowerCase();
      if (label.includes("cảm xúc") || label.includes("reaction") || label.includes("trả lời") || label.includes("reply")) {
        return true;
      }
    }
    return false;
  }

  function collectCleanText(rootEl) {
    const parts = [];
    const seen = new Set();

    function walk(node) {
      if (!node) return;
      if (node.nodeType === 1) {
        if (isIgnoredElement(node)) return;
        const tag = (node.tagName || "").toUpperCase();
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "SVG") return;
      }
      if (node.nodeType === 3) {
        const val = (node.nodeValue || "").trim();
        if (val && !STATUS_TEXT_RE.test(val) && !seen.has(val)) {
          seen.add(val);
          parts.push(val);
        }
        return;
      }
      const children = node.childNodes || [];
      for (let i = 0; i < children.length; i++) {
        walk(children[i]);
      }
    }

    if (rootEl.querySelectorAll) {
      const dirNodes = rootEl.querySelectorAll('[dir="auto"]');
      if (dirNodes.length > 0) {
        for (let i = 0; i < dirNodes.length; i++) {
          const dn = dirNodes[i];
          if (dn.closest && dn.closest("[data-mur-injected]")) continue;
          walk(dn);
        }
        if (parts.length > 0) return parts.join("\n").trim();
      }
    }

    walk(rootEl);
    return parts.join("\n").trim();
  }

  function isAvatarOrEmojiImg(img) {
    try {
      const src = img.currentSrc || img.src || "";
      if (!src) return true;
      if (src.includes("/images/emoji.php") || src.includes("static.xx.fbcdn.net/images/emoji")) {
        return true;
      }
      const alt = (img.getAttribute("alt") || "").toLowerCase();
      if (alt.includes("avatar") || alt.includes("ảnh đại diện")) return true;
      const w = Number(img.getAttribute("width") || img.width || 0);
      const h = Number(img.getAttribute("height") || img.height || 0);
      if (w > 0 && h > 0 && w <= 32 && h <= 32) return true;
    } catch (_) {}
    return false;
  }

  function extractDomContent(rowEl) {
    const text = collectCleanText(rowEl);
    const media = [];
    const seenUrls = new Set();
    let senderAvatar = null;

    if (rowEl.querySelectorAll) {
      const imgs = rowEl.querySelectorAll("img");
      for (let i = 0; i < imgs.length; i++) {
        const img = imgs[i];
        if (img.closest && img.closest("[data-mur-injected]")) continue;
        const url = img.currentSrc || img.src;
        if (!url) continue;

        if (isAvatarOrEmojiImg(img)) {
          if (!senderAvatar && !url.includes("emoji")) senderAvatar = url;
          continue;
        }
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);

        const alt = (img.getAttribute("alt") || "").toLowerCase();
        const isSticker =
          alt.includes("sticker") ||
          alt.includes("nhãn dán") ||
          url.includes("sticker");
        const cached = blobCache.get(url);
        media.push({
          type: isSticker ? "sticker" : "image",
          url,
          dataUrl: cached?.dataUrl || null,
          mimeType: cached?.mimeType || null,
          label: img.getAttribute("alt") || null
        });
      }

      const audios = rowEl.querySelectorAll("audio");
      for (let i = 0; i < audios.length; i++) {
        const aud = audios[i];
        if (aud.closest && aud.closest("[data-mur-injected]")) continue;
        const url = aud.currentSrc || aud.src || mediaElementUrls.get(aud);
        if (!url || seenUrls.has(url)) continue;
        seenUrls.add(url);
        const cached = blobCache.get(url);
        media.push({
          type: "audio",
          url,
          dataUrl: cached?.dataUrl || null,
          mimeType: cached?.mimeType || "audio/mp4",
          label: "Tin nhắn thoại"
        });
      }

      const videos = rowEl.querySelectorAll("video");
      for (let i = 0; i < videos.length; i++) {
        const vid = videos[i];
        if (vid.closest && vid.closest("[data-mur-injected]")) continue;
        const url = vid.currentSrc || vid.src || mediaElementUrls.get(vid);
        if (!url || seenUrls.has(url)) continue;
        seenUrls.add(url);
        const cached = blobCache.get(url);
        media.push({
          type: "video",
          url,
          dataUrl: cached?.dataUrl || null,
          mimeType: cached?.mimeType || "video/mp4",
          label: "Video"
        });
      }

      const links = rowEl.querySelectorAll('a[href^="http"]');
      for (let i = 0; i < links.length; i++) {
        const a = links[i];
        if (a.closest && a.closest("[data-mur-injected]")) continue;
        const href = unwrapFacebookLink(a.href);
        if (!href || seenUrls.has(href)) continue;
        if (href.includes("facebook.com/profile") || href.includes("facebook.com/messages") || href.includes("messenger.com/t/")) continue;
        seenUrls.add(href);
        media.push({
          type: "link",
          url: href,
          dataUrl: null,
          mimeType: null,
          label: (a.textContent || "").trim() || href
        });
      }
    }

    let senderName = "";
    let isOutgoing = null;
    if (rowEl.querySelector) {
      const heading = rowEl.querySelector("h4, h5, [role=\"heading\"]");
      const headingTxt = heading && heading.textContent ? heading.textContent.trim() : "";
      if (headingTxt && headingTxt.length < 60 && !isTombstoneText(headingTxt)) {
        if (/^(bạn đã gửi|you sent)$/i.test(headingTxt)) {
          isOutgoing = true;
          senderName = "Bạn";
        } else if (headingTxt !== text) {
          senderName = headingTxt;
        }
      }
    }

    return { text, media, senderName, senderAvatar, isOutgoing };
  }

  // --- 7. Live Row Tracking, Unmount Rescue & MutationObserver ---
  const rowWeakMap = new WeakMap();
  const recentlyUnmounted = [];
  let domUidCounter = 1;

  function pruneUnmounted() {
    const cutoff = Date.now() - 8000;
    while (recentlyUnmounted.length > 0 && recentlyUnmounted[0].ts < cutoff) {
      recentlyUnmounted.shift();
    }
    while (recentlyUnmounted.length > 50) {
      recentlyUnmounted.shift();
    }
  }

  function getRowAnchor(rowEl) {
    if (!rowEl) return null;
    const id = rowEl.getAttribute ? rowEl.getAttribute("data-mur-id") : null;
    if (id) return id;
    const snap = rowWeakMap.get(rowEl);
    if (snap && snap.id) return snap.id;
    const txt = (rowEl.textContent || "").trim();
    if (txt && !isTombstoneText(txt)) {
      return `txt:${hashString(txt.slice(0, 80))}`;
    }
    return null;
  }

  function getNeighborAnchors(rowEl) {
    let prevAnchor = null;
    let nextAnchor = null;
    try {
      let prev = rowEl.previousElementSibling;
      while (prev && !(prev.getAttribute && prev.getAttribute("role") === "row")) {
        prev = prev.previousElementSibling;
      }
      if (prev) prevAnchor = getRowAnchor(prev);

      let next = rowEl.nextElementSibling;
      while (next && !(next.getAttribute && next.getAttribute("role") === "row")) {
        next = next.nextElementSibling;
      }
      if (next) nextAnchor = getRowAnchor(next);
    } catch (_) {}
    return { prevAnchor, nextAnchor };
  }

  function buildSnapshotFromRow(rowEl) {
    const fiber = extractFiberMeta(rowEl);
    const dom = extractDomContent(rowEl);

    const text = fiber.fiberText || dom.text || "";
    const isTombstone = fiber.isUnsent || isTombstoneText(text) || isTombstoneText(rowEl.textContent || "");
    const threadId = fiber.threadId || getThreadIdFromUrl();
    const isOutgoing =
      fiber.isOutgoing !== null
        ? fiber.isOutgoing
        : dom.isOutgoing !== null
        ? dom.isOutgoing
        : false;
    const senderName = fiber.senderName || dom.senderName || (isOutgoing ? "Bạn" : "");
    const senderAvatar = fiber.senderAvatar || dom.senderAvatar || null;
    const { prevAnchor, nextAnchor } = getNeighborAnchors(rowEl);

    if (isTombstone) {
      return {
        isTombstone: true,
        messageId: fiber.messageId || null,
        offlineThreadingId: fiber.offlineThreadingId || null,
        threadId,
        senderName,
        isOutgoing,
        prevAnchor,
        nextAnchor
      };
    }

    if (!text && dom.media.length === 0) {
      return null;
    }

    const existingId = rowEl.getAttribute ? rowEl.getAttribute("data-mur-id") : null;
    const mediaKey = dom.media.map((m) => m.url).join("|");
    const id =
      fiber.messageId ||
      existingId ||
      `dom_${threadId}_${hashString(`${senderName}|${isOutgoing}|${text}|${mediaKey}|${prevAnchor || ""}`)}`;

    return {
      isTombstone: false,
      id,
      messageId: fiber.messageId || null,
      offlineThreadingId: fiber.offlineThreadingId || null,
      threadId,
      threadName: getThreadNameFromDom(),
      senderId: fiber.senderId || null,
      senderName,
      senderAvatar,
      isOutgoing,
      text,
      media: dom.media,
      prevAnchor,
      nextAnchor,
      capturedAt: Date.now(),
      source: fiber.messageId ? "dom+fiber" : "dom"
    };
  }

  function findUnmountedMatch(rowEl, tombMeta) {
    pruneUnmounted();
    for (let i = recentlyUnmounted.length - 1; i >= 0; i--) {
      const item = recentlyUnmounted[i];
      if (tombMeta.messageId && item.snapshot.messageId === tombMeta.messageId) {
        return item.snapshot;
      }
      if (tombMeta.offlineThreadingId && item.snapshot.offlineThreadingId === tombMeta.offlineThreadingId) {
        return item.snapshot;
      }
      if (item.parentEl && rowEl.parentElement && item.parentEl === rowEl.parentElement) {
        if (
          (tombMeta.prevAnchor && item.prevAnchor === tombMeta.prevAnchor) ||
          (tombMeta.nextAnchor && item.nextAnchor === tombMeta.nextAnchor)
        ) {
          return item.snapshot;
        }
      }
    }
    return null;
  }

  const pendingRows = new Set();
  let scanTimer = null;

  function queueRowScan(rowEl) {
    if (!state.enabled || !rowEl) return;
    pendingRows.add(rowEl);
    if (!scanTimer) {
      scanTimer = setTimeout(flushPendingRows, 120);
    }
  }

  function ensureBlobMediaEnriched(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.media)) return;
    for (const m of snapshot.media) {
      if (m.url && m.url.startsWith("blob:") && !m.dataUrl) {
        resolveBlobDataUrl(m.url).then((dataUrl) => {
          if (dataUrl) {
            m.dataUrl = dataUrl;
            postToContent("MESSAGES_CAPTURED", { messages: [snapshot] });
          }
        });
      }
    }
  }

  function flushPendingRows() {
    scanTimer = null;
    if (!state.enabled) {
      pendingRows.clear();
      return;
    }

    const batch = [];
    for (const rowEl of pendingRows) {
      try {
        if (!rowEl || rowEl.isConnected === false) continue;
        const result = buildSnapshotFromRow(rowEl);
        if (!result) continue;

        if (!result.isTombstone) {
          if (rowEl.setAttribute) rowEl.setAttribute("data-mur-id", result.id);
          rowWeakMap.set(rowEl, result);
          ensureBlobMediaEnriched(result);
          batch.push(result);
        } else {
          const weakSnap = rowWeakMap.get(rowEl);
          const unmountedSnap = findUnmountedMatch(rowEl, result);
          const inlineSnapshot = weakSnap || unmountedSnap || null;
          const candidateId =
            result.messageId ||
            (rowEl.getAttribute && rowEl.getAttribute("data-mur-id")) ||
            inlineSnapshot?.id ||
            null;

          let domUid = rowEl.getAttribute ? rowEl.getAttribute("data-mur-dom-uid") : null;
          if (!domUid) {
            domUid = `mur_${domUidCounter++}`;
            if (rowEl.setAttribute) rowEl.setAttribute("data-mur-dom-uid", domUid);
          }
          if (rowEl.setAttribute) {
            rowEl.setAttribute("data-mur-tombstone", candidateId || "unknown");
          }

          postToContent("TOMBSTONE_DETECTED", {
            domUid,
            query: {
              id: candidateId,
              offlineThreadingId: result.offlineThreadingId || inlineSnapshot?.offlineThreadingId || null,
              threadId: result.threadId,
              senderName: result.senderName,
              isOutgoing: result.isOutgoing,
              prevAnchor: result.prevAnchor,
              nextAnchor: result.nextAnchor,
              inlineSnapshot
            }
          });
        }
      } catch (_) {}
    }

    pendingRows.clear();
    if (batch.length > 0) {
      postToContent("MESSAGES_CAPTURED", { messages: batch });
    }
  }

  function scanAllVisibleRows() {
    if (!state.enabled || !document.querySelectorAll) return;
    const rows = document.querySelectorAll('[role="row"]');
    for (let i = 0; i < rows.length; i++) {
      queueRowScan(rows[i]);
    }
  }

  function handleRemovedNode(node, targetParent) {
    if (!node || node.nodeType !== 1) return;
    if (node.getAttribute && node.getAttribute("data-mur-injected")) return;

    const row =
      node.getAttribute && node.getAttribute("role") === "row"
        ? node
        : targetParent && targetParent.closest
        ? targetParent.closest('[role="row"]')
        : null;

    if (row) {
      const snap = rowWeakMap.get(row) || buildSnapshotFromRow(row);
      if (snap && !snap.isTombstone) {
        pruneUnmounted();
        recentlyUnmounted.push({
          id: snap.id,
          snapshot: snap,
          parentEl: row.parentElement || targetParent,
          prevAnchor: snap.prevAnchor,
          nextAnchor: snap.nextAnchor,
          ts: Date.now()
        });
      }
    }
  }

  function startObserver() {
    const rootTarget = document.body || document.documentElement;
    if (!rootTarget || typeof MutationObserver === "undefined") return;

    const observer = new MutationObserver((mutations) => {
      if (!state.enabled) return;
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (m.target && m.target.closest && m.target.closest("[data-mur-injected]")) {
          continue;
        }
        if (m.removedNodes && m.removedNodes.length > 0) {
          for (let j = 0; j < m.removedNodes.length; j++) {
            handleRemovedNode(m.removedNodes[j], m.target);
          }
        }
        if (m.addedNodes && m.addedNodes.length > 0) {
          for (let j = 0; j < m.addedNodes.length; j++) {
            const added = m.addedNodes[j];
            if (added.nodeType !== 1) continue;
            if (added.getAttribute && added.getAttribute("data-mur-injected")) continue;
            if (added.getAttribute && added.getAttribute("role") === "row") {
              queueRowScan(added);
            } else {
              const parentRow = added.closest ? added.closest('[role="row"]') : null;
              if (parentRow) queueRowScan(parentRow);
              if (added.querySelectorAll) {
                const subRows = added.querySelectorAll('[role="row"]');
                for (let k = 0; k < subRows.length; k++) queueRowScan(subRows[k]);
              }
            }
          }
        } else if (m.type === "characterData" && m.target && m.target.parentElement) {
          const parentRow = m.target.parentElement.closest
            ? m.target.parentElement.closest('[role="row"]')
            : null;
          if (parentRow) queueRowScan(parentRow);
        }
      }
    });

    observer.observe(rootTarget, {
      childList: true,
      subtree: true,
      characterData: true
    });

    scanAllVisibleRows();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      tryHookRequireLazy();
      startObserver();
    }, { once: true });
  } else {
    tryHookRequireLazy();
    startObserver();
  }
  window.addEventListener("load", tryHookRequireLazy);

  // Expose internal test hooks
  window.__MUR_TEST_API__ = {
    processLightspeedPayload,
    tryParseLightspeedPayload,
    unwrapFacebookLink,
    extractFiberMeta,
    contactsById,
    blobCache
  };
})();
