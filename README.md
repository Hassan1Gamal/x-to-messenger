# X to Messenger — Quick Share

A lightweight Chrome/Chromium Extension (Manifest V3) that lets you share posts from **X (Twitter)** directly to your **Facebook Messenger** chats (including End-to-End Encrypted chats & group chats) in **1 click** — without copying links, switching tabs, or leaving X.

## Features

- **1-Click Inline Quick-Send Bar:** Shows mini circular avatars of your **top 3 most-messaged contacts** right next to the Share button on every tweet — click an avatar to send immediately without even opening the Share menu (automatically learns who you message most!).
- **Native Share Menu Integration:** Adds a **Send in Messenger** button right below `Copy link` inside X's Share dropdown.
- **Messenger-Style Contact Picker:** Displays your Messenger chats with circular avatars, dual overlapping group avatars, search, and pinned favorites (`★`).
- **Optional Message Box:** Attach a custom note right underneath the tweet link before sending.
- **Auto-Sync Contacts:** Automatically syncs your recent Messenger chats (names, avatars, and E2EE/group thread IDs) whenever you open `facebook.com/messages`.
- **Ultra-Fast, Zero-New-Tab Sending (< 0.5s):**
  - Reuses any open `facebook.com/messages` tab via instant SPA switching, **or** uses a pre-warmed invisible same-origin iframe inside any open `facebook.com` tab (Home, Reels, Profile, etc.).
  - Uses `MutationObserver` (immune to Chrome's background-tab throttling) so messages send in under half a second without interrupting what you're doing.
  - Automatically falls back to a quick background tab if Facebook is completely closed.
- **Cross-Platform:** 100% pure web technologies (HTML/CSS/JS) — works identically on **macOS, Windows, and Linux** in Chrome, Brave, Arc, Edge, and any Chromium browser.

## Installation (Windows / macOS / Linux)

1. Download & unzip `x-to-messenger.zip` (or clone this repo).
2. Open your browser and go to `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the extracted `x-to-messenger` folder.

## Quick Start

1. Open `https://www.facebook.com/messages` once (or click the extension icon → **↻ تحديث الشاتات**) so it auto-syncs your chats.
2. Refresh `x.com`.
3. On any tweet, click **Share → Send in Messenger**, optionally type a note, and click any contact's avatar to send immediately.
4. *(Tip)* Pin your most frequent chats (`★`) from the extension popup so they always appear first.

## Privacy

Everything runs **100% locally in your browser**. No external servers, no analytics, no third-party APIs — your synced chat list is stored strictly in `chrome.storage.local`.
