// DirtCraft Moonstone Strip-Miner — Background Service Worker
// Handles tab frame capture, Chrome DevTools Protocol (CDP) trusted input, and Vision LLM calls.

const attachedTabs = new Set();

const KEY_MAP = {
  KeyW: { key: 'w', code: 'KeyW', vk: 87 },
  KeyA: { key: 'a', code: 'KeyA', vk: 65 },
  KeyS: { key: 's', code: 'KeyS', vk: 83 },
  KeyD: { key: 'd', code: 'KeyD', vk: 68 },
  Space: { key: ' ', code: 'Space', vk: 32 },
  ShiftLeft: { key: 'Shift', code: 'ShiftLeft', vk: 16 }
};

chrome.debugger.onDetach.addListener((source) => {
  if (source && source.tabId) {
    attachedTabs.delete(source.tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId);
});

async function ensureDebuggerAttached(tabId) {
  if (attachedTabs.has(tabId)) return true;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    attachedTabs.add(tabId);
    return true;
  } catch (err) {
    // Already attached or user declined
    if (String(err?.message || '').includes('Already attached')) {
      attachedTabs.add(tabId);
      return true;
    }
    return false;
  }
}

async function detachDebugger(tabId) {
  if (!attachedTabs.has(tabId)) return;
  try {
    await chrome.debugger.detach({ tabId });
  } catch (_) {
    // Ignore detach errors
  } finally {
    attachedTabs.delete(tabId);
  }
}

async function dispatchCdpKey(tabId, action, codeName) {
  const ok = await ensureDebuggerAttached(tabId);
  if (!ok) return { ok: false, error: 'CDP attach unavailable' };

  const info = KEY_MAP[codeName] || { key: codeName, code: codeName, vk: 0 };
  const type = action === 'down' ? 'keyDown' : 'keyUp';
  const params = {
    type,
    key: info.key,
    code: info.code,
    windowsVirtualKeyCode: info.vk,
    nativeVirtualKeyCode: info.vk
  };
  if (action === 'down' && info.key.length === 1) {
    params.text = info.key;
    params.unmodifiedText = info.key;
  }
  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', params);
  return { ok: true };
}

async function dispatchCdpMouse(tabId, payload) {
  const ok = await ensureDebuggerAttached(tabId);
  if (!ok) return { ok: false, error: 'CDP attach unavailable' };

  const {
    type, // 'mousePressed' | 'mouseReleased' | 'mouseMoved'
    x = 400,
    y = 300,
    button = 'left',
    clickCount = 1
  } = payload;

  const buttonsMask = button === 'right' ? 2 : button === 'middle' ? 4 : 1;
  const params = {
    type,
    x: Math.round(x),
    y: Math.round(y),
    button: type === 'mouseMoved' ? 'none' : button,
    buttons: type === 'mouseReleased' ? 0 : buttonsMask,
    clickCount: type === 'mouseMoved' ? 0 : clickCount
  };

  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', params);
  return { ok: true };
}

const VISION_SYSTEM_PROMPT = `You are a vision system for an underground 3D voxel mining game.
Important world rules:
- The character is 2 blocks tall: the player's feet register at Y = -86 on the HUD, while Moonstone Ore spawns at Y = -85 (eye/head level in the upper block of the tunnel).
- Hostile underground monsters may appear or attack the player.
Inspect the screenshot carefully:
1. Ignore the player's held pickaxe/tool in the bottom-right corner, hotbar at the bottom, and any extension HUD panels.
2. Look inside the 3D stone tunnel (especially at eye/upper-wall level Y = -85) for Moonstone Ore: glowing icy-blue, cyan, or pale white-blue crystal speckles embedded in grey stone blocks.
3. Check for any hostile monsters/creatures in view or red damage indicators on screen.
4. Read the player's feet Y coordinate if a coordinate HUD is drawn on the canvas (expected around -86, or -85 when jumping).
Respond ONLY with valid JSON matching this exact structure:
{
  "found": boolean,
  "confidence": number,
  "x": number | null,
  "y": number | null,
  "direction": string,
  "monsterDetected": boolean,
  "monsterX": number | null,
  "monsterY": number | null,
  "monsterDirection": string,
  "yLevel": number | null,
  "notes": string
}
Where "x"/"y" and "monsterX"/"monsterY" are normalized [0.0 to 1.0] screen coordinates (0.5, 0.5 is the center crosshair; x < 0.5 is left, x > 0.5 is right, y < 0.5 is up, y > 0.5 is down).`;


function extractJsonObject(rawText) {
  if (!rawText) throw new Error('Empty LLM response');
  const cleaned = rawText.replace(/```json\s*/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`Could not parse JSON from LLM output: ${rawText.slice(0, 140)}`);
  }
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function analyzeWithVisionLLM(dataUrl, settings) {
  const provider = settings.llmProvider || 'gemini';
  const apiKey = (settings.llmApiKey || '').trim();
  const base64Data = dataUrl.replace(/^data:image\/\w+;base64,/, '');
  const mimeMatch = dataUrl.match(/^data:(image\/\w+);base64,/);
  const mimeType = mimeMatch ? mimeMatch[1] : 'image/png';

  if (provider === 'gemini') {
    if (!apiKey) throw new Error('Missing Gemini API key in settings.');
    const model = (settings.llmModel || 'gemini-2.5-flash').trim();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: VISION_SYSTEM_PROMPT },
              { inline_data: { mime_type: mimeType, data: base64Data } }
            ]
          }
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json'
        }
      })
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 180)}`);
    }
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n') || '';
    return extractJsonObject(text);
  }

  // OpenAI-compatible provider (OpenAI, OpenRouter, local Ollama / vLLM)
  const baseUrl = (settings.llmBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = (settings.llmModel || 'gpt-4o-mini').trim();
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.1,
      messages: [
        { role: 'system', content: VISION_SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Analyze this underground tunnel frame at level -86 for Moonstone Ore and Y-coordinate.' },
            { type: 'image_url', image_url: { url: dataUrl, detail: 'low' } }
          ]
        }
      ]
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Vision API HTTP ${res.status}: ${errText.slice(0, 180)}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  return extractJsonObject(text);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = message.tabId || sender?.tab?.id;

  (async () => {
    try {
      switch (message.type) {
        case 'CAPTURE_TAB': {
          const windowId = sender?.tab?.windowId ?? chrome.windows.WINDOW_ID_CURRENT;
          const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
          sendResponse({ ok: true, dataUrl });
          break;
        }

        case 'CDP_ATTACH': {
          if (!tabId) throw new Error('No active tabId');
          const ok = await ensureDebuggerAttached(tabId);
          sendResponse({ ok });
          break;
        }

        case 'CDP_DETACH': {
          if (tabId) await detachDebugger(tabId);
          sendResponse({ ok: true });
          break;
        }

        case 'CDP_KEY': {
          if (!tabId) throw new Error('No active tabId');
          const result = await dispatchCdpKey(tabId, message.action, message.code);
          sendResponse(result);
          break;
        }

        case 'CDP_MOUSE': {
          if (!tabId) throw new Error('No active tabId');
          const result = await dispatchCdpMouse(tabId, message.payload || {});
          sendResponse(result);
          break;
        }

        case 'VISION_LLM_ANALYZE': {
          const analysis = await analyzeWithVisionLLM(message.dataUrl, message.settings || {});
          sendResponse({ ok: true, analysis });
          break;
        }

        default:
          sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();

  return true; // Keep async message channel open
});
