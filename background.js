// Copyright (c) Thanh Duy-Steve Author (@thanhduykx) - original contributions. https://github.com/thanhduykx
(() => {
  "use strict";

  importScripts("db.js");

  const SETTINGS_KEY = "mur_settings";
  const UNREAD_KEY = "mur_unread";
  const DEFAULT_SETTINGS = {
    enabled: true,
    inlineReveal: true,
    cacheMediaBlobs: true,
    toastNotification: true,
    maxMessages: 5000
  };

  let writeCounter = 0;

  async function getSettings() {
    const res = await chrome.storage.local.get(SETTINGS_KEY);
    return { ...DEFAULT_SETTINGS, ...(res[SETTINGS_KEY] || {}) };
  }

  async function saveSettings(partial) {
    const current = await getSettings();
    const next = { ...current, ...(partial || {}) };
    await chrome.storage.local.set({ [SETTINGS_KEY]: next });
    await broadcastSettingsToTabs(next);
    return next;
  }

  async function broadcastSettingsToTabs(settings) {
    try {
      const tabs = await chrome.tabs.query({
        url: ["*://*.messenger.com/*", "*://*.facebook.com/*"]
      });
      for (const tab of tabs) {
        if (tab.id != null) {
          chrome.tabs.sendMessage(tab.id, {
            type: "SETTINGS_UPDATED",
            settings
          }).catch(() => {});
        }
      }
    } catch (_) {}
  }

  async function broadcastClearToTabs() {
    try {
      const tabs = await chrome.tabs.query({
        url: ["*://*.messenger.com/*", "*://*.facebook.com/*"]
      });
      for (const tab of tabs) {
        if (tab.id != null) {
          chrome.tabs.sendMessage(tab.id, {
            type: "HISTORY_CLEARED"
          }).catch(() => {});
        }
      }
    } catch (_) {}
  }

  async function setBadgeCount(count) {
    const n = Math.max(0, Number(count) || 0);
    await chrome.storage.local.set({ [UNREAD_KEY]: n });
    try {
      await chrome.action.setBadgeBackgroundColor({ color: "#ef4444" });
      await chrome.action.setBadgeText({ text: n > 0 ? String(n > 99 ? "99+" : n) : "" });
    } catch (_) {}
  }

  async function incrementBadge() {
    const res = await chrome.storage.local.get(UNREAD_KEY);
    const next = (Number(res[UNREAD_KEY]) || 0) + 1;
    await setBadgeCount(next);
    return next;
  }

  chrome.runtime.onInstalled.addListener(async () => {
    const res = await chrome.storage.local.get(SETTINGS_KEY);
    if (!res[SETTINGS_KEY]) {
      await chrome.storage.local.set({ [SETTINGS_KEY]: DEFAULT_SETTINGS });
    }
    await setBadgeCount(0);
  });

  async function handleMessage(msg) {
    if (!msg || !msg.type) return { ok: false, error: "Invalid message" };

    switch (msg.type) {
      case "GET_SETTINGS": {
        const settings = await getSettings();
        return { ok: true, settings };
      }

      case "SAVE_SETTINGS": {
        const settings = await saveSettings(msg.settings);
        return { ok: true, settings };
      }

      case "RESET_BADGE": {
        await setBadgeCount(0);
        return { ok: true };
      }

      case "UPSERT_MESSAGES": {
        const settings = await getSettings();
        if (!settings.enabled) return { ok: true, skipped: true };
        const items = Array.isArray(msg.messages) ? msg.messages : [];
        const saved = await self.MUR_DB.upsertMessagesBatch(items);
        writeCounter += saved.length;
        if (writeCounter >= 50) {
          writeCounter = 0;
          await self.MUR_DB.pruneOldMessages(settings.maxMessages || 5000);
        }
        return { ok: true, count: saved.length };
      }

      case "RESOLVE_TOMBSTONE": {
        const settings = await getSettings();
        if (!settings.enabled) return { ok: true, matched: false, record: null };
        const res = await self.MUR_DB.markMessageDeleted(msg.query || {});
        if (res.matched && res.newlyDeleted) {
          await incrementBadge();
        }
        return { ok: true, ...res };
      }

      case "LOOKUP_MESSAGE": {
        const record = await self.MUR_DB.lookupMessage(msg.query || {});
        return { ok: true, record };
      }

      case "LIST_MESSAGES": {
        const data = await self.MUR_DB.listMessages(msg.options || {});
        return { ok: true, ...data };
      }

      case "GET_STATS": {
        const stats = await self.MUR_DB.getStats();
        return { ok: true, stats };
      }

      case "DELETE_RECORD": {
        await self.MUR_DB.deleteRecord(msg.id);
        return { ok: true };
      }

      case "CLEAR_ALL": {
        await self.MUR_DB.clearAll();
        await setBadgeCount(0);
        await broadcastClearToTabs();
        return { ok: true };
      }

      case "EXPORT_DATA": {
        const records = await self.MUR_DB.exportAll();
        return {
          ok: true,
          payload: {
            app: "Messenger Unsend Reveal",
            version: "2.0.0",
            exportedAt: new Date().toISOString(),
            records
          }
        };
      }

      case "IMPORT_DATA": {
        const records = Array.isArray(msg.records) ? msg.records : [];
        const imported = await self.MUR_DB.importAll(records);
        return { ok: true, imported };
      }

      case "DOWNLOAD_MEDIA": {
        const { url, filename } = msg;
        if (!url) return { ok: false, error: "Missing URL" };
        const safeName = (filename || `fb-recovered-${Date.now()}`).replace(
          /[<>:"/\\|?*\x00-\x1f]/g,
          "_"
        );
        const downloadId = await new Promise((resolve, reject) => {
          chrome.downloads.download(
            { url, filename: safeName, saveAs: false },
            (id) => {
              if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
              } else {
                resolve(id);
              }
            }
          );
        });
        return { ok: true, downloadId };
      }

      default:
        return { ok: false, error: `Unknown message type: ${msg.type}` };
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    handleMessage(msg)
      .then((res) => sendResponse(res))
      .catch((err) => {
        sendResponse({ ok: false, error: err?.message || String(err) });
      });
    return true;
  });
})();
