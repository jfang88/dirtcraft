// DirtCraft Moonstone Miner — Toolbar Popup Script

const statusEl = document.getElementById('tab-status');

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function ensureContentScriptsInjected(tabId) {
  const ping = await new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: 'GET_HUD_STATE' }, (res) => {
      if (chrome.runtime.lastError) {
        resolve(null);
      } else {
        resolve(res);
      }
    });
  });

  if (ping && ping.ok) return ping;

  // Dynamically inject into pre-existing tabs so user doesn't have to reload the game!
  await chrome.scripting.insertCSS({
    target: { tabId },
    files: ['content/overlay.css']
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content/detector.js', 'content/miner-engine.js', 'content/overlay.js']
  });

  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: 'GET_HUD_STATE' }, (res) => {
      resolve(res || null);
    });
  });
}

async function refreshStatus() {
  try {
    const tab = await getActiveTab();
    if (!tab?.id || !tab.url || tab.url.startsWith('chrome://')) {
      statusEl.textContent = 'Open a browser game tab to activate DirtCraft Miner.';
      return;
    }

    chrome.tabs.sendMessage(tab.id, { type: 'GET_HUD_STATE' }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        statusEl.textContent = 'Ready to inject HUD on active tab.';
        return;
      }
      if (res.running) {
        statusEl.textContent = `Active: Strip-mining (${res.stats?.blocksMined || 0} blocks mined)`;
      } else if (res.hudVisible) {
        statusEl.textContent = `HUD open on tab (${res.stats?.oresFound || 0} Moonstone hits)`;
      } else {
        statusEl.textContent = 'HUD hidden. Click below or press Alt+M.';
      }
    });
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  }
}

document.getElementById('btn-toggle-hud').addEventListener('click', async () => {
  try {
    const tab = await getActiveTab();
    if (!tab?.id) return;
    await ensureContentScriptsInjected(tab.id);
    chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_HUD', visible: true }, () => {
      window.close();
    });
  } catch (err) {
    statusEl.textContent = `Cannot inject on this page: ${err.message}`;
  }
});

document.getElementById('btn-start-stop').addEventListener('click', async () => {
  try {
    const tab = await getActiveTab();
    if (!tab?.id) return;
    await ensureContentScriptsInjected(tab.id);
    chrome.tabs.sendMessage(tab.id, { type: 'POPUP_START_STOP' }, () => {
      window.close();
    });
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  }
});

document.getElementById('btn-scan').addEventListener('click', async () => {
  try {
    const tab = await getActiveTab();
    if (!tab?.id) return;
    await ensureContentScriptsInjected(tab.id);
    chrome.tabs.sendMessage(tab.id, { type: 'POPUP_SCAN_NOW' }, () => {
      window.close();
    });
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  }
});

refreshStatus();
