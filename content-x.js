// X to Messenger — Content Script for x.com / twitter.com

(() => {
  'use strict';

  const MESSENGER_SVG = `
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <defs>
        <linearGradient id="xtmGrad" x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#0099FF"/>
          <stop offset="55%" stop-color="#A033FF"/>
          <stop offset="100%" stop-color="#FF5280"/>
        </linearGradient>
      </defs>
      <path fill="url(#xtmGrad)" d="M12 2C6.36 2 2 6.13 2 11.7c0 2.91 1.19 5.44 3.14 7.17.16.14.26.35.27.57l.05 1.78c.02.57.61.94 1.13.71l1.98-.87c.17-.08.36-.1.55-.06.91.25 1.87.38 2.88.38 5.64 0 10-4.13 10-9.7C22 6.13 17.64 2 12 2zm6 7.46-2.93 4.67c-.47.74-1.47.92-2.17.4l-2.33-1.75a.6.6 0 0 0-.72 0l-3.15 2.4c-.42.32-.97-.19-.68-.63L8.95 9.88c.47-.74 1.47-.92 2.17-.4l2.33 1.75a.6.6 0 0 0 .72 0l3.15-2.4c.42-.32.97.19.68.63z"/>
    </svg>
  `;

  let lastCapturedTweetUrl = null;
  let lastCapturedAt = 0;
  let toastEl = null;
  let toastHideTimer = null;
  let cachedContacts = null;
  let cachedSendCounts = {};
  let showQuickBar = true;
  let quickBarRaf = null;

  // Pre-load contacts, send frequency, and settings into memory
  chrome.storage.local.get(['contacts', 'sendCounts', 'settings'], (res) => {
    if (Array.isArray(res?.contacts)) cachedContacts = res.contacts;
    if (res?.sendCounts && typeof res.sendCounts === 'object') cachedSendCounts = res.sendCounts;
    showQuickBar = res?.settings?.showQuickBar !== false;
    scheduleQuickBarScan(true);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let shouldRefresh = false;
    if (changes.contacts) {
      cachedContacts = changes.contacts.newValue || [];
      shouldRefresh = true;
    }
    if (changes.sendCounts) {
      cachedSendCounts = changes.sendCounts.newValue || {};
      shouldRefresh = true;
    }
    if (changes.settings) {
      showQuickBar = changes.settings.newValue?.showQuickBar !== false;
      shouldRefresh = true;
    }
    if (shouldRefresh) scheduleQuickBarScan(true);
  });

  function normalizeTweetUrl(rawUrl) {
    if (!rawUrl) return null;
    try {
      const u = new URL(rawUrl, location.origin);
      // Matches /user/status/123, /i/status/123, /i/web/status/123, /user/statuses/123
      const userMatch = u.pathname.match(/^\/([^/]+)\/status(?:es)?\/(\d+)/);
      if (userMatch && userMatch[1] !== 'i') {
        return `https://x.com/${userMatch[1]}/status/${userMatch[2]}`;
      }
      const anyMatch = u.pathname.match(/\/status(?:es)?\/(\d+)/);
      if (anyMatch) {
        return `https://x.com/i/status/${anyMatch[1]}`;
      }
    } catch (_) {}
    return null;
  }

  function extractTweetUrlFromContainer(container) {
    if (!container) return null;
    const links = Array.from(container.querySelectorAll('a[href*="/status"]'));

    // 1. Prefer the main tweet's timestamp link (avoids quoted-tweet links)
    for (const a of links) {
      if (a.querySelector('time')) {
        const nestedQuote = a.closest('div[role="link"]');
        if (!nestedQuote || !container.contains(nestedQuote)) {
          const normalized = normalizeTweetUrl(a.getAttribute('href') || a.href);
          if (normalized) return normalized;
        }
      }
    }

    // 2. Fallback: any link wrapping <time>
    const timeEl = container.querySelector('time');
    const timeAnchor = timeEl?.closest('a');
    if (timeAnchor) {
      const normalized = normalizeTweetUrl(timeAnchor.getAttribute('href') || timeAnchor.href);
      if (normalized) return normalized;
    }

    // 3. Fallback: first /status/ link inside the container
    for (const a of links) {
      const normalized = normalizeTweetUrl(a.getAttribute('href') || a.href);
      if (normalized) return normalized;
    }
    return null;
  }

  function captureTweetFromEvent(e) {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
    for (const node of path) {
      if (!(node instanceof Element)) continue;
      if (node.tagName === 'ARTICLE' || node.getAttribute('data-testid') === 'cellInnerDiv') {
        const url = extractTweetUrlFromContainer(node);
        if (url) {
          lastCapturedTweetUrl = url;
          lastCapturedAt = Date.now();
          return;
        }
      }
    }
  }

  // Capture the tweet URL on any interaction (pointerdown, mousedown, click)
  document.addEventListener('pointerdown', captureTweetFromEvent, true);
  document.addEventListener('mousedown', captureTweetFromEvent, true);
  document.addEventListener('click', captureTweetFromEvent, true);

  function findTweetUrlNearMenu(menu) {
    if (!(menu instanceof HTMLElement)) return null;
    const rect = menu.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;

    // Check elements directly underneath the menu
    const under = document.elementsFromPoint(cx, cy);
    for (const el of under) {
      const container = el.closest?.('article') || el.closest?.('[data-testid="cellInnerDiv"]');
      if (container) {
        const url = extractTweetUrlFromContainer(container);
        if (url) return url;
      }
    }

    // Fallback: closest visible article vertically to the menu
    const articles = Array.from(document.querySelectorAll('article'));
    let bestUrl = null;
    let bestDist = Infinity;
    for (const art of articles) {
      const r = art.getBoundingClientRect();
      if (r.height === 0) continue;
      const dist =
        cy >= r.top && cy <= r.bottom
          ? 0
          : Math.min(Math.abs(cy - r.top), Math.abs(cy - r.bottom));
      if (dist < bestDist) {
        const url = extractTweetUrlFromContainer(art);
        if (url) {
          bestDist = dist;
          bestUrl = url;
        }
      }
    }
    return bestUrl;
  }

  async function resolveTweetUrl(menu, copyLinkItem) {
    // Layer 1: freshly captured from user click on the tweet/share button
    if (lastCapturedTweetUrl && Date.now() - lastCapturedAt < 5000) {
      return lastCapturedTweetUrl;
    }

    // Layer 2: tweet directly under/near the open Share menu
    const nearMenu = findTweetUrlNearMenu(menu);
    if (nearMenu) return nearMenu;

    // Layer 3: current page URL if viewing a single tweet
    const fromLocation = normalizeTweetUrl(location.href);
    if (fromLocation) return fromLocation;

    // Layer 4 (100% fallback): trigger X's native "Copy link" and read clipboard
    if (copyLinkItem instanceof HTMLElement) {
      try {
        copyLinkItem.click();
        await new Promise((r) => setTimeout(r, 180));
        const clip = await navigator.clipboard.readText();
        const fromClip = normalizeTweetUrl(clip);
        if (fromClip) return fromClip;
      } catch (_) {}
    }

    return null;
  }

  // Toast helper
  function showToast(text, variant = 'loading', autoHideMs = 0) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'xtm-toast';
      document.body.appendChild(toastEl);
    }
    clearTimeout(toastHideTimer);
    toastEl.className = 'xtm-toast';
    if (variant === 'success') toastEl.classList.add('xtm-toast-success');
    if (variant === 'error') toastEl.classList.add('xtm-toast-error');

    toastEl.innerHTML = '';
    if (variant === 'loading') {
      const sp = document.createElement('span');
      sp.className = 'xtm-spinner';
      toastEl.appendChild(sp);
    }
    const label = document.createElement('span');
    label.textContent = text;
    toastEl.appendChild(label);

    requestAnimationFrame(() => {
      toastEl.classList.add('xtm-toast-visible');
    });

    if (autoHideMs > 0) {
      toastHideTimer = setTimeout(() => {
        toastEl?.classList.remove('xtm-toast-visible');
      }, autoHideMs);
    }
  }

  // Listen for background send results
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'SEND_RESULT') {
      if (msg.success) {
        const label = msg.autoSend
          ? `✓ اتبعت لـ ${msg.contactName}`
          : `✓ جاهز في شات ${msg.contactName}`;
        showToast(label, 'success', 1100);
      } else {
        showToast(`⚠️ ${msg.error || 'حصل خطأ أثناء الإرسال'}`, 'error', 4000);
      }
    }
  });

  function closeXDropdown() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    const layers = document.getElementById('layers');
    const backdrop = layers?.querySelector('div[data-testid="Dropdown"]')?.parentElement?.previousElementSibling;
    if (backdrop instanceof HTMLElement) {
      backdrop.click();
    }
  }

  function createAvatarElement(contact) {
    const wrap = document.createElement('div');
    wrap.className = 'xtm-avatar-wrap';

    const avatars = (contact.avatars || []).filter(Boolean);
    if (avatars.length >= 2) {
      const grp = document.createElement('div');
      grp.className = 'xtm-avatar-group';
      for (let i = 0; i < 2; i++) {
        const img = document.createElement('img');
        img.src = avatars[i];
        img.alt = contact.name;
        img.referrerPolicy = 'no-referrer';
        grp.appendChild(img);
      }
      wrap.appendChild(grp);
    } else if (avatars.length === 1) {
      const img = document.createElement('img');
      img.className = 'xtm-avatar';
      img.src = avatars[0];
      img.alt = contact.name;
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => {
        img.replaceWith(createFallbackAvatar(contact.name));
      };
      wrap.appendChild(img);
    } else {
      wrap.appendChild(createFallbackAvatar(contact.name));
    }

    if (contact.pinned) {
      const pin = document.createElement('span');
      pin.className = 'xtm-pin-badge';
      pin.textContent = '★';
      pin.title = 'مثبّت';
      wrap.appendChild(pin);
    }

    return wrap;
  }

  function createFallbackAvatar(name) {
    const el = document.createElement('div');
    el.className = 'xtm-avatar-fallback';
    const firstChar = (name || '?').trim().charAt(0).toUpperCase();
    el.textContent = firstChar || '?';
    return el;
  }

  async function openMessengerPicker(tweetUrl) {
    // Remove any existing modal
    document.querySelector('.xtm-backdrop')?.remove();

    // Start pre-warming hidden Messenger iframe immediately while user picks a person
    chrome.runtime.sendMessage({ type: 'WARMUP_MESSENGER' }).catch(() => {});

    let contacts = cachedContacts;
    if (!Array.isArray(contacts)) {
      try {
        const state = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
        contacts = state?.contacts || [];
        cachedContacts = contacts;
      } catch (_) {
        showToast('⚠️ اعمل Refresh (F5) للصفحة بعد تحديث الإضافة', 'error', 4000);
        return;
      }
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'xtm-backdrop';

    const modal = document.createElement('div');
    modal.className = 'xtm-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', 'Send in Messenger');

    // Header
    const header = document.createElement('div');
    header.className = 'xtm-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'xtm-title-wrap';
    titleWrap.innerHTML = `${MESSENGER_SVG}<h2 class="xtm-title">Send in Messenger</h2>`;

    const actions = document.createElement('div');
    actions.className = 'xtm-header-actions';

    const syncBtn = document.createElement('button');
    syncBtn.className = 'xtm-icon-btn';
    syncBtn.title = 'تحديث شاتات ماسنجر (Sync)';
    syncBtn.textContent = '↻';
    syncBtn.onclick = () => {
      chrome.runtime.sendMessage({ type: 'OPEN_SYNC_TAB' });
      backdrop.remove();
      showToast('افتح ماسنجر ثانية وهيسحب شاتاتك أوتوماتيك', 'loading', 3500);
    };

    const closeBtn = document.createElement('button');
    closeBtn.className = 'xtm-icon-btn';
    closeBtn.title = 'إغلاق';
    closeBtn.textContent = '✕';
    closeBtn.onclick = () => backdrop.remove();

    actions.append(syncBtn, closeBtn);
    header.append(titleWrap, actions);
    modal.appendChild(header);

    // Body
    if (contacts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'xtm-empty';
      empty.innerHTML = `
        <p class="xtm-empty-title">لسه مفيش شاتات ماسنجر محفوظة</p>
        <p class="xtm-empty-desc">دوس على الزرار ده عشان يفتحلك ماسنجر فيسبوك ويسحب شاتاتك وصورهم أوتوماتيك في ثانية.</p>
      `;
      const btn = document.createElement('button');
      btn.className = 'xtm-primary-btn';
      btn.textContent = 'جلب شاتات ماسنجر (Sync Chats)';
      btn.onclick = () => {
        chrome.runtime.sendMessage({ type: 'OPEN_SYNC_TAB' });
        backdrop.remove();
      };
      empty.appendChild(btn);
      modal.appendChild(empty);
    } else {
      let searchInput = null;
      if (contacts.length > 6) {
        const searchWrap = document.createElement('div');
        searchWrap.className = 'xtm-search-wrap';
        searchInput = document.createElement('input');
        searchInput.className = 'xtm-search';
        searchInput.type = 'text';
        searchInput.placeholder = 'ابحث عن شخص أو جروب...';
        searchInput.dir = 'auto';
        searchWrap.appendChild(searchInput);
        modal.appendChild(searchWrap);
      }

      const grid = document.createElement('div');
      grid.className = 'xtm-grid';

      // Optional message box (sent right underneath the tweet link)
      const noteWrap = document.createElement('div');
      noteWrap.className = 'xtm-note-wrap';
      const noteInput = document.createElement('textarea');
      noteInput.className = 'xtm-note-input';
      noteInput.rows = 2;
      noteInput.dir = 'auto';
      noteInput.placeholder = 'اكتب رسالة مع التويتة... (اختياري)';
      noteWrap.appendChild(noteInput);

      const renderList = (filterText = '') => {
        grid.innerHTML = '';
        const q = filterText.trim().toLowerCase();
        const filtered = q
          ? contacts.filter((c) => c.name.toLowerCase().includes(q))
          : contacts;

        if (filtered.length === 0) {
          grid.style.display = 'block';
          grid.innerHTML = `<div style="text-align:center;color:#b0b3b8;padding:24px 0;font-size:13px;">مفيش نتائج لـ "${filterText}"</div>`;
          return;
        }
        grid.style.display = 'grid';

        for (const contact of filtered) {
          const card = document.createElement('button');
          card.className = 'xtm-contact';
          card.type = 'button';
          card.title = contact.name;

          card.appendChild(createAvatarElement(contact));

          const nameEl = document.createElement('span');
          nameEl.className = 'xtm-contact-name';
          nameEl.dir = 'auto';
          nameEl.textContent = contact.name;
          card.appendChild(nameEl);

          card.onclick = async () => {
            const note = noteInput.value.trim();
            const payloadText = note ? `${tweetUrl}\n${note}` : tweetUrl;
            backdrop.remove();
            const jobId = `job_${Date.now()}`;
            showToast(`جاري إرسال التويتة إلى ${contact.name}...`, 'loading', 0);
            const resp = await chrome.runtime.sendMessage({
              type: 'SEND_TWEET',
              tweetUrl: payloadText,
              contact,
              jobId
            });
            if (!resp?.ok) {
              showToast(`⚠️ ${resp?.error || 'فشل بدء الإرسال'}`, 'error', 4500);
            }
          };

          grid.appendChild(card);
        }
      };

      renderList();
      if (searchInput) {
        searchInput.addEventListener('input', () => renderList(searchInput.value));
      }
      modal.appendChild(grid);
      modal.appendChild(noteWrap);
    }

    // Footer with tweet link preview
    const footer = document.createElement('div');
    footer.className = 'xtm-footer';
    const preview = document.createElement('span');
    preview.className = 'xtm-tweet-preview';
    preview.textContent = tweetUrl;
    footer.appendChild(preview);
    modal.appendChild(footer);

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    // Close on backdrop click or Escape
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    const onEsc = (e) => {
      if (e.key === 'Escape') {
        backdrop.remove();
        document.removeEventListener('keydown', onEsc);
      }
    };
    document.addEventListener('keydown', onEsc);
  }

  // Inject "Send in Messenger" right next to "Copy link" in X's Share dropdown
  function tryInjectIntoMenu(menu) {
    if (!(menu instanceof HTMLElement)) return;
    if (menu.querySelector('[data-xtm-item="1"]')) return;

    const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
    const copyLinkItem = items.find((el) => {
      const txt = (el.textContent || '').trim().toLowerCase();
      return txt === 'copy link' || txt.includes('copy link') || txt.includes('نسخ الرابط');
    });

    if (!copyLinkItem) return;

    const btn = document.createElement('div');
    btn.setAttribute('role', 'menuitem');
    btn.setAttribute('tabindex', '0');
    btn.setAttribute('data-xtm-item', '1');
    btn.className = 'xtm-menuitem';
    btn.innerHTML = `
      <span class="xtm-menuitem-icon">${MESSENGER_SVG}</span>
      <span>Send in Messenger</span>
    `;

    // Snapshot the tweet URL the instant the Share menu appears (never misses!)
    const snapshottedUrl =
      (lastCapturedTweetUrl && Date.now() - lastCapturedAt < 5000 ? lastCapturedTweetUrl : null) ||
      findTweetUrlNearMenu(menu) ||
      normalizeTweetUrl(location.href);

    let activated = false;
    const activate = async (e) => {
      if (activated) return;
      activated = true;
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }

      const tweetUrl = snapshottedUrl || (await resolveTweetUrl(menu, copyLinkItem));
      closeXDropdown();
      if (!tweetUrl) {
        showToast('⚠️ معرفتش أجيب رابط التويتة — جرب تاني', 'error', 3500);
        return;
      }
      openMessengerPicker(tweetUrl);
    };

    // Fire immediately on pointerdown/mousedown so X's dropdown can NEVER swallow the click
    btn.addEventListener('pointerdown', activate, true);
    btn.addEventListener('mousedown', activate, true);
    btn.addEventListener('click', activate, true);
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') activate(e);
    });

    copyLinkItem.insertAdjacentElement('afterend', btn);
  }

  // ---------- Inline Quick-Send Bar (Top Frequent Contacts right next to Share) ----------
  function getTopQuickContacts(limit = 3) {
    if (!Array.isArray(cachedContacts) || cachedContacts.length === 0) return [];
    const indexed = cachedContacts.map((c, idx) => ({
      contact: c,
      count: cachedSendCounts[c.id] || 0,
      idx
    }));
    indexed.sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      if (a.contact.pinned && !b.contact.pinned) return -1;
      if (!a.contact.pinned && b.contact.pinned) return 1;
      return a.idx - b.idx;
    });
    return indexed.slice(0, limit).map((x) => x.contact);
  }

  function buildQuickBar(article, topContacts) {
    const bar = document.createElement('div');
    bar.className = 'xtm-quick-bar';
    bar.setAttribute('data-xtm-quickbar', '1');

    for (const contact of topContacts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'xtm-quick-btn';
      btn.setAttribute('data-tooltip', contact.name);
      btn.setAttribute('aria-label', `Send in Messenger to ${contact.name}`);

      const avatarUrl = (contact.avatars || []).find(Boolean);
      if (avatarUrl) {
        const img = document.createElement('img');
        img.src = avatarUrl;
        img.alt = contact.name;
        img.referrerPolicy = 'no-referrer';
        img.onerror = () => {
          img.remove();
          btn.textContent = (contact.name || '?').trim().charAt(0).toUpperCase();
        };
        btn.appendChild(img);
      } else {
        btn.textContent = (contact.name || '?').trim().charAt(0).toUpperCase();
      }

      const quickSend = async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') {
          e.stopImmediatePropagation();
        }
        const tweetUrl = extractTweetUrlFromContainer(article) || normalizeTweetUrl(location.href);
        if (!tweetUrl) {
          showToast('⚠️ معرفتش أجيب رابط التويتة', 'error', 2800);
          return;
        }
        btn.classList.add('xtm-quick-sent');
        setTimeout(() => btn.classList.remove('xtm-quick-sent'), 900);

        const jobId = `job_${Date.now()}`;
        showToast(`جاري الإرسال لـ ${contact.name}...`, 'loading', 0);
        try {
          const resp = await chrome.runtime.sendMessage({
            type: 'SEND_TWEET',
            tweetUrl,
            contact,
            jobId
          });
          if (!resp?.ok) {
            showToast(`⚠️ ${resp?.error || 'فشل الإرسال'}`, 'error', 3800);
          }
        } catch (_) {
          showToast('⚠️ اعمل Refresh (F5) للصفحة بعد تحديث الإضافة', 'error', 4000);
        }
      };

      btn.addEventListener('click', quickSend, true);
      bar.appendChild(btn);
    }

    return bar;
  }

  function injectQuickBars(forceRebuild = false) {
    if (forceRebuild) {
      document.querySelectorAll('.xtm-quick-bar').forEach((el) => el.remove());
    }
    if (!showQuickBar) return;

    const topContacts = getTopQuickContacts(3);
    if (topContacts.length === 0) return;

    const articles = document.querySelectorAll('article');
    for (const article of articles) {
      if (article.querySelector('.xtm-quick-bar')) continue;
      const shareBtn = article.querySelector(
        'button[aria-label="Share"], button[aria-label="Share post"], button[aria-label*="مشاركة"]'
      );
      if (!shareBtn) continue;

      const bar = buildQuickBar(article, topContacts);
      shareBtn.insertAdjacentElement('afterend', bar);
    }
  }

  function scheduleQuickBarScan(forceRebuild = false) {
    if (forceRebuild) {
      if (quickBarRaf) cancelAnimationFrame(quickBarRaf);
      quickBarRaf = requestAnimationFrame(() => {
        quickBarRaf = null;
        injectQuickBars(true);
      });
      return;
    }
    if (quickBarRaf) return;
    quickBarRaf = requestAnimationFrame(() => {
      quickBarRaf = null;
      injectQuickBars(false);
    });
  }

  const observer = new MutationObserver((mutations) => {
    let sawArticle = false;
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.getAttribute('role') === 'menu') {
          tryInjectIntoMenu(node);
        } else {
          const menus = node.querySelectorAll?.('[role="menu"]');
          if (menus) menus.forEach(tryInjectIntoMenu);
        }
        if (node.tagName === 'ARTICLE' || node.querySelector?.('article')) {
          sawArticle = true;
        }
      }
    }
    if (sawArticle) scheduleQuickBarScan(false);
  });

  observer.observe(document.body, { childList: true, subtree: true });
  scheduleQuickBarScan(false);

  // Eagerly pre-warm hidden Messenger iframe on any open facebook.com tab as soon as X loads
  setTimeout(() => {
    chrome.runtime.sendMessage({ type: 'WARMUP_MESSENGER' }).catch(() => {});
  }, 300);
})();
