// Copyright (c) Thanh Duy-Steve Author (@thanhduykx) - original contributions. https://github.com/thanhduykx
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");

// --- Minimal In-Memory IndexedDB Mock ---
function createMockIndexedDB() {
  const databases = new Map();

  function makeReq(executor) {
    const req = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null
    };
    setImmediate(() => executor(req));
    return req;
  }

  return {
    open(name, version) {
      return makeReq((req) => {
        let db = databases.get(name);
        const needsUpgrade = !db;
        if (!db) {
          const stores = new Map();
          db = {
            name,
            version,
            objectStoreNames: {
              contains: (s) => stores.has(s)
            },
            createObjectStore(storeName, opts) {
              const map = new Map();
              const indexes = new Map();
              const storeDef = {
                keyPath: opts.keyPath,
                map,
                indexes,
                createIndex(idxName, keyPath) {
                  indexes.set(idxName, keyPath);
                }
              };
              stores.set(storeName, storeDef);
              return storeDef;
            },
            transaction(storeName) {
              const tx = { oncomplete: null, onerror: null, onabort: null };
              let pending = 0;
              const finishCheck = () => {
                if (pending === 0 && tx.oncomplete) {
                  setImmediate(() => tx.oncomplete && tx.oncomplete());
                }
              };
              const sDef = stores.get(storeName);
              const wrapAsync = (fn) => {
                pending++;
                return makeReq((r) => {
                  try {
                    r.result = fn();
                    if (r.onsuccess) r.onsuccess({ target: r });
                  } catch (e) {
                    r.error = e;
                    if (r.onerror) r.onerror({ target: r });
                  } finally {
                    pending--;
                    finishCheck();
                  }
                });
              };

              tx.objectStore = () => ({
                get: (key) => wrapAsync(() => sDef.map.get(key)),
                getAll: () => wrapAsync(() => Array.from(sDef.map.values())),
                put: (val) =>
                  wrapAsync(() => {
                    sDef.map.set(val[sDef.keyPath], JSON.parse(JSON.stringify(val)));
                    return val[sDef.keyPath];
                  }),
                delete: (key) => wrapAsync(() => sDef.map.delete(key)),
                clear: () => wrapAsync(() => sDef.map.clear()),
                index: (idxName) => {
                  const keyPath = sDef.indexes.get(idxName);
                  return {
                    getAll: (filterVal) =>
                      wrapAsync(() => {
                        const all = Array.from(sDef.map.values());
                        if (filterVal === undefined) return all;
                        return all.filter((item) => item[keyPath] === filterVal);
                      })
                  };
                }
              });

              setImmediate(finishCheck);
              return tx;
            }
          };
          databases.set(name, db);
        }

        req.result = db;
        if (needsUpgrade && req.onupgradeneeded) {
          req.onupgradeneeded({ target: { result: db } });
        }
        if (req.onsuccess) req.onsuccess({ target: req });
      });
    }
  };
}

// --- Minimal DOM & Browser Mock for interceptor.js + content.js ---
class MockElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.nodeType = 1;
    this.attributes = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this.style = {};
    this.className = "";
    this.classList = {
      add: (...cls) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        cls.forEach((c) => set.add(c));
        this.className = Array.from(set).join(" ");
      },
      remove: (...cls) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        cls.forEach((c) => set.delete(c));
        this.className = Array.from(set).join(" ");
      },
      contains: (c) => this.className.split(/\s+/).includes(c)
    };
    this.listeners = new Map();
    this._textContent = "";
    this.isConnected = true;
    this.src = "";
    this.currentSrc = "";
    this.href = "";
  }

  get parentElement() {
    return this.parentNode;
  }

  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }

  get previousElementSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    const idx = siblings.indexOf(this);
    return idx > 0 ? siblings[idx - 1] : null;
  }

  get nextElementSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    const idx = siblings.indexOf(this);
    return idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1] : null;
  }

  setAttribute(k, v) {
    this.attributes.set(k, String(v));
  }

  getAttribute(k) {
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }

  hasAttribute(k) {
    return this.attributes.has(k);
  }

  appendChild(node) {
    if (node.parentNode) {
      node.parentNode.removeChild(node);
    }
    node.parentNode = this;
    this.childNodes.push(node);
    this.ownerDocument._notifyMutation({
      type: "childList",
      target: this,
      addedNodes: [node],
      removedNodes: []
    });
    return node;
  }

  removeChild(node) {
    const idx = this.childNodes.indexOf(node);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      node.parentNode = null;
      this.ownerDocument._notifyMutation({
        type: "childList",
        target: this,
        addedNodes: [],
        removedNodes: [node]
      });
    }
    return node;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  get textContent() {
    if (this.childNodes.length === 0) return this._textContent;
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val) {
    const removed = [...this.childNodes];
    this.childNodes = [];
    if (removed.length > 0) {
      this.ownerDocument._notifyMutation({
        type: "childList",
        target: this,
        addedNodes: [],
        removedNodes: removed
      });
    }
    this._textContent = String(val || "");
    if (this._textContent) {
      const txtNode = new MockTextNode(this._textContent, this.ownerDocument);
      txtNode.parentNode = this;
      this.childNodes.push(txtNode);
      this.ownerDocument._notifyMutation({
        type: "childList",
        target: this,
        addedNodes: [txtNode],
        removedNodes: []
      });
    }
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  matchesSelector(sel) {
    const parts = sel.split(",").map((s) => s.trim());
    return parts.some((p) => {
      if (p.startsWith(".")) {
        return this.className.split(/\s+/).includes(p.slice(1));
      }
      const attrMatch = p.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
      if (attrMatch) {
        const [, attr, val] = attrMatch;
        if (!this.hasAttribute(attr)) return false;
        return val === undefined ? true : this.getAttribute(attr) === val;
      }
      if (p === 'a[href^="http"]') {
        return this.tagName === "A" && (this.href || "").startsWith("http");
      }
      return this.tagName === p.toUpperCase();
    });
  }

  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.nodeType === 1 && cur.matchesSelector(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(sel) {
    const res = [];
    const walk = (node) => {
      for (const ch of node.childNodes) {
        if (ch.nodeType === 1) {
          if (ch.matchesSelector(sel)) res.push(ch);
          walk(ch);
        }
      }
    };
    walk(this);
    return res;
  }

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

class MockTextNode {
  constructor(val, ownerDocument) {
    this.nodeType = 3;
    this.nodeValue = val;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
  }
  get textContent() {
    return this.nodeValue;
  }
}

function createMockDOM() {
  const observers = [];
  const doc = {
    readyState: "complete",
    title: "Nguyễn Văn A | Messenger",
    _observers: observers,
    _notifyMutation(record) {
      for (const obs of observers) {
        obs._queue(record);
      }
    },
    createElement(tag) {
      return new MockElement(tag, doc);
    },
    addEventListener() {},
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    }
  };
  doc.documentElement = new MockElement("html", doc);
  doc.body = new MockElement("body", doc);
  doc.documentElement.appendChild(doc.body);

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.pending = [];
      this.scheduled = false;
      observers.push(this);
    }
    observe() {}
    _queue(rec) {
      this.pending.push(rec);
      if (!this.scheduled) {
        this.scheduled = true;
        setImmediate(() => {
          this.scheduled = false;
          const batch = this.pending.splice(0);
          if (batch.length > 0) this.cb(batch);
        });
      }
    }
  }

  return { doc, MockMutationObserver };
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function runTests() {
  // 0. Manifest & Assets Check
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  assert.strictEqual(manifest.manifest_version, 3);
  for (const iconPath of Object.values(manifest.icons)) {
    const full = path.join(ROOT, iconPath);
    assert.ok(fs.existsSync(full), `Missing icon: ${iconPath}`);
    const buf = fs.readFileSync(full);
    assert.strictEqual(buf.slice(0, 4).toString("hex"), "89504e47", `Invalid PNG: ${iconPath}`);
  }
  console.log("[PASS] Manifest & PNG icons validated (16/32/48/128)");

  // 1. Load db.js with Mock IndexedDB
  const mockIDB = createMockIndexedDB();
  const dbSandbox = {
    indexedDB: mockIDB,
    console,
    Date,
    setTimeout,
    clearTimeout,
    Promise,
    Map,
    Set,
    Array,
    JSON,
    Object,
    String,
    Number,
    Boolean
  };
  dbSandbox.self = dbSandbox;
  dbSandbox.globalThis = dbSandbox;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "db.js"), "utf8"), dbSandbox);
  const DB = dbSandbox.MUR_DB;

  // TEST 1: DB Merge, Edit History, Tombstone Protection & Tier-2 OTID Lookup
  await DB.upsertMessage({
    id: "mid.$1",
    messageId: "mid.$1",
    offlineThreadingId: "otid_999001",
    threadId: "t_100",
    threadName: "Test Chat",
    senderName: "Nguyễn Văn A",
    isOutgoing: false,
    text: "Xin chào"
  });
  await DB.upsertMessage({
    id: "mid.$1",
    threadId: "t_100",
    text: "Xin chào bạn"
  });
  await DB.upsertMessage({
    id: "mid.$1",
    threadId: "t_100",
    text: "Nguyễn Văn A đã thu hồi một tin nhắn"
  });
  // Lookup by OTID (Tier-2)
  const otidFound = await DB.lookupMessage({ offlineThreadingId: "otid_999001" });
  assert.ok(otidFound && otidFound.text === "Xin chào bạn", "Tier-2 OTID lookup must succeed");

  const delRes1 = await DB.markMessageDeleted({ id: "mid.$1", threadId: "t_100" });
  assert.strictEqual(delRes1.matched, true);
  assert.strictEqual(delRes1.newlyDeleted, true);
  assert.strictEqual(delRes1.record.text, "Xin chào bạn");
  assert.strictEqual(delRes1.record.editHistory.length, 1);
  assert.strictEqual(delRes1.record.editHistory[0].text, "Xin chào");
  assert.strictEqual(delRes1.record.deleted, true);
  console.log("[PASS] Test 1: DB Merge, Edit History, Tombstone Protection & Tier-2 OTID");

  // Shared Mock Window / Message Bus for interceptor.js + content.js
  const { doc, MockMutationObserver } = createMockDOM();
  const windowListeners = [];
  let blobCounter = 1;
  const revokedUrls = new Set();
  const blobRegistry = new Map();

  class MockURL extends URL {
    static createObjectURL(blob) {
      const u = `blob:https://www.messenger.com/mock-${blobCounter++}`;
      blobRegistry.set(u, blob);
      return u;
    }
    static revokeObjectURL(u) {
      revokedUrls.add(u);
      blobRegistry.delete(u);
    }
  }
  const mockURL = MockURL;

  class MockFileReader {
    readAsDataURL(blob) {
      setTimeout(() => {
        const b64 = Buffer.from(blob._bytes || "PNGDATA").toString("base64");
        this.result = `data:${blob.type || "image/png"};base64,${b64}`;
        if (this.onloadend) this.onloadend();
      }, 10);
    }
  }

  class MockHTMLMediaElement {}
  Object.defineProperty(MockHTMLMediaElement.prototype, "src", {
    configurable: true,
    get() { return this._src || ""; },
    set(v) { this._src = v; }
  });
  MockHTMLMediaElement.prototype.play = function () {};

  const mockWindow = {
    location: { pathname: "/e2ee/t/987654321", origin: "https://www.messenger.com" },
    addEventListener(type, fn) {
      if (type === "message") windowListeners.push(fn);
    },
    postMessage(data) {
      setImmediate(() => {
        for (const fn of windowListeners) {
          fn({ source: mockWindow, data });
        }
      });
    },
    getComputedStyle: () => ({ backgroundColor: "rgb(255, 255, 255)" }),
    matchMedia: () => ({ matches: false })
  };

  const mockChrome = {
    runtime: {
      id: "mock-ext-id",
      lastError: null,
      onMessage: { addListener() {} },
      sendMessage(msg, cb) {
        (async () => {
          if (msg.type === "GET_SETTINGS") {
            return {
              ok: true,
              settings: {
                enabled: true,
                inlineReveal: true,
                cacheMediaBlobs: true,
                toastNotification: true,
                maxMessages: 5000
              }
            };
          }
          if (msg.type === "UPSERT_MESSAGES") {
            await DB.upsertMessagesBatch(msg.messages);
            return { ok: true };
          }
          if (msg.type === "RESOLVE_TOMBSTONE") {
            const r = await DB.markMessageDeleted(msg.query);
            return { ok: true, ...r };
          }
          return { ok: false };
        })().then((res) => cb && cb(res));
      }
    }
  };

  const mainSandbox = {
    window: mockWindow,
    document: doc,
    location: mockWindow.location,
    URL: mockURL,
    FileReader: MockFileReader,
    HTMLMediaElement: MockHTMLMediaElement,
    MutationObserver: MockMutationObserver,
    TextDecoder,
    setTimeout,
    clearTimeout,
    console,
    Date,
    Promise,
    Map,
    Set,
    WeakMap,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math
  };
  mainSandbox.self = mainSandbox;
  mainSandbox.globalThis = mainSandbox;

  const contentSandbox = {
    window: mockWindow,
    document: doc,
    chrome: mockChrome,
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout,
    clearTimeout,
    console,
    Date,
    Promise,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean
  };

  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "interceptor.js"), "utf8"), mainSandbox);
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "content.js"), "utf8"), contentSandbox);
  await wait(50);

  const grid = doc.createElement("div");
  grid.setAttribute("role", "grid");
  doc.body.appendChild(grid);

  // TEST 2: E2EE Media Blob Revocation Survival
  const imgBlob = { type: "image/png", size: 128, _bytes: "FAKE_PNG_BYTES" };
  const blobUrl = mainSandbox.URL.createObjectURL(imgBlob);
  const rowImg = doc.createElement("div");
  rowImg.setAttribute("role", "row");
  rowImg["__reactFiber$e2ee"] = {
    memoizedProps: {
      messageId: "mid.$e2ee_img_1",
      threadKey: "e2ee:987654321",
      senderName: "Lan",
      isOutgoing: false
    },
    return: null
  };
  const imgEl = doc.createElement("img");
  imgEl.src = blobUrl;
  imgEl.currentSrc = blobUrl;
  rowImg.appendChild(imgEl);
  grid.appendChild(rowImg);

  await wait(200);
  mainSandbox.URL.revokeObjectURL(blobUrl);
  assert.ok(revokedUrls.has(blobUrl), "Blob URL should be revoked");

  rowImg.childNodes = [];
  const tombSpan = doc.createElement("span");
  tombSpan.setAttribute("dir", "auto");
  tombSpan.textContent = "Lan đã thu hồi một tin nhắn";
  rowImg.appendChild(tombSpan);

  await wait(250);
  const revealedCard2 = rowImg.querySelector(".mur-reveal-card");
  assert.ok(revealedCard2, "Reveal card should be injected for E2EE image");
  const revealedImg = revealedCard2.querySelector("img");
  assert.ok(revealedImg && revealedImg.src.startsWith("data:image/png;base64,"), "DataURL must survive blob revocation");
  console.log("[PASS] Test 2: E2EE Media Blob Revocation Survival");

  // TEST 3: Tier-1 Fiber messageId Matching
  const rowFiber = doc.createElement("div");
  rowFiber.setAttribute("role", "row");
  rowFiber["__reactFiber$test123"] = {
    memoizedProps: {
      message: {
        messageId: "mid.$e2ee_999",
        threadKey: "e2ee:987654321",
        senderName: "Nguyễn Văn A",
        isOutgoing: false
      }
    },
    return: null
  };
  const txtNode3 = doc.createElement("div");
  txtNode3.setAttribute("dir", "auto");
  txtNode3.textContent = "Mật khẩu wifi là 12345678";
  rowFiber.appendChild(txtNode3);
  grid.appendChild(rowFiber);

  await wait(200);
  rowFiber.removeChild(txtNode3);
  const tombNode3 = doc.createElement("div");
  tombNode3.setAttribute("dir", "auto");
  tombNode3.textContent = "Nguyễn Văn A đã thu hồi một tin nhắn";
  rowFiber.appendChild(tombNode3);

  await wait(250);
  const revealedCard3 = rowFiber.querySelector(".mur-reveal-card");
  assert.ok(revealedCard3, "Reveal card should be injected for Tier-1 Fiber match");
  assert.ok(revealedCard3.textContent.includes("Mật khẩu wifi là 12345678"));
  console.log("[PASS] Test 3: Tier-1 Fiber messageId Matching");

  // TEST 4: Tier-3 Fallback Matching without Fiber messageId (VI + EN)
  const prevRow = doc.createElement("div");
  prevRow.setAttribute("role", "row");
  const prevTxt = doc.createElement("div");
  prevTxt.setAttribute("dir", "auto");
  prevTxt.textContent = "Tin nhắn phía trên";
  prevRow.appendChild(prevTxt);

  const targetRow = doc.createElement("div");
  targetRow.setAttribute("role", "row");
  const targetTxt = doc.createElement("div");
  targetTxt.setAttribute("dir", "auto");
  targetTxt.textContent = "Tin nhắn bí mật không có Fiber ID";
  targetRow.appendChild(targetTxt);

  const nextRow = doc.createElement("div");
  nextRow.setAttribute("role", "row");
  const nextTxt = doc.createElement("div");
  nextTxt.setAttribute("dir", "auto");
  nextTxt.textContent = "Tin nhắn phía dưới";
  nextRow.appendChild(nextTxt);

  grid.appendChild(prevRow);
  grid.appendChild(targetRow);
  grid.appendChild(nextRow);
  await wait(220);

  grid.removeChild(targetRow);
  const newTombRow = doc.createElement("div");
  newTombRow.setAttribute("role", "row");
  const enTomb = doc.createElement("div");
  enTomb.setAttribute("dir", "auto");
  enTomb.textContent = "Alex unsent a message";
  newTombRow.appendChild(enTomb);
  grid.childNodes.splice(grid.childNodes.indexOf(nextRow), 0, newTombRow);
  newTombRow.parentNode = grid;
  doc._notifyMutation({
    type: "childList",
    target: grid,
    addedNodes: [newTombRow],
    removedNodes: []
  });

  await wait(250);
  const revealedCard4 = newTombRow.querySelector(".mur-reveal-card");
  assert.ok(revealedCard4, "Reveal card should be injected via Tier-3 neighbor fallback");
  assert.ok(revealedCard4.textContent.includes("Tin nhắn bí mật không có Fiber ID"));
  assert.strictEqual(DB.isTombstoneText("Bạn đã thu hồi một tin nhắn"), true);
  assert.strictEqual(DB.isTombstoneText("Alex unsent a message"), true);
  console.log("[PASS] Test 4: Tier-3 Neighbor/Slot Fallback (VI & EN)");

  // TEST 5: Lightspeed WebSocket Protocol + Contact Resolution + Unwrap Link
  const testApi = mainSandbox.window.__MUR_TEST_API__;
  assert.ok(testApi, "__MUR_TEST_API__ should be exposed");

  const unwrapped = testApi.unwrapFacebookLink("https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fsecret&h=AT0");
  assert.strictEqual(unwrapped, "https://example.com/secret");

  testApi.processLightspeedPayload({
    step: [
      1,
      [5, "verifyContactRowExists", [19, "100012345"], null, null, "https://fbcdn.net/avt.jpg", null, null, "Trần Minh"],
      [5, "insertMessage", "Tin nhắn Lightspeed mật", null, null, [19, "777888"], [19, 1700000000000], null, null, null, [19, "100012345"], "mid.$ls_001"]
    ]
  });
  await wait(80);

  const lsRec = await DB.lookupMessage({ id: "mid.$ls_001" });
  assert.ok(lsRec, "Lightspeed message should be saved in DB");
  assert.strictEqual(lsRec.text, "Tin nhắn Lightspeed mật");
  assert.strictEqual(lsRec.senderName, "Trần Minh");

  // Unsend via Lightspeed deleteThenInsertMessage without re-insert
  testApi.processLightspeedPayload({
    step: [1, [5, "deleteThenInsertMessage", "mid.$ls_001"]]
  });
  await wait(80);

  const lsDeleted = await DB.lookupMessage({ id: "mid.$ls_001" });
  assert.strictEqual(lsDeleted.deleted, true, "Lightspeed deleteThenInsertMessage should mark record deleted");

  // Media-only insertMessage + insertBlobAttachment should preserve senderName
  testApi.processLightspeedPayload({
    step: [
      1,
      [5, "insertMessage", "", null, null, [19, "777888"], [19, 1700000001000], null, null, null, [19, "100012345"], "mid.$ls_media_1"],
      [5, "insertBlobAttachment", "image-123", null, "https://fbcdn.net/photo_secret.jpg", null, null, null, "mid.$ls_media_1"]
    ]
  });
  await wait(80);
  const lsMedia = await DB.lookupMessage({ id: "mid.$ls_media_1" });
  assert.ok(lsMedia && lsMedia.media.length === 1, "Media-only Lightspeed message should be saved");
  assert.strictEqual(lsMedia.senderName, "Trần Minh", "Media-only Lightspeed message must preserve senderName");

  // Edit where insertMessage precedes deleteThenInsertMessage must NOT mark deleted
  testApi.processLightspeedPayload({
    step: [
      1,
      [5, "insertMessage", "Edited text", null, null, [19, "777888"], [19, 1700000002000], null, null, null, [19, "100012345"], "mid.$ls_edit_1"],
      [5, "deleteThenInsertMessage", "mid.$ls_edit_1"]
    ]
  });
  await wait(80);
  const lsEdit = await DB.lookupMessage({ id: "mid.$ls_edit_1" });
  assert.ok(lsEdit && !lsEdit.deleted, "Edit with insertMessage before deleteThenInsertMessage must not mark deleted");

  // Unsend where deleteThenInsertMessage is paired with insertMessage containing tombstone text MUST mark deleted
  testApi.processLightspeedPayload({
    step: [
      1,
      [5, "insertMessage", "Original before tombstone unsend", null, null, [19, "777888"], [19, 1700000003000], null, null, null, [19, "100012345"], "mid.$ls_tombstone_1"]
    ]
  });
  await wait(80);
  testApi.processLightspeedPayload({
    step: [
      1,
      [5, "deleteThenInsertMessage", "mid.$ls_tombstone_1"],
      [5, "insertMessage", "You unsent a message", null, null, [19, "777888"], [19, 1700000004000], null, null, null, [19, "100012345"], "mid.$ls_tombstone_1"]
    ]
  });
  await wait(80);
  const lsTombstone = await DB.lookupMessage({ id: "mid.$ls_tombstone_1" });
  assert.strictEqual(lsTombstone.deleted, true, "Tombstone insertMessage paired with deleteThenInsertMessage must mark deleted");
  console.log("[PASS] Test 5: Lightspeed WebSocket Protocol, Contact & Link Unwrapping");

  // TEST 6: JSON Export / Clear / Import Round-Trip
  const exported = await DB.exportAll();
  assert.ok(exported.length >= 5, "Should export all captured & deleted records");
  await DB.clearAll();
  const afterClear = await DB.getStats();
  assert.strictEqual(afterClear.totalCached, 0);
  const importedCount = await DB.importAll(exported);
  assert.strictEqual(importedCount, exported.length);
  const listedDeleted = await DB.listMessages({ onlyDeleted: true });
  assert.ok(listedDeleted.total >= 5, "All deleted records should be restored after import");
  console.log("[PASS] Test 6: JSON Export / Clear / Import Round-Trip");

  console.log("\nALL TESTS PASSED");
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
