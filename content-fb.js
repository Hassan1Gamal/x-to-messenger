// X to Messenger — Content Script for facebook.com (runs in top frame AND hidden Messenger iframe)

(() => {
  'use strict';

  if (window.__xtmFbLoaded) return;
  window.__xtmFbLoaded = true;

  const IS_TOP = window === window.top;
  let IS_SAME_ORIGIN_PARENT = false;
  if (!IS_TOP) {
    try {
      void window.top.location.href;
      IS_SAME_ORIGIN_PARENT = true;
    } catch (_) {
      IS_SAME_ORIGIN_PARENT = false;
    }
  }
  const IS_HIDDEN_IFRAME = !IS_TOP && IS_SAME_ORIGIN_PARENT && location.pathname.startsWith('/messages');
  const IS_OFFSCREEN_IFRAME = !IS_TOP && !IS_SAME_ORIGIN_PARENT;
  const FB_ORIGIN = 'https://www.facebook.com';

  let lastSyncSignature = '';
  let syncTimer = null;
  let sendQueue = Promise.resolve();

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function showFbToast(text) {
    if (!IS_TOP) return;
    let el = document.getElementById('xtm-fb-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'xtm-fb-toast';
      Object.assign(el.style, {
        position: 'fixed',
        bottom: '22px',
        left: '22px',
        zIndex: '2147483645',
        background: '#18191a',
        color: '#e4e6eb',
        border: '1px solid rgba(0, 178, 255, 0.45)',
        borderRadius: '999px',
        padding: '10px 18px',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        fontSize: '13px',
        fontWeight: '600',
        boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
        direction: 'rtl',
        transition: 'opacity 0.2s ease'
      });
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(() => {
      el.style.opacity = '0';
    }, 3200);
  }

  // ---------- 1. Chat List Scraper (Auto-Sync) ----------
  function isIgnoredText(txt) {
    if (!txt) return true;
    const t = txt.trim();
    if (!t || t.length > 90) return true;
    if (/^(active now|نشط الآن|now|الآن|·|•|\d+[smhdwy]|منذ\s+\d+)$/i.test(t)) return true;
    if (/^(unread|غير مقروءة|muted|مكتوم)$/i.test(t)) return true;
    return false;
  }

  function extractNameFromLink(link) {
    const spans = link.querySelectorAll('span[dir="auto"]');
    for (const sp of spans) {
      if (sp.querySelector('span[dir="auto"]')) continue;
      const txt = (sp.textContent || '').trim();
      if (!isIgnoredText(txt)) return txt;
    }
    const aria = (link.getAttribute('aria-label') || '').trim();
    if (aria && !isIgnoredText(aria)) return aria;

    const img = link.querySelector('img[alt]');
    const alt = (img?.getAttribute('alt') || '').trim();
    if (alt && !isIgnoredText(alt)) return alt;

    return null;
  }

  function extractAvatarsFromLink(link) {
    const imgs = Array.from(link.querySelectorAll('img'));
    const urls = [];
    for (const img of imgs) {
      const src = img.src || '';
      if (!src || src.startsWith('data:')) continue;
      if (src.includes('/emoji') || src.includes('static.xx.fbcdn.net/rsrc')) continue;
      const w = img.naturalWidth || img.width || parseInt(img.getAttribute('width') || '0', 10);
      if (w > 0 && w < 20) continue;
      if (!urls.includes(src)) urls.push(src);
      if (urls.length >= 2) break;
    }
    return urls;
  }

  function scrapeMessengerChats() {
    if (!location.pathname.startsWith('/messages')) return [];
    const links = document.querySelectorAll('a[href*="/messages/"]');
    const seen = new Map();

    for (const link of links) {
      const href = link.getAttribute('href') || '';
      const match = href.match(/^(\/messages\/(?:e2ee\/)?t\/(\d+))/);
      if (!match) continue;

      const rawPath = `${match[1]}/`;
      const id = match[2];
      const name = extractNameFromLink(link);
      if (!name) continue;

      const avatars = extractAvatarsFromLink(link);

      if (!seen.has(id)) {
        seen.set(id, { id, path: rawPath, name, avatars });
      } else {
        const existing = seen.get(id);
        if (rawPath.includes('/e2ee/') && !existing.path.includes('/e2ee/')) {
          existing.path = rawPath;
        }
        if (existing.avatars.length === 0 && avatars.length > 0) {
          existing.avatars = avatars;
        }
      }
    }

    return Array.from(seen.values());
  }

  async function syncChatsNow(notifyUser = false) {
    if (!location.pathname.startsWith('/messages')) return;
    const chats = scrapeMessengerChats();
    if (chats.length === 0) return;

    const sig = chats.map((c) => `${c.id}:${c.name}`).join('|');
    if (!notifyUser && sig === lastSyncSignature) return;
    lastSyncSignature = sig;

    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'SYNC_CONTACTS',
        contacts: chats
      });
      if (resp?.ok && notifyUser) {
        showFbToast(`✅ تم تحديث ${resp.count} شات في X to Messenger`);
      }
    } catch (_) {}
  }

  function scheduleSync(delayMs = 1200) {
    if (!location.pathname.startsWith('/messages')) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => syncChatsNow(false), delayMs);
  }

  // ---------- 2. Composer & Auto-Send Engine ----------
  function isLoginPage() {
    if (location.pathname.startsWith('/login')) return true;
    return Boolean(document.querySelector('input[name="email"]') && document.querySelector('input[name="pass"]'));
  }

  function findComposer() {
    const candidates = Array.from(
      document.querySelectorAll('div[role="textbox"][contenteditable="true"]')
    );

    const valid = candidates.filter((el) => {
      const label = (el.getAttribute('aria-label') || '').toLowerCase();
      if (label.includes('search') || label.includes('بحث')) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 40 && rect.height > 10;
    });

    if (valid.length === 0) return null;

    const preferred = valid.find((el) => {
      const label = (el.getAttribute('aria-label') || '').toLowerCase();
      return (
        Boolean(el.closest('[role="main"]')) ||
        label.includes('write to') ||
        label.includes('message') ||
        label.includes('رسالة') ||
        label.includes('مراسلة')
      );
    });

    return preferred || valid[valid.length - 1];
  }

  function findSendButton() {
    const selectors = [
      'div[role="button"][aria-label="Press enter to send"]',
      'div[role="button"][aria-label="Press Enter to send"]',
      'div[role="button"][aria-label="Send"]',
      'div[role="button"][aria-label*="إرسال"]',
      'button[aria-label="Press enter to send"]',
      'button[aria-label="Send"]'
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn) return btn;
    }
    return null;
  }

  function hasPinPrompt() {
    const bodyText = (document.body?.innerText || '').toLowerCase();
    const pinInput = document.querySelector('input[autocomplete="one-time-code"], input[type="password"]');
    return Boolean(
      pinInput &&
      (bodyText.includes('pin') || bodyText.includes('الرمز السري') || bodyText.includes('end-to-end'))
    );
  }

  // MutationObserver-based waiter: fires in <5ms even in throttled background tabs
  // (Chrome throttles setTimeout to 1000ms in background tabs, but NEVER throttles MutationObserver!)
  function waitForDom(predicate, timeoutMs = 2000, root = document.body) {
    const immediate = predicate();
    if (immediate) return Promise.resolve(immediate);

    return new Promise((resolve) => {
      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        obs.disconnect();
        clearTimeout(timer);
        resolve(val);
      };

      const obs = new MutationObserver(() => {
        const val = predicate();
        if (val) finish(val);
      });

      obs.observe(root || document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['aria-label', 'contenteditable', 'role']
      });

      const timer = setTimeout(() => finish(predicate() || null), timeoutMs);
    });
  }

  function clearComposer(composer) {
    composer.focus();
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(composer);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    document.execCommand('delete', false);
  }

  async function insertTextIntoLexical(composer, text) {
    composer.focus();
    const probe = text.slice(0, 24);

    // Clear any leftover draft text so we never concatenate onto old content
    if (composer.innerText && composer.innerText.trim().length > 0) {
      clearComposer(composer);
      await waitForDom(() => !composer.innerText || composer.innerText.trim().length === 0, 350, composer);
    }

    // Method 1: Single synthetic paste event (Lexical handles this natively in ~10-30ms)
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      composer.dispatchEvent(
        new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        })
      );
    } catch (_) {}

    const pasted = await waitForDom(
      () => composer.innerText && composer.innerText.includes(probe),
      800,
      composer
    );

    // Method 2: Only if composer is STILL completely empty, use execCommand (never dispatch a 2nd InputEvent!)
    if (!pasted && (!composer.innerText || composer.innerText.trim().length === 0)) {
      composer.focus();
      document.execCommand('insertText', false, text);
      await waitForDom(() => composer.innerText && composer.innerText.includes(probe), 450, composer);
    }

    // Safety guard: guarantee the link was never duplicated inside the composer
    const current = (composer.innerText || '').trim();
    if (probe && current.split(probe).length > 2) {
      clearComposer(composer);
      await waitForDom(() => !composer.innerText || composer.innerText.trim().length === 0, 350, composer);
      composer.focus();
      document.execCommand('insertText', false, text);
      await waitForDom(() => composer.innerText && composer.innerText.includes(probe), 450, composer);
    }

    return Boolean(composer.innerText && composer.innerText.trim().length > 0);
  }

  async function sendTextInCurrentThread(tweetUrl, autoSend = true) {
    const composer = findComposer();
    if (!composer) {
      return { success: false, error: 'مربع الكتابة في ماسنجر غير موجود' };
    }

    const inserted = await insertTextIntoLexical(composer, tweetUrl);
    if (!inserted) {
      return { success: false, error: 'فشل كتابة رابط التويتة داخل الشات' };
    }

    if (!autoSend) {
      return { success: true, keepTabOpen: true };
    }

    // Click Send the exact millisecond React renders the button (zero setTimeout throttle!)
    const sendBtn = await waitForDom(() => findSendButton(), 600);
    if (sendBtn) {
      sendBtn.click();
    } else {
      composer.focus();
      composer.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true
        })
      );
    }

    // Confirm composer cleared immediately via MutationObserver
    const cleared = await waitForDom(
      () => !composer.innerText || composer.innerText.trim().length === 0,
      600,
      composer
    );

    if (!cleared) {
      const retryBtn = findSendButton();
      if (retryBtn) {
        retryBtn.click();
      } else {
        composer.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true
          })
        );
      }
      await waitForDom(
        () => !composer.innerText || composer.innerText.trim().length === 0,
        500,
        composer
      );
    }

    return { success: true };
  }

  async function waitForComposer(timeoutMs = 18000) {
    const found = await waitForDom(() => {
      if (isLoginPage()) return { error: 'محتاج تسجل دخول على فيسبوك الأول' };
      const c = findComposer();
      if (c) return { composer: c };
      return null;
    }, timeoutMs);

    if (found) return found;
    if (hasPinPrompt()) {
      return { error: 'ماسنجر طالب PIN التشفير — افتح ماسنجر ودخله مرة واحدة' };
    }
    return { error: 'مربع الكتابة في ماسنجر محملش في الوقت المحدد' };
  }

  async function handleSendInSpa(tweetUrl, contact) {
    if (isLoginPage()) {
      return { success: false, error: 'محتاج تسجل دخول على فيسبوك الأول' };
    }

    if (!location.pathname.includes(contact.id)) {
      const sidebarLink = document.querySelector(`a[href*="/t/${contact.id}"]`);
      if (!sidebarLink) {
        return { needsFullNav: true };
      }

      const prevAria = findComposer()?.getAttribute('aria-label') || '';
      sidebarLink.click();

      // Instant SPA switch detection via MutationObserver (0ms background throttle!)
      await waitForDom(
        () => {
          if (!location.pathname.includes(contact.id)) return false;
          const c = findComposer();
          if (!c) return false;
          const newAria = c.getAttribute('aria-label') || '';
          return !prevAria || newAria !== prevAria;
        },
        3500
      );
    }

    if (!location.pathname.includes(contact.id)) {
      return { needsFullNav: true };
    }

    if (!findComposer()) {
      const ready = await waitForComposer(8000);
      if (ready.error) return { success: false, error: ready.error };
    }

    return await sendTextInCurrentThread(tweetUrl, true);
  }

  // ---------- 3. Hidden Same-Origin Iframe Host (Runs in ANY facebook.com top tab!) ----------
  let hiddenIframe = null;
  let iframeReady = false;
  let iframeReadyResolvers = [];
  const pendingIframeJobs = new Map();

  function waitForIframeReady(timeoutMs = 18000) {
    if (iframeReady && hiddenIframe?.contentWindow) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      iframeReadyResolvers.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  function ensureHiddenIframe(initialPath) {
    if (hiddenIframe && document.body.contains(hiddenIframe)) {
      return hiddenIframe;
    }
    iframeReady = false;
    hiddenIframe = document.createElement('iframe');
    hiddenIframe.id = 'xtm-hidden-messenger';
    Object.assign(hiddenIframe.style, {
      position: 'fixed',
      width: '900px',
      height: '700px',
      left: '-12000px',
      top: '-12000px',
      opacity: '0',
      pointerEvents: 'none',
      border: '0',
      zIndex: '-1'
    });
    hiddenIframe.src = `${FB_ORIGIN}${initialPath}`;
    document.body.appendChild(hiddenIframe);
    return hiddenIframe;
  }

  async function sendViaHiddenIframe(jobId, tweetUrl, contact) {
    const iframe = ensureHiddenIframe(contact.path);
    const isReady = await waitForIframeReady(18000);
    if (!isReady || !iframe.contentWindow) {
      return { success: false, error: 'تعذر تحميل ماسنجر في الخلفية' };
    }

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        pendingIframeJobs.delete(jobId);
        resolve({ success: false, error: 'انتهى وقت الإرسال في ماسنجر' });
      }, 22000);

      pendingIframeJobs.set(jobId, (res) => {
        clearTimeout(timeout);
        pendingIframeJobs.delete(jobId);

        if (res?.needsFullNav) {
          // Reload the hidden iframe directly to that thread URL (still 0 new tabs!)
          iframeReady = false;
          iframe.src = `${FB_ORIGIN}${contact.path}`;
          waitForIframeReady(18000).then((ok) => {
            if (!ok) {
              resolve({ success: false, error: 'تعذر فتح الشات في الخلفية' });
              return;
            }
            const t2 = setTimeout(() => {
              pendingIframeJobs.delete(jobId);
              resolve({ success: false, error: 'انتهى وقت الإرسال بعد فتح الشات' });
            }, 18000);
            pendingIframeJobs.set(jobId, (res2) => {
              clearTimeout(t2);
              pendingIframeJobs.delete(jobId);
              resolve(res2);
            });
            iframe.contentWindow.postMessage(
              { type: 'XTM_IFRAME_SEND', jobId, tweetUrl, contact },
              FB_ORIGIN
            );
          });
          return;
        }

        resolve(res);
      });

      iframe.contentWindow.postMessage(
        { type: 'XTM_IFRAME_SEND', jobId, tweetUrl, contact },
        FB_ORIGIN
      );
    });
  }

  if (IS_TOP) {
    window.addEventListener('message', (e) => {
      if (e.origin !== FB_ORIGIN) return;
      const data = e.data;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'XTM_IFRAME_READY') {
        iframeReady = true;
        const resolvers = iframeReadyResolvers;
        iframeReadyResolvers = [];
        resolvers.forEach((fn) => fn());
      } else if (data.type === 'XTM_IFRAME_RESULT' && data.jobId) {
        const cb = pendingIframeJobs.get(data.jobId);
        if (cb) cb(data);
      }
    });
  }

  // ---------- 4. Hidden Iframe Worker (Runs inside the invisible Messenger iframe) ----------
  if (IS_HIDDEN_IFRAME) {
    // Announce readiness once composer appears (or after brief boot)
    (async () => {
      await waitForComposer(15000);
      await sleep(50);
      window.top.postMessage({ type: 'XTM_IFRAME_READY' }, FB_ORIGIN);
    })();

    window.addEventListener('message', (e) => {
      if (e.origin !== FB_ORIGIN) return;
      const data = e.data;
      if (!data || data.type !== 'XTM_IFRAME_SEND') return;

      sendQueue = sendQueue.then(async () => {
        const res = await handleSendInSpa(data.tweetUrl, data.contact);
        window.top.postMessage(
          { type: 'XTM_IFRAME_RESULT', jobId: data.jobId, ...res },
          FB_ORIGIN
        );
      });
    });
  }

  // ---------- 4B. Offscreen Iframe Worker (Runs when ZERO facebook.com tabs are open) ----------
  if (IS_OFFSCREEN_IFRAME) {
    (async () => {
      if (isLoginPage()) {
        chrome.runtime.sendMessage({ type: 'OFFSCREEN_IFRAME_READY', loggedIn: false }).catch(() => {});
        return;
      }
      const ready = await waitForComposer(14000);
      await sleep(250);
      chrome.runtime.sendMessage({
        type: 'OFFSCREEN_IFRAME_READY',
        loggedIn: Boolean(ready.composer) && !isLoginPage()
      }).catch(() => {});
    })();

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg.type === 'OFFSCREEN_SEND_IN_SPA') {
        sendQueue = sendQueue
          .then(() => handleSendInSpa(msg.tweetUrl, msg.contact))
          .then((res) => sendResponse(res))
          .catch((err) => sendResponse({ success: false, error: err?.message || String(err) }));
        return true;
      }
      return false;
    });
  }

  // ---------- 5. Tab-Level Pending Job (Fallback path) ----------
  async function executePendingJob(job) {
    const ready = await waitForComposer(24000);
    if (ready.error) {
      await chrome.runtime.sendMessage({
        type: 'JOB_COMPLETE',
        success: false,
        error: ready.error,
        keepTabOpen: ready.error.includes('دخول') || ready.error.includes('PIN')
      });
      return;
    }

    await sleep(160);
    const result = await sendTextInCurrentThread(job.tweetUrl, job.autoSend !== false);
    await chrome.runtime.sendMessage({
      type: 'JOB_COMPLETE',
      success: Boolean(result.success),
      error: result.error || null,
      keepTabOpen: Boolean(result.keepTabOpen)
    });
  }

  async function checkPendingJob() {
    if (!IS_TOP) return;
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'GET_PENDING_JOB' });
      if (resp?.ok && resp.job) {
        sendQueue = sendQueue.then(() => executePendingJob(resp.job));
      }
    } catch (_) {}
  }

  if (IS_TOP) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg.type === 'FORCE_SYNC') {
        syncChatsNow(true);
        sendResponse({ ok: true });
        return false;
      }

      if (msg.type === 'SEND_IN_SPA') {
        sendQueue = sendQueue
          .then(() => handleSendInSpa(msg.tweetUrl, msg.contact))
          .then((res) => sendResponse(res))
          .catch((err) => sendResponse({ success: false, error: err?.message || String(err) }));
        return true;
      }

      if (msg.type === 'WARMUP_HIDDEN_IFRAME') {
        if (!location.pathname.startsWith('/messages')) {
          ensureHiddenIframe(msg.initialPath || '/messages/');
        }
        sendResponse({ ok: true });
        return false;
      }

      if (msg.type === 'SEND_VIA_HIDDEN_IFRAME') {
        sendQueue = sendQueue
          .then(() => sendViaHiddenIframe(msg.jobId, msg.tweetUrl, msg.contact))
          .then((res) => sendResponse(res))
          .catch((err) => sendResponse({ success: false, error: err?.message || String(err) }));
        return true;
      }

      return false;
    });

    checkPendingJob();
  }

  // Passive chat auto-sync whenever on /messages
  scheduleSync(1600);
  const observer = new MutationObserver(() => {
    if (location.pathname.startsWith('/messages')) {
      scheduleSync(1200);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
})();
