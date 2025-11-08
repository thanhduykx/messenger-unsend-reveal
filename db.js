// Copyright (c) Thanh Duy-Steve Author (@thanhduykx) - original contributions. https://github.com/thanhduykx
(function (root) {
  "use strict";

  const DB_NAME = "mur_db";
  const DB_VERSION = 1;
  const STORE_NAME = "messages";

  const TOMBSTONE_RE_VI =
    /(đã thu hồi một tin nhắn|bạn đã thu hồi một tin nhắn|đã gỡ một tin nhắn|bạn đã gỡ một tin nhắn|tin nhắn đã bị thu hồi|tin nhắn đã bị gỡ|tin nhắn này đã bị gỡ)/i;
  const TOMBSTONE_RE_EN =
    /(unsent a message|you unsent a message|removed a message|you removed a message|this message was removed|message unsent|message removed)/i;

  function isTombstoneText(str) {
    if (!str || typeof str !== "string") return false;
    const trimmed = str.trim();
    if (!trimmed || trimmed.length > 160) return false;
    return TOMBSTONE_RE_VI.test(trimmed) || TOMBSTONE_RE_EN.test(trimmed);
  }

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const idb = root.indexedDB || (typeof indexedDB !== "undefined" ? indexedDB : null);
      if (!idb) {
        reject(new Error("IndexedDB is not available"));
        return;
      }
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
          store.createIndex("by_thread", "threadId", { unique: false });
          store.createIndex("by_deleted", "deletedInt", { unique: false });
          store.createIndex("by_updated", "updatedAt", { unique: false });
          store.createIndex("by_otid", "offlineThreadingId", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error("Failed to open IndexedDB"));
      };
    });
    return dbPromise;
  }

  function reqToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
    });
  }

  function hasContent(rec) {
    if (!rec) return false;
    const hasText = typeof rec.text === "string" && rec.text.trim().length > 0 && !isTombstoneText(rec.text);
    const hasMedia = Array.isArray(rec.media) && rec.media.length > 0;
    return hasText || hasMedia;
  }

  function mergeMediaLists(existingMedia = [], incomingMedia = []) {
    const result = [];
    const byKey = new Map();

    const addOrEnrich = (item) => {
      if (!item || (!item.url && !item.dataUrl)) return;
      const key = item.url || item.dataUrl;
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.dataUrl && item.dataUrl) existing.dataUrl = item.dataUrl;
        if (!existing.mimeType && item.mimeType) existing.mimeType = item.mimeType;
        if (!existing.label && item.label) existing.label = item.label;
        return;
      }
      if (item.dataUrl) {
        for (const entry of result) {
          if (entry.dataUrl && entry.dataUrl === item.dataUrl) {
            return;
          }
        }
      }
      const copy = {
        type: item.type || "image",
        url: item.url || item.dataUrl,
        dataUrl: item.dataUrl || null,
        mimeType: item.mimeType || null,
        label: item.label || null
      };
      byKey.set(key, copy);
      result.push(copy);
    };

    for (const m of existingMedia) addOrEnrich(m);
    for (const m of incomingMedia) addOrEnrich(m);
    return result;
  }

  function normalizeIncomingRecord(incoming, existing) {
    const now = Date.now();
    const base = existing ? { ...existing } : {
      id: incoming.id,
      messageId: incoming.messageId || null,
      offlineThreadingId: incoming.offlineThreadingId || null,
      threadId: incoming.threadId || "unknown",
      threadName: incoming.threadName || "",
      senderId: incoming.senderId || null,
      senderName: incoming.senderName || (incoming.isOutgoing ? "Bạn" : ""),
      senderAvatar: incoming.senderAvatar || null,
      isOutgoing: Boolean(incoming.isOutgoing),
      text: "",
      editHistory: [],
      media: [],
      replyTo: incoming.replyTo || null,
      prevAnchor: incoming.prevAnchor || null,
      nextAnchor: incoming.nextAnchor || null,
      capturedAt: incoming.capturedAt || now,
      updatedAt: now,
      deleted: false,
      deletedInt: 0,
      deletedAt: null,
      source: incoming.source || "dom+fiber"
    };

    if (incoming.messageId && !base.messageId) base.messageId = incoming.messageId;
    if (incoming.offlineThreadingId && !base.offlineThreadingId) {
      base.offlineThreadingId = incoming.offlineThreadingId;
    }
    if (incoming.threadId && incoming.threadId !== "unknown") base.threadId = incoming.threadId;
    if (incoming.threadName) base.threadName = incoming.threadName;
    if (incoming.senderId && !base.senderId) base.senderId = incoming.senderId;
    if (
      incoming.senderName &&
      (!base.senderName || base.senderName === "Người dùng" || base.senderName === "Người dùng Facebook")
    ) {
      base.senderName = incoming.senderName;
    }
    if (incoming.senderAvatar && !base.senderAvatar) base.senderAvatar = incoming.senderAvatar;
    if (typeof incoming.isOutgoing === "boolean" && !existing) {
      base.isOutgoing = incoming.isOutgoing;
    }
    if (incoming.replyTo && !base.replyTo) base.replyTo = incoming.replyTo;
    if (incoming.prevAnchor) base.prevAnchor = incoming.prevAnchor;
    if (incoming.nextAnchor) base.nextAnchor = incoming.nextAnchor;
    if (incoming.source) base.source = incoming.source;

    // Never overwrite non-empty text with empty or tombstone text
    const cleanIncomingText =
      typeof incoming.text === "string" && !isTombstoneText(incoming.text)
        ? incoming.text.trim()
        : "";

    if (cleanIncomingText) {
      if (base.text && base.text !== cleanIncomingText) {
        const history = Array.isArray(base.editHistory) ? [...base.editHistory] : [];
        const lastEdit = history[history.length - 1];
        if (!lastEdit || lastEdit.text !== base.text) {
          history.push({ text: base.text, timestamp: base.updatedAt || now });
          if (history.length > 10) history.shift();
        }
        base.editHistory = history;
        base.text = cleanIncomingText;
      } else if (!base.text) {
        base.text = cleanIncomingText;
      }
    }

    if (Array.isArray(incoming.media) && incoming.media.length > 0) {
      base.media = mergeMediaLists(base.media, incoming.media);
    }

    if (incoming.deleted) {
      base.deleted = true;
      base.deletedInt = 1;
      base.deletedAt = base.deletedAt || incoming.deletedAt || now;
    }

    base.updatedAt = now;
    return base;
  }

  async function upsertMessage(incoming) {
    if (!incoming || !incoming.id) return null;
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = txDone(tx);
    const store = tx.objectStore(STORE_NAME);
    const existing = await reqToPromise(store.get(incoming.id));
    const merged = normalizeIncomingRecord(incoming, existing);
    store.put(merged);
    await done;
    return merged;
  }

  async function upsertMessagesBatch(list) {
    if (!Array.isArray(list) || list.length === 0) return [];
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = txDone(tx);
    const store = tx.objectStore(STORE_NAME);
    const results = [];
    for (const incoming of list) {
      if (!incoming || !incoming.id) continue;
      const existing = await reqToPromise(store.get(incoming.id));
      const merged = normalizeIncomingRecord(incoming, existing);
      store.put(merged);
      results.push(merged);
    }
    await done;
    return results;
  }

  function scoreAnchorCandidate(candidate, query) {
    if (!hasContent(candidate)) return -1;
    let score = 0;

    if (query.prevAnchor && candidate.prevAnchor && query.prevAnchor === candidate.prevAnchor) {
      score += 5;
    }
    if (query.nextAnchor && candidate.nextAnchor && query.nextAnchor === candidate.nextAnchor) {
      score += 5;
    }
    if (score === 0) return -1;

    if (typeof query.isOutgoing === "boolean" && candidate.isOutgoing === query.isOutgoing) {
      score += 2;
    }
    if (query.senderName && candidate.senderName && query.senderName === candidate.senderName) {
      score += 2;
    }
    if (candidate.deleted) {
      score -= 1;
    }
    return score;
  }

  async function findCandidateInStore(store, query) {
    // Tier 1: Direct ID lookup
    if (query.id) {
      const direct = await reqToPromise(store.get(query.id));
      if (hasContent(direct)) {
        return direct;
      }
    }

    // Tier 2: Offline Threading ID (OTID) lookup
    if (query.offlineThreadingId && store.index) {
      try {
        const otidIdx = store.index("by_otid");
        const otidMatches = await reqToPromise(otidIdx.getAll(query.offlineThreadingId));
        for (const rec of otidMatches) {
          if (hasContent(rec)) return rec;
        }
      } catch (_) {}
    }

    // Tier 3: Thread + neighbor anchor fallback
    if (query.threadId) {
      const index = store.index("by_thread");
      const threadRecords = await reqToPromise(index.getAll(query.threadId));
      let best = null;
      let bestScore = -1;
      for (const rec of threadRecords) {
        const s = scoreAnchorCandidate(rec, query);
        if (s > bestScore || (s === bestScore && best && rec.updatedAt > best.updatedAt)) {
          best = rec;
          bestScore = s;
        }
      }
      if (best) return best;
    }

    return null;
  }

  async function markMessageDeleted(query) {
    if (!query) return { matched: false, record: null, newlyDeleted: false };
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = txDone(tx);
    const store = tx.objectStore(STORE_NAME);

    if (query.inlineSnapshot && hasContent(query.inlineSnapshot)) {
      const snapId = query.id || query.inlineSnapshot.id;
      if (snapId) {
        const existing = await reqToPromise(store.get(snapId));
        const merged = normalizeIncomingRecord({ ...query.inlineSnapshot, id: snapId }, existing);
        const wasDeleted = Boolean(merged.deleted);
        merged.deleted = true;
        merged.deletedInt = 1;
        merged.deletedAt = merged.deletedAt || Date.now();
        merged.updatedAt = Date.now();
        store.put(merged);
        await done;
        return { matched: true, record: merged, newlyDeleted: !wasDeleted };
      }
    }

    const candidate = await findCandidateInStore(store, query);
    if (!candidate) {
      await done;
      return { matched: false, record: null, newlyDeleted: false };
    }

    const wasDeleted = Boolean(candidate.deleted);
    candidate.deleted = true;
    candidate.deletedInt = 1;
    candidate.deletedAt = candidate.deletedAt || Date.now();
    candidate.updatedAt = Date.now();
    store.put(candidate);
    await done;
    return { matched: true, record: candidate, newlyDeleted: !wasDeleted };
  }

  async function lookupMessage(query) {
    if (!query) return null;
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readonly");
    const done = txDone(tx);
    const store = tx.objectStore(STORE_NAME);
    const found = await findCandidateInStore(store, query);
    await done;
    return found;
  }

  function matchesMediaFilter(rec, mediaType) {
    if (!mediaType || mediaType === "all") return true;
    const media = Array.isArray(rec.media) ? rec.media : [];
    if (mediaType === "text") {
      return Boolean(rec.text && rec.text.trim()) && media.length === 0;
    }
    if (mediaType === "image") {
      return media.some((m) => m.type === "image" || m.type === "sticker" || m.type === "gif");
    }
    if (mediaType === "audio") {
      return media.some((m) => m.type === "audio");
    }
    return media.some((m) => m.type === mediaType);
  }

  async function listMessages({ onlyDeleted = false, search = "", mediaType = "all", limit = 200, offset = 0 } = {}) {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readonly");
    const done = txDone(tx);
    const store = tx.objectStore(STORE_NAME);
    let rows;
    if (onlyDeleted) {
      rows = await reqToPromise(store.index("by_deleted").getAll(1));
    } else {
      rows = await reqToPromise(store.getAll());
    }
    await done;

    const q = (search || "").trim().toLowerCase();
    const filtered = rows.filter((rec) => {
      if (!hasContent(rec)) return false;
      if (!matchesMediaFilter(rec, mediaType)) return false;
      if (!q) return true;
      const haystack = [
        rec.text || "",
        rec.senderName || "",
        rec.threadName || "",
        rec.replyTo || ""
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });

    filtered.sort((a, b) => {
      const ta = onlyDeleted ? a.deletedAt || a.updatedAt : a.updatedAt;
      const tb = onlyDeleted ? b.deletedAt || b.updatedAt : b.updatedAt;
      return tb - ta;
    });

    const total = filtered.length;
    const items = filtered.slice(offset, offset + limit);
    return { items, total };
  }

  async function getStats() {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readonly");
    const done = txDone(tx);
    const store = tx.objectStore(STORE_NAME);
    const all = await reqToPromise(store.getAll());
    await done;

    let totalDeleted = 0;
    let approxBytes = 0;
    for (const r of all) {
      if (r.deletedInt === 1 || r.deleted) totalDeleted++;
      try {
        approxBytes += JSON.stringify(r).length * 2;
      } catch (_) {}
    }

    return {
      totalCached: all.length,
      totalDeleted,
      approxBytes
    };
  }

  async function pruneOldMessages(maxCount = 5000) {
    if (!maxCount || maxCount < 100) maxCount = 5000;
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = txDone(tx);
    const store = tx.objectStore(STORE_NAME);
    const all = await reqToPromise(store.getAll());

    if (all.length <= maxCount) {
      await done;
      return 0;
    }

    const toRemove = all.length - maxCount;
    const nonDeleted = all
      .filter((r) => !r.deleted && r.deletedInt !== 1)
      .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
    const deleted = all
      .filter((r) => r.deleted || r.deletedInt === 1)
      .sort((a, b) => (a.deletedAt || a.updatedAt || 0) - (b.deletedAt || b.updatedAt || 0));

    const queue = nonDeleted.concat(deleted);
    let removed = 0;
    for (let i = 0; i < Math.min(toRemove, queue.length); i++) {
      store.delete(queue[i].id);
      removed++;
    }
    await done;
    return removed;
  }

  async function deleteRecord(id) {
    if (!id) return false;
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = txDone(tx);
    tx.objectStore(STORE_NAME).delete(id);
    await done;
    return true;
  }

  async function clearAll() {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = txDone(tx);
    tx.objectStore(STORE_NAME).clear();
    await done;
    return true;
  }

  async function exportAll() {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readonly");
    const done = txDone(tx);
    const all = await reqToPromise(tx.objectStore(STORE_NAME).getAll());
    await done;
    return all;
  }

  async function importAll(records) {
    if (!Array.isArray(records)) return 0;
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = txDone(tx);
    const store = tx.objectStore(STORE_NAME);
    let count = 0;
    for (const rec of records) {
      if (!rec || !rec.id) continue;
      const existing = await reqToPromise(store.get(rec.id));
      const merged = normalizeIncomingRecord(rec, existing);
      if (rec.deleted) {
        merged.deleted = true;
        merged.deletedInt = 1;
        merged.deletedAt = rec.deletedAt || merged.deletedAt || Date.now();
      }
      store.put(merged);
      count++;
    }
    await done;
    return count;
  }

  const api = {
    DB_NAME,
    DB_VERSION,
    STORE_NAME,
    isTombstoneText,
    openDB,
    upsertMessage,
    upsertMessagesBatch,
    markMessageDeleted,
    lookupMessage,
    listMessages,
    getStats,
    pruneOldMessages,
    deleteRecord,
    clearAll,
    exportAll,
    importAll
  };

  root.MUR_DB = api;
  root.RVDFBM_DB = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis);
