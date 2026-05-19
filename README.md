# YouTube View Filter

A browser extension that hides YouTube videos and streams based on view count.

## Features

- Hide videos below or above a selected view threshold.
- Filter YouTube home feed, watch sidebar, and search results.
- Supports multiple compact number formats.
- Stores settings locally in the browser.

## Manual Installation

### Chrome / Chromium

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Click **Load unpacked**.
4. Select this project folder.

### Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on**.
3. Select `manifest.json` from this project folder.

## Permissions

The extension only runs on `https://www.youtube.com/*` and uses browser storage for local settings.
