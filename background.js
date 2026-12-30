// X to Messenger — Background Service Worker (Manifest V3)
// Tier 1 (Fastest, 0 new tabs): Reuse an open facebook.com/messages/* tab via SPA
// Tier 2 (0 new tabs): Use an invisible same-origin iframe inside ANY open facebook.com tab (Home, Reels, etc.)
// Tier 3 (Fallback): Only if NO facebook.com tab is open anywhere, use a temporary background tab.

const DEFAULT_SETTINGS = {
  autoSend: true,
  showQuickBar: true
};

async function getPendingJobs() {
  const data = await chrome.storage.session.get('pendingJobs');
  return data.pendingJobs || {};
}

async function setPendingJobs(jobs) {
  await chrome.storage.session.set({ pendingJobs: jobs });
}

function normalizeThreadPath(rawPath, id) {
  if (rawPath && rawPath.startsWith('/messages/')) {
    return rawPath.split('?')[0].split('#')[0];
  }
  return `/messages/t/${id}/`;
}

function mergeContacts(existing = [], incoming = []) {
  const existingMap = new Map(existing.map((c) => [c.id, c]));
  const seenIds = new Set();
  const merged = [];

  for (const item of incoming) {
    if (!item || !item.id || !item.name) continue;
    seenIds.add(item.id);
    const prev = existingMap.get(item.id);
    merged.push({
      id: item.id,
      path: normalizeThreadPath(item.path, item.id),
      name: item.name,
      avatars: (item.avatars && item.avatars.length > 0) ? item.avatars : (prev?.avatars || []),
      pinned: prev?.pinned || false,
      manual: prev?.manual || false,
      lastSeen: Date.now()
    });
  }

  for (const prev of existing) {
    if (!seenIds.has(prev.id) && (prev.pinned || prev.manual)) {
      merged.push(prev);
    }
  }

  for (const prev of existing) {
    if (!seenIds.has(prev.id) && !prev.pinned && !prev.manual && merged.length < 40) {
      merged.push(prev);
    }
  }

  merged.sort((a, b) => {
    if (a.pinned && !b.pinned) return -1;
    if (!a.pinned && b.pinned) return 1;
    return 0;
  });

  return merged;
}

function notifySourceTab(sourceTabId, payload) {
  if (!sourceTabId) return;
  chrome.tabs.sendMessage(sourceTabId, payload).catch(() => {});
}

async function sendMessageWithAutoInject(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
  } catch (_) {
    // Tab predated extension reload — inject content-fb.js dynamically and retry!
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: ['content-fb.js']
    });
    await new Promise((r) => setTimeout(r, 150));
    return await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      switch (message.type) {
        case 'GET_STATE': {
          const { contacts = [], lastSyncAt = null, settings = DEFAULT_SETTINGS } =
            await chrome.storage.local.get(['contacts', 'lastSyncAt', 'settings']);
          sendResponse({
            ok: true,
            contacts,
            lastSyncAt,
            settings: { ...DEFAULT_SETTINGS, ...settings }
          });
          break;
        }

        case 'SYNC_CONTACTS': {
          const { contacts: existing = [] } = await chrome.storage.local.get('contacts');
          const merged = mergeContacts(existing, message.contacts || []);
          const lastSyncAt = Date.now();
          await chrome.storage.local.set({ contacts: merged, lastSyncAt });
          sendResponse({ ok: true, count: merged.length, lastSyncAt });
          break;
        }

        case 'UPDATE_CONTACTS': {
          const contacts = message.contacts || [];
          contacts.sort((a, b) => {
            if (a.pinned && !b.pinned) return -1;
            if (!a.pinned && b.pinned) return 1;
            return 0;
          });
          await chrome.storage.local.set({ contacts });
          sendResponse({ ok: true, contacts });
          break;
        }

        case 'UPDATE_SETTINGS': {
          const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
          const updated = { ...DEFAULT_SETTINGS, ...settings, ...(message.settings || {}) };
          await chrome.storage.local.set({ settings: updated });
          sendResponse({ ok: true, settings: updated });
          break;
        }

        case 'OPEN_SYNC_TAB': {
          const tabs = await chrome.tabs.query({ url: 'https://www.facebook.com/messages/*' });
          if (tabs.length > 0) {
            await chrome.tabs.update(tabs[0].id, { active: true });
            await chrome.windows.update(tabs[0].windowId, { focused: true });
            chrome.tabs.sendMessage(tabs[0].id, { type: 'FORCE_SYNC' }).catch(() => {});
          } else {
            await chrome.tabs.create({ url: 'https://www.facebook.com/messages/', active: true });
          }
          sendResponse({ ok: true });
          break;
        }

        case 'WARMUP_MESSENGER': {
          // Pre-warm hidden iframe inside any open facebook.com tab so sending is instant (~0.7s)!
          const msgTabs = await chrome.tabs.query({ url: 'https://www.facebook.com/messages/*' });
          if (msgTabs.length === 0) {
            const fbTabs = await chrome.tabs.query({ url: 'https://www.facebook.com/*' });
            if (fbTabs.length > 0) {
              const { contacts = [] } = await chrome.storage.local.get('contacts');
              const initialPath = contacts[0]?.path || '/messages/';
              sendMessageWithAutoInject(fbTabs[0].id, {
                type: 'WARMUP_HIDDEN_IFRAME',
                initialPath
              }).catch(() => {});
            }
          }
          sendResponse({ ok: true });
          break;
        }

        case 'SEND_TWEET': {
          const { tweetUrl, contact, jobId: rawJobId } = message;
          const jobId = rawJobId || `job_${Date.now()}`;
          const sourceTabId = sender.tab?.id;

          if (!tweetUrl || !contact?.id) {
            sendResponse({ ok: false, error: 'بيانات التويتة أو الشات ناقصة' });
            break;
          }

          // Track send frequency in the background so most-sent contacts appear next to Share
          chrome.storage.local.get('sendCounts', (res) => {
            const counts = res?.sendCounts || {};
            counts[contact.id] = (counts[contact.id] || 0) + 1;
            chrome.storage.local.set({ sendCounts: counts });
          });

          const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
          const autoSend = settings.autoSend !== false;
          const threadPath = normalizeThreadPath(contact.path, contact.id);
          const targetUrl = `https://www.facebook.com${threadPath}`;
          const normalizedContact = { ...contact, path: threadPath };

          if (autoSend) {
            // TIER 1: Existing facebook.com/messages/* tab (0 new tabs, instant SPA)
            const msgTabs = await chrome.tabs.query({ url: 'https://www.facebook.com/messages/*' });
            if (msgTabs.length > 0) {
              const targetTab = msgTabs[0];
              sendResponse({ ok: true, mode: 'spa', tabId: targetTab.id });

              try {
                const spaResp = await sendMessageWithAutoInject(targetTab.id, {
                  type: 'SEND_IN_SPA',
                  jobId,
                  tweetUrl,
                  contact: normalizedContact
                });
                if (spaResp?.needsFullNav) {
                  const jobs = await getPendingJobs();
                  jobs[String(targetTab.id)] = {
                    jobId, sourceTabId, tabId: targetTab.id, tweetUrl,
                    contactName: contact.name, threadPath, autoSend: true,
                    reusedTab: true, createdAt: Date.now()
                  };
                  await setPendingJobs(jobs);
                  await chrome.tabs.update(targetTab.id, { url: targetUrl });
                } else {
                  notifySourceTab(sourceTabId, {
                    type: 'SEND_RESULT', jobId,
                    success: Boolean(spaResp?.success),
                    error: spaResp?.error || null,
                    contactName: contact.name, autoSend: true
                  });
                }
                return;
              } catch (_) {
                // Fall through to Tier 2
              }
            }

            // TIER 2: ANY open facebook.com/* tab (Reels, Home, Profile...) via hidden same-origin iframe (0 new tabs!)
            const fbTabs = await chrome.tabs.query({ url: 'https://www.facebook.com/*' });
            if (fbTabs.length > 0) {
              const hostTab = fbTabs[0];
              sendResponse({ ok: true, mode: 'hidden_iframe', tabId: hostTab.id });

              try {
                const iframeResp = await sendMessageWithAutoInject(hostTab.id, {
                  type: 'SEND_VIA_HIDDEN_IFRAME',
                  jobId,
                  tweetUrl,
                  contact: normalizedContact
                });
                if (iframeResp && (iframeResp.success !== undefined || iframeResp.error)) {
                  notifySourceTab(sourceTabId, {
                    type: 'SEND_RESULT', jobId,
                    success: Boolean(iframeResp.success),
                    error: iframeResp.error || null,
                    contactName: contact.name, autoSend: true
                  });
                  return;
                }
              } catch (_) {
                // Fall through to Tier 3 only if injection itself failed
              }
            }

            // TIER 3 (No facebook.com tab open anywhere): immediately use silent background tab (no 14s delay!)
            const fallbackTab = await chrome.tabs.create({ url: targetUrl, active: false });
            if (!fallbackTab?.id) {
              sendResponse({ ok: false, error: 'فشل فتح شات ماسنجر' });
              break;
            }
            const jobs = await getPendingJobs();
            jobs[String(fallbackTab.id)] = {
              jobId, sourceTabId, tabId: fallbackTab.id, tweetUrl,
              contactName: contact.name, threadPath, autoSend: true,
              reusedTab: false, createdAt: Date.now()
            };
            await setPendingJobs(jobs);
            sendResponse({ ok: true, mode: 'background_tab', tabId: fallbackTab.id });
            return;
          }

          // Review Mode (autoSend === false): open small popup window for user to press Enter
          const win = await chrome.windows.create({
            url: targetUrl, type: 'popup', width: 520, height: 700
          });
          const targetTabId = win.tabs?.[0]?.id;

          if (!targetTabId) {
            sendResponse({ ok: false, error: 'فشل فتح شات ماسنجر' });
            break;
          }

          const jobs = await getPendingJobs();
          jobs[String(targetTabId)] = {
            jobId, sourceTabId, tabId: targetTabId, tweetUrl,
            contactName: contact.name, threadPath, autoSend: false,
            reusedTab: false, createdAt: Date.now()
          };
          await setPendingJobs(jobs);

          sendResponse({ ok: true, mode: 'review_popup', tabId: targetTabId, autoSend: false });
          break;
        }

        case 'GET_PENDING_JOB': {
          const tabId = sender.tab?.id;
          // Only top-level frames pick up tab-level pending jobs (not hidden iframes)
          if (!tabId || sender.frameId !== 0) {
            sendResponse({ ok: true, job: null });
            break;
          }
          const jobs = await getPendingJobs();
          const job = jobs[String(tabId)] || null;
          if (job && Date.now() - job.createdAt > 60000) {
            delete jobs[String(tabId)];
            await setPendingJobs(jobs);
            sendResponse({ ok: true, job: null });
            break;
          }
          sendResponse({ ok: true, job });
          break;
        }

        case 'JOB_COMPLETE': {
          const tabId = sender.tab?.id;
          const jobs = await getPendingJobs();
          const job = tabId ? jobs[String(tabId)] : null;
          if (tabId && job) {
            delete jobs[String(tabId)];
            await setPendingJobs(jobs);
          }

          notifySourceTab(job?.sourceTabId, {
            type: 'SEND_RESULT',
            jobId: job?.jobId,
            success: Boolean(message.success),
            error: message.error || null,
            contactName: job?.contactName || '',
            autoSend: job?.autoSend !== false
          });

          if (tabId && job?.autoSend && !job?.reusedTab) {
            if (message.keepTabOpen) {
              chrome.tabs.update(tabId, { active: true }).catch(() => {});
            } else {
              setTimeout(() => {
                chrome.tabs.remove(tabId).catch(() => {});
              }, 900);
            }
          } else if (tabId && message.keepTabOpen) {
            chrome.tabs.update(tabId, { active: true }).catch(() => {});
          }

          sendResponse({ ok: true });
          break;
        }

        default:
          sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (err) {
      console.error('[X-to-Messenger BG]', err);
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const jobs = await getPendingJobs();
  if (jobs[String(tabId)]) {
    delete jobs[String(tabId)];
    await setPendingJobs(jobs);
  }
});
