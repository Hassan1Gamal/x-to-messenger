// X to Messenger — Popup UI Controller

let state = {
  contacts: [],
  lastSyncAt: null,
  settings: { autoSend: true, showQuickBar: true }
};

const syncStatusEl = document.getElementById('syncStatus');
const syncBtn = document.getElementById('syncBtn');
const autoSendToggle = document.getElementById('autoSendToggle');
const quickBarToggle = document.getElementById('quickBarToggle');
const chatCountEl = document.getElementById('chatCount');
const contactsListEl = document.getElementById('contactsList');

const toggleAddBtn = document.getElementById('toggleAddBtn');
const manualForm = document.getElementById('manualForm');
const manualNameInput = document.getElementById('manualName');
const manualUrlInput = document.getElementById('manualUrl');
const cancelAddBtn = document.getElementById('cancelAddBtn');
const formErrorEl = document.getElementById('formError');

function formatTimeAgo(ts) {
  if (!ts) return 'لم يتم المزامنة بعد';
  const mins = Math.floor((Date.now() - ts) / 60000);
  if (mins < 1) return 'آخر تحديث: الآن';
  if (mins < 60) return `آخر تحديث: منذ ${mins} دقيقة`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `آخر تحديث: منذ ${hrs} ساعة`;
  return `آخر تحديث: منذ ${Math.floor(hrs / 24)} يوم`;
}

function render() {
  syncStatusEl.textContent = formatTimeAgo(state.lastSyncAt);
  autoSendToggle.checked = state.settings.autoSend !== false;
  quickBarToggle.checked = state.settings.showQuickBar !== false;
  chatCountEl.textContent = String(state.contacts.length);

  contactsListEl.innerHTML = '';
  if (state.contacts.length === 0) {
    contactsListEl.innerHTML = `
      <div class="empty-state">
        مفيش شاتات محفوظة لسه.<br/>
        دوس على <strong>↻ تحديث الشاتات</strong> عشان يفتح ماسنجر ويسحبهم أوتوماتيك.
      </div>
    `;
    return;
  }

  for (const c of state.contacts) {
    const row = document.createElement('div');
    row.className = 'contact-row';

    const left = document.createElement('div');
    left.className = 'contact-left';

    if (c.avatars && c.avatars[0]) {
      const img = document.createElement('img');
      img.className = 'contact-avatar';
      img.src = c.avatars[0];
      img.alt = c.name;
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => {
        const fb = document.createElement('div');
        fb.className = 'contact-fallback';
        fb.textContent = (c.name || '?').charAt(0).toUpperCase();
        img.replaceWith(fb);
      };
      left.appendChild(img);
    } else {
      const fb = document.createElement('div');
      fb.className = 'contact-fallback';
      fb.textContent = (c.name || '?').charAt(0).toUpperCase();
      left.appendChild(fb);
    }

    const name = document.createElement('span');
    name.className = 'contact-name';
    name.dir = 'auto';
    name.textContent = c.name;
    left.appendChild(name);

    const actions = document.createElement('div');
    actions.className = 'contact-actions';

    const pinBtn = document.createElement('button');
    pinBtn.className = `row-btn ${c.pinned ? 'pinned' : ''}`;
    pinBtn.title = c.pinned ? 'إلغاء التثبيت' : 'تثبيت في المقدمة';
    pinBtn.textContent = c.pinned ? '★' : '☆';
    pinBtn.onclick = async () => {
      c.pinned = !c.pinned;
      const resp = await chrome.runtime.sendMessage({
        type: 'UPDATE_CONTACTS',
        contacts: state.contacts
      });
      if (resp?.ok) {
        state.contacts = resp.contacts;
        render();
      }
    };

    const delBtn = document.createElement('button');
    delBtn.className = 'row-btn delete';
    delBtn.title = 'حذف من القائمة';
    delBtn.textContent = '✕';
    delBtn.onclick = async () => {
      state.contacts = state.contacts.filter((x) => x.id !== c.id);
      const resp = await chrome.runtime.sendMessage({
        type: 'UPDATE_CONTACTS',
        contacts: state.contacts
      });
      if (resp?.ok) {
        state.contacts = resp.contacts;
        render();
      }
    };

    actions.append(pinBtn, delBtn);
    row.append(left, actions);
    contactsListEl.appendChild(row);
  }
}

async function loadState() {
  const resp = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
  if (resp?.ok) {
    state.contacts = resp.contacts || [];
    state.lastSyncAt = resp.lastSyncAt || null;
    state.settings = resp.settings || { autoSend: true };
    render();
  }
}

syncBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'OPEN_SYNC_TAB' });
  window.close();
});

autoSendToggle.addEventListener('change', async () => {
  const autoSend = autoSendToggle.checked;
  state.settings.autoSend = autoSend;
  await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { autoSend }
  });
});

quickBarToggle.addEventListener('change', async () => {
  const showQuickBar = quickBarToggle.checked;
  state.settings.showQuickBar = showQuickBar;
  await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { showQuickBar }
  });
});

toggleAddBtn.addEventListener('click', () => {
  manualForm.classList.toggle('hidden');
  formErrorEl.classList.add('hidden');
});

cancelAddBtn.addEventListener('click', () => {
  manualForm.classList.add('hidden');
  manualForm.reset();
});

manualForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  formErrorEl.classList.add('hidden');

  const name = manualNameInput.value.trim();
  const rawUrl = manualUrlInput.value.trim();

  const match = rawUrl.match(/\/messages\/(?:e2ee\/)?t\/(\d+)/);
  if (!match) {
    formErrorEl.textContent = 'الرابط لازم يكون فيه /messages/t/الرقم أو /messages/e2ee/t/الرقم';
    formErrorEl.classList.remove('hidden');
    return;
  }

  const id = match[1];
  const path = `${match[0]}/`;
  const existingIdx = state.contacts.findIndex((c) => c.id === id);

  if (existingIdx >= 0) {
    state.contacts[existingIdx].name = name;
    state.contacts[existingIdx].path = path;
    state.contacts[existingIdx].manual = true;
    state.contacts[existingIdx].pinned = true;
  } else {
    state.contacts.unshift({
      id,
      path,
      name,
      avatars: [],
      pinned: true,
      manual: true,
      lastSeen: Date.now()
    });
  }

  const resp = await chrome.runtime.sendMessage({
    type: 'UPDATE_CONTACTS',
    contacts: state.contacts
  });
  if (resp?.ok) {
    state.contacts = resp.contacts;
    manualForm.reset();
    manualForm.classList.add('hidden');
    render();
  }
});

loadState();
