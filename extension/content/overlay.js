// DirtCraft Moonstone Strip-Miner — Content Script & Interactive HUD Overlay
// Press Alt+M on any game tab (or click "Toggle HUD" in the extension popup) to open.

(function () {
  'use strict';

  if (window.__dirtCraftOverlayLoaded) return;
  window.__dirtCraftOverlayLoaded = true;

  const STORAGE_KEY = 'dirtcraft_miner_settings_v1';

  let rootEl = null;
  let hudPanel = null;
  let targetCanvas = null;
  let hudVisible = false;
  let clearTargetTimer = null;

  const controller = new window.DirtCraftMiner.StripMinerController({
    detector: window.DirtCraftDetector,
    onStatusChange: renderStatus,
    onDetection: renderDetectionOverlay,
    getExcludeRects: () => {
      if (!hudPanel || !hudVisible) return [];
      const r = hudPanel.getBoundingClientRect();
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      return [
        {
          left: Math.max(0, (r.left - 8) / vw),
          top: Math.max(0, (r.top - 8) / vh),
          right: Math.min(1, (r.right + 8) / vw),
          bottom: Math.min(1, (r.bottom + 8) / vh)
        }
      ];
    },
    setOverlayCaptureHidden: (hidden) => {
      if (targetCanvas) {
        targetCanvas.classList.toggle('dc-capture-hidden', Boolean(hidden));
      }
    }
  });

  async function loadSavedSettings() {
    if (!chrome?.storage?.local) return;
    return new Promise((resolve) => {
      chrome.storage.local.get([STORAGE_KEY], (res) => {
        if (res && res[STORAGE_KEY]) {
          controller.updateSettings(res[STORAGE_KEY]);
        }
        resolve();
      });
    });
  }

  function saveSettings() {
    if (!chrome?.storage?.local) return;
    chrome.storage.local.set({ [STORAGE_KEY]: controller.settings });
  }

  function mountHudIfNeeded() {
    if (rootEl) return;

    rootEl = document.createElement('div');
    rootEl.id = 'dc-miner-root';

    targetCanvas = document.createElement('canvas');
    targetCanvas.className = 'dc-target-canvas';
    rootEl.appendChild(targetCanvas);

    hudPanel = document.createElement('div');
    hudPanel.className = 'dc-hud-panel';
    hudPanel.innerHTML = `
      <div class="dc-hud-header" id="dc-drag-handle">
        <div class="dc-brand">
          <span class="dc-crystal-dot"></span>
          <span>DirtCraft (Feet -86 | Ore -85)</span>
        </div>
        <div class="dc-header-btns">
          <button class="dc-icon-btn" id="dc-btn-min" title="Minimize">–</button>
          <button class="dc-icon-btn" id="dc-btn-close" title="Hide HUD (Alt+M)">×</button>
        </div>
      </div>

      <div class="dc-hud-body">
        <div class="dc-status-box" id="dc-status-box" data-state="idle">
          <div class="dc-status-line" id="dc-status-msg">Feet at -86 (Ore at -85). Press Alt+G or Start.</div>
          <div style="font-size:11px;color:#7dd3fc;" id="dc-dir-readout">Nearest Ore: —</div>
          <div class="dc-metrics">
            <div>Blocks<span class="dc-metric-val" id="dc-stat-blocks">0</span></div>
            <div>Cycles<span class="dc-metric-val" id="dc-stat-cycles">0</span></div>
            <div>Ores Hit<span class="dc-metric-val" id="dc-stat-ores">0</span></div>
          </div>
        </div>

        <div class="dc-primary-actions">
          <button class="dc-btn dc-btn-start" id="dc-btn-toggle-run">▶ Start Grid (Alt+G)</button>
          <button class="dc-btn" id="dc-btn-scan-now">🔍 Scan (Alt+X)</button>
        </div>

        <div class="dc-tabs">
          <button class="dc-tab active" data-tab="grid">Grid &amp; Safety</button>
          <button class="dc-tab" data-tab="cal">Calibrate</button>
          <button class="dc-tab" data-tab="llm">Vision LLM</button>
        </div>

        <!-- TAB 1: Grid & Safety Settings -->
        <div class="dc-tab-pane active" id="dc-pane-grid">
          <div class="dc-field-row">
            <label>Task / Pattern</label>
            <select class="dc-select" id="dc-opt-pattern">
              <option value="spine_drill6">6-Sq Side-Drill Spine</option>
              <option value="dirt_spade">Dirt Spade (Back/Forth + Up)</option>
              <option value="serpentine">Serpentine (Snake)</option>
              <option value="branch">Walk-In Spine + Branches</option>
            </select>
          </div>
          <div class="dc-field-row">
            <label id="dc-lbl-length">Drill / Line Len (sq)</label>
            <input type="number" class="dc-input dc-input-num" id="dc-opt-length" min="1" max="50" step="1" />
          </div>
          <div class="dc-field-row dc-row-drill6" id="dc-row-drill-ms">
            <label>6-Sq Drill Hold (ms)</label>
            <input type="number" class="dc-input dc-input-num" id="dc-opt-drill-ms" min="200" max="5000" step="50" />
          </div>
          <div class="dc-field-row dc-row-ore" id="dc-row-spacing">
            <label>Lane Spacing (sq)</label>
            <input type="number" class="dc-input dc-input-num" id="dc-opt-spacing" min="2" max="8" step="1" />
          </div>
          <div class="dc-field-row dc-row-ore" id="dc-row-scan-every">
            <label>Scan Every (sq)</label>
            <input type="number" class="dc-input dc-input-num" id="dc-opt-scan-every" min="1" max="10" step="1" />
          </div>
          <div class="dc-field-row dc-row-ore" id="dc-row-on-ore">
            <label>When Ore Found</label>
            <select class="dc-select" id="dc-opt-on-ore">
              <option value="alert_and_aim">Alert &amp; Aim Crosshair</option>
              <option value="auto_mine">Auto-Mine &amp; Resume</option>
              <option value="alert_only">Alert &amp; Pause Only</option>
            </select>
          </div>
          <div class="dc-field-row dc-row-dirt" id="dc-row-overhead-ms" style="display:none;">
            <label>Overhead Dig (ms)</label>
            <input type="number" class="dc-input dc-input-num" id="dc-opt-overhead-ms" min="300" max="6000" step="100" />
          </div>
          <div class="dc-field-row dc-row-dirt" id="dc-row-dirt-shift" style="display:none;">
            <label>Shift 1-Sq Sideways</label>
            <input type="checkbox" id="dc-opt-dirt-shift" />
          </div>
          <div class="dc-field-row">
            <label>Jump / Unstuck</label>
            <select class="dc-select" id="dc-opt-auto-jump">
              <option value="when_stuck">Auto-Jump When Stuck</option>
              <option value="periodic">Jump Every Dig Step</option>
              <option value="off">Off</option>
            </select>
          </div>
          <div class="dc-field-row">
            <label>Monster Defense</label>
            <select class="dc-select" id="dc-opt-monster">
              <option value="defend_and_pause">Fight Back &amp; Pause</option>
              <option value="auto_fight">Auto-Fight &amp; Resume</option>
              <option value="pause_alarm">Alarm &amp; Pause Only</option>
              <option value="ignore">Ignore</option>
            </select>
          </div>
        </div>

        <!-- TAB 2: Calibration & Color -->
        <div class="dc-tab-pane" id="dc-pane-cal">
          <div class="dc-field-row">
            <label>Walk+Dig (ms / sq)</label>
            <input type="number" class="dc-input dc-input-num" id="dc-opt-ms-block" min="60" max="2000" step="10" />
          </div>
          <div class="dc-field-row">
            <label>Turn 90° (pixels)</label>
            <input type="number" class="dc-input dc-input-num" id="dc-opt-px-90" min="40" max="3000" step="10" />
          </div>
          <div class="dc-field-row">
            <label>Dig Mouse Button</label>
            <select class="dc-select" id="dc-opt-dig-btn">
              <option value="left">Hold Left Click</option>
              <option value="right">Hold Right Click</option>
            </select>
          </div>
          <div class="dc-field-row">
            <label>2-Block Pitch Sweep</label>
            <input type="checkbox" id="dc-opt-pitch-sweep" />
          </div>
          <div class="dc-field-row">
            <label>CDP Trusted Input</label>
            <input type="checkbox" id="dc-opt-cdp" />
          </div>
          <div class="dc-cal-btns">
            <button class="dc-btn" id="dc-btn-test-turn">↻ Test 90° Turn</button>
            <button class="dc-btn" id="dc-btn-test-step">⛏ Test 1-Sq Dig</button>
          </div>
          <div class="dc-swatch-row">
            <span>Ore Hue: <strong id="dc-hue-label">175°–222°</strong></span>
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="dc-swatch" id="dc-color-swatch"></span>
              <button class="dc-btn" id="dc-btn-eyedropper" style="padding:4px 8px;">🎯 Pick Color</button>
            </div>
          </div>
        </div>

        <!-- TAB 3: Vision LLM -->
        <div class="dc-tab-pane" id="dc-pane-llm">
          <div class="dc-field-row">
            <label>Vision Mode</label>
            <select class="dc-select" id="dc-opt-det-mode">
              <option value="pixel">Pixel Cluster (Fast)</option>
              <option value="hybrid">Hybrid (Pixel + LLM)</option>
              <option value="llm">Vision LLM Every Scan</option>
            </select>
          </div>
          <div class="dc-field-row">
            <label>Provider</label>
            <select class="dc-select" id="dc-opt-llm-provider">
              <option value="gemini">Google Gemini</option>
              <option value="openai">OpenAI / Ollama / Lemonade</option>
            </select>
          </div>
          <div class="dc-field-row">
            <label>Model</label>
            <input type="text" class="dc-input" id="dc-opt-llm-model" placeholder="gemini-2.5-flash" />
          </div>
          <div style="margin-bottom:6px;">
            <label style="color:#cbd5e1;font-size:11px;">API Key (optional for local Ollama)</label>
            <input type="password" class="dc-input dc-input-wide" id="dc-opt-llm-key" placeholder="Paste Gemini or OpenAI API key..." />
          </div>
          <div id="dc-base-url-wrap" style="margin-bottom:6px;display:none;">
            <label style="color:#cbd5e1;font-size:11px;">Base URL (OpenAI / Ollama / Lemonade)</label>
            <input type="text" class="dc-input dc-input-wide" id="dc-opt-llm-url" placeholder="http://localhost:11434/v1" />
          </div>
          <button class="dc-btn" id="dc-btn-llm-test" style="width:100%;">✨ Run Vision LLM Check Now</button>
        </div>

        <div class="dc-hotkeys-footer">
          <span><kbd class="dc-kbd">Alt+G</kbd> Run</span>
          <span><kbd class="dc-kbd">Alt+X</kbd> Scan</span>
          <span><kbd class="dc-kbd">Alt+S</kbd> Emergency Stop</span>
        </div>
      </div>
    `;

    rootEl.appendChild(hudPanel);
    document.documentElement.appendChild(rootEl);

    wireHudEvents();
    syncInputsFromSettings();
    resizeTargetCanvas();
    window.addEventListener('resize', resizeTargetCanvas);
  }

  function setHudVisible(visible) {
    if (visible) {
      mountHudIfNeeded();
    }
    hudVisible = Boolean(visible);
    if (rootEl) {
      rootEl.style.display = hudVisible ? 'block' : 'none';
    }
  }

  function resizeTargetCanvas() {
    if (!targetCanvas) return;
    targetCanvas.width = window.innerWidth;
    targetCanvas.height = window.innerHeight;
  }

  function updatePatternVisibility(pattern) {
    if (!hudPanel) return;
    const isDirt = pattern === 'dirt_spade';
    const isDrill6 = pattern === 'spine_drill6';
    hudPanel.querySelector('#dc-row-drill-ms').style.display = isDrill6 ? 'flex' : 'none';
    hudPanel.querySelectorAll('.dc-row-ore').forEach((el) => {
      el.style.display = isDirt ? 'none' : 'flex';
    });
    hudPanel.querySelectorAll('.dc-row-dirt').forEach((el) => {
      el.style.display = isDirt ? 'flex' : 'none';
    });
    hudPanel.querySelector('#dc-lbl-length').textContent = isDirt ? 'Trench Length (sq)' : 'Drill / Tunnel (sq)';
  }

  function syncInputsFromSettings() {
    if (!hudPanel) return;
    const s = controller.settings;
    hudPanel.querySelector('#dc-opt-pattern').value = s.pattern;
    hudPanel.querySelector('#dc-opt-length').value = s.tunnelLength;
    hudPanel.querySelector('#dc-opt-drill-ms').value = s.stationaryDrillMs ?? 900;
    hudPanel.querySelector('#dc-opt-overhead-ms').value = s.overheadDigMs ?? 1100;
    hudPanel.querySelector('#dc-opt-dirt-shift').checked = Boolean(s.dirtShiftLane);
    hudPanel.querySelector('#dc-opt-spacing').value = s.laneSpacing;
    hudPanel.querySelector('#dc-opt-scan-every').value = s.scanEveryBlocks;
    hudPanel.querySelector('#dc-opt-on-ore').value = s.onOreAction;
    hudPanel.querySelector('#dc-opt-auto-jump').value = s.autoJumpMode || 'when_stuck';
    hudPanel.querySelector('#dc-opt-monster').value = s.monsterAction || 'defend_and_pause';
    hudPanel.querySelector('#dc-opt-ms-block').value = s.msPerBlock;
    hudPanel.querySelector('#dc-opt-px-90').value = s.pixelsPer90Deg;
    hudPanel.querySelector('#dc-opt-dig-btn').value = s.digButton;
    hudPanel.querySelector('#dc-opt-pitch-sweep').checked = Boolean(s.twoBlockPitchSweep);
    hudPanel.querySelector('#dc-opt-cdp').checked = Boolean(s.useDebuggerInput);
    hudPanel.querySelector('#dc-opt-det-mode').value = s.detectionMode;
    hudPanel.querySelector('#dc-opt-llm-provider').value = s.llmProvider;
    hudPanel.querySelector('#dc-opt-llm-model').value = s.llmModel;
    hudPanel.querySelector('#dc-opt-llm-key').value = s.llmApiKey || '';
    hudPanel.querySelector('#dc-opt-llm-url').value = s.llmBaseUrl || 'https://api.openai.com/v1';
    hudPanel.querySelector('#dc-base-url-wrap').style.display = s.llmProvider === 'openai' ? 'block' : 'none';
    updatePatternVisibility(s.pattern);

    const p = s.colorProfile;
    hudPanel.querySelector('#dc-hue-label').textContent = `${p.hueMin}°–${p.hueMax}°`;
    const midHue = p.hueMin <= p.hueMax ? Math.round((p.hueMin + p.hueMax) / 2) : p.hueMin;
    hudPanel.querySelector('#dc-color-swatch').style.background = `hsl(${midHue}, 82%, 62%)`;
  }

  function wireHudEvents() {
    // Draggable header
    const dragHandle = hudPanel.querySelector('#dc-drag-handle');
    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;

    dragHandle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      const rect = hudPanel.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const x = Math.max(4, Math.min(window.innerWidth - 120, e.clientX - offsetX));
      const y = Math.max(4, Math.min(window.innerHeight - 60, e.clientY - offsetY));
      hudPanel.style.left = `${x}px`;
      hudPanel.style.top = `${y}px`;
    });

    window.addEventListener('mouseup', () => {
      dragging = false;
    });

    hudPanel.querySelector('#dc-btn-min').addEventListener('click', () => {
      hudPanel.classList.toggle('dc-minimized');
    });

    hudPanel.querySelector('#dc-btn-close').addEventListener('click', () => {
      setHudVisible(false);
    });

    // Tabs
    hudPanel.querySelectorAll('.dc-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        hudPanel.querySelectorAll('.dc-tab').forEach((t) => t.classList.remove('active'));
        hudPanel.querySelectorAll('.dc-tab-pane').forEach((p) => p.classList.remove('active'));
        tab.classList.add('active');
        hudPanel.querySelector(`#dc-pane-${tab.dataset.tab}`).classList.add('active');
      });
    });

    // Start / Stop button
    hudPanel.querySelector('#dc-btn-toggle-run').addEventListener('click', () => {
      if (controller.running) {
        controller.stop('Paused.');
      } else {
        controller.start();
      }
    });

    // Single Scan button
    hudPanel.querySelector('#dc-btn-scan-now').addEventListener('click', async () => {
      renderStatus({ running: controller.running, state: 'scanning', message: 'Scanning viewport for Moonstone Ore...', stats: controller.stats });
      try {
        const res = await controller.scanNow();
        if (res.found && res.primary) {
          controller.playOreChime();
          renderStatus({
            running: controller.running,
            state: 'ore_found',
            message: `Moonstone Ore detected (${res.primary.direction})!`,
            stats: controller.stats
          });
        } else {
          renderStatus({
            running: controller.running,
            state: 'idle',
            message: res.llmWarning ? `No ore in pixel scan (${res.llmWarning})` : 'No Moonstone Ore visible in current tunnel view.',
            stats: controller.stats
          });
        }
      } catch (err) {
        renderStatus({ running: false, state: 'error', message: err.message || String(err), stats: controller.stats });
      }
    });

    // Explicit LLM Scan Test
    hudPanel.querySelector('#dc-btn-llm-test').addEventListener('click', async () => {
      renderStatus({ running: controller.running, state: 'scanning', message: 'Querying Vision LLM...', stats: controller.stats });
      try {
        const res = await controller.scanNow({ forceLlm: true });
        const yText = typeof res.yLevel === 'number' ? ` | Y=${res.yLevel}` : '';
        if (res.found && res.primary) {
          controller.playOreChime();
          renderStatus({
            running: controller.running,
            state: 'ore_found',
            message: `LLM spotted Moonstone: ${res.primary.direction}${yText}`,
            stats: controller.stats
          });
        } else {
          renderStatus({
            running: controller.running,
            state: 'idle',
            message: `LLM: No Moonstone visible${yText}. ${res.notes || ''}`.trim(),
            stats: controller.stats
          });
        }
      } catch (err) {
        renderStatus({ running: false, state: 'error', message: err.message || String(err), stats: controller.stats });
      }
    });

    // Calibration tests
    hudPanel.querySelector('#dc-btn-test-turn').addEventListener('click', () => controller.calibrateTurn90());
    hudPanel.querySelector('#dc-btn-test-step').addEventListener('click', () => controller.calibrateOneBlockDig());
    hudPanel.querySelector('#dc-btn-eyedropper').addEventListener('click', () => launchEyedropper());

    // Bind inputs
    const bindSetting = (selector, key, parser = (v) => v) => {
      const el = hudPanel.querySelector(selector);
      el.addEventListener('change', () => {
        const val = el.type === 'checkbox' ? el.checked : parser(el.value);
        controller.updateSettings({ [key]: val });
        if (key === 'pattern') {
          updatePatternVisibility(val);
        }
        if (key === 'llmProvider') {
          hudPanel.querySelector('#dc-base-url-wrap').style.display = val === 'openai' ? 'block' : 'none';
          if (val === 'gemini' && controller.settings.llmModel === 'gpt-4o-mini') {
            controller.updateSettings({ llmModel: 'gemini-2.5-flash' });
            hudPanel.querySelector('#dc-opt-llm-model').value = 'gemini-2.5-flash';
          } else if (val === 'openai' && controller.settings.llmModel.startsWith('gemini')) {
            controller.updateSettings({ llmModel: 'gpt-4o-mini' });
            hudPanel.querySelector('#dc-opt-llm-model').value = 'gpt-4o-mini';
          }
        }
        saveSettings();
      });
    };

    bindSetting('#dc-opt-pattern', 'pattern');
    bindSetting('#dc-opt-length', 'tunnelLength', Number);
    bindSetting('#dc-opt-drill-ms', 'stationaryDrillMs', Number);
    bindSetting('#dc-opt-overhead-ms', 'overheadDigMs', Number);
    bindSetting('#dc-opt-dirt-shift', 'dirtShiftLane');
    bindSetting('#dc-opt-spacing', 'laneSpacing', Number);
    bindSetting('#dc-opt-scan-every', 'scanEveryBlocks', Number);
    bindSetting('#dc-opt-on-ore', 'onOreAction');
    bindSetting('#dc-opt-auto-jump', 'autoJumpMode');
    bindSetting('#dc-opt-monster', 'monsterAction');
    bindSetting('#dc-opt-ms-block', 'msPerBlock', Number);
    bindSetting('#dc-opt-px-90', 'pixelsPer90Deg', Number);
    bindSetting('#dc-opt-dig-btn', 'digButton');
    bindSetting('#dc-opt-pitch-sweep', 'twoBlockPitchSweep');
    bindSetting('#dc-opt-cdp', 'useDebuggerInput');
    bindSetting('#dc-opt-det-mode', 'detectionMode');
    bindSetting('#dc-opt-llm-provider', 'llmProvider');
    bindSetting('#dc-opt-llm-model', 'llmModel');
    bindSetting('#dc-opt-llm-key', 'llmApiKey');
    bindSetting('#dc-opt-llm-url', 'llmBaseUrl');
  }

  async function launchEyedropper() {
    try {
      const dataUrl = await controller.captureFrame();
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = dataUrl;
      });

      const pickCanvas = document.createElement('canvas');
      pickCanvas.className = 'dc-eyedropper-layer';
      pickCanvas.width = window.innerWidth;
      pickCanvas.height = window.innerHeight;
      const ctx = pickCanvas.getContext('2d');
      ctx.drawImage(img, 0, 0, pickCanvas.width, pickCanvas.height);

      const hint = document.createElement('div');
      hint.className = 'dc-eyedropper-hint';
      hint.textContent = 'Click directly on a Moonstone Ore crystal pixel (Press Esc to cancel)';

      rootEl.appendChild(pickCanvas);
      rootEl.appendChild(hint);

      const cleanup = () => {
        pickCanvas.remove();
        hint.remove();
        window.removeEventListener('keydown', escHandler, true);
      };

      const escHandler = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          cleanup();
        }
      };
      window.addEventListener('keydown', escHandler, true);

      pickCanvas.addEventListener('click', (e) => {
        const px = ctx.getImageData(e.clientX, e.clientY, 1, 1).data;
        const calibrated = window.DirtCraftDetector.calibrateFromRgb(px[0], px[1], px[2], 18);
        controller.updateSettings({ colorProfile: calibrated });
        saveSettings();
        syncInputsFromSettings();
        hudPanel.querySelector('#dc-color-swatch').style.background = `rgb(${px[0]}, ${px[1]}, ${px[2]})`;
        renderStatus({
          running: controller.running,
          state: 'idle',
          message: `Calibrated Moonstone color to RGB(${px[0]}, ${px[1]}, ${px[2]}) / Hue ${calibrated.hueMin}°–${calibrated.hueMax}°`,
          stats: controller.stats
        });
        cleanup();
      });
    } catch (err) {
      renderStatus({ running: false, state: 'error', message: `Eyedropper failed: ${err.message}`, stats: controller.stats });
    }
  }

  function renderStatus({ running, state, message, stats }) {
    if (!hudPanel) return;
    const box = hudPanel.querySelector('#dc-status-box');
    const msgEl = hudPanel.querySelector('#dc-status-msg');
    const runBtn = hudPanel.querySelector('#dc-btn-toggle-run');

    box.dataset.state = state || 'idle';
    msgEl.textContent = message || 'Idle';

    if (stats) {
      hudPanel.querySelector('#dc-stat-blocks').textContent = stats.blocksMined ?? 0;
      hudPanel.querySelector('#dc-stat-cycles').textContent = stats.cyclesCompleted ?? 0;
      hudPanel.querySelector('#dc-stat-ores').textContent = stats.oresFound ?? 0;
      const yBadge = typeof stats.lastYLevel === 'number' ? ` | Feet Y=${stats.lastYLevel}` : '';
      hudPanel.querySelector('#dc-dir-readout').textContent = `Nearest Ore (-85): ${stats.lastDirection || '—'}${yBadge}`;
    }

    if (running) {
      runBtn.textContent = '⏹ Stop (Alt+S)';
      runBtn.classList.remove('dc-btn-start');
      runBtn.classList.add('dc-btn-stop');
    } else {
      runBtn.textContent = '▶ Start Grid (Alt+G)';
      runBtn.classList.remove('dc-btn-stop');
      runBtn.classList.add('dc-btn-start');
    }
  }

  function renderDetectionOverlay(outcome) {
    if (!targetCanvas) return;
    resizeTargetCanvas();
    const ctx = targetCanvas.getContext('2d');
    const w = targetCanvas.width;
    const h = targetCanvas.height;
    ctx.clearRect(0, 0, w, h);

    if (clearTargetTimer) {
      clearTimeout(clearTargetTimer);
      clearTargetTimer = null;
    }

    const hasOre = Boolean(outcome?.found && outcome?.primary);
    const hasThreat = Boolean(outcome?.threat?.detected);
    if (!hasOre && !hasThreat) return;

    const cx = w * 0.5;
    const cy = h * 0.5;

    if (hasThreat) {
      const t = outcome.threat;
      const mx = (t.x ?? 0.5) * w;
      const my = (t.y ?? 0.5) * h;
      ctx.save();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 3;
      ctx.strokeRect(mx - 42, my - 42, 84, 84);
      const tLabel = `⚠️ MONSTER / DAMAGE: ${t.direction}`;
      ctx.font = 'bold 12px -apple-system, BlinkMacSystemFont, sans-serif';
      const tw = ctx.measureText(tLabel).width + 16;
      const px = Math.max(8, Math.min(w - tw - 8, mx - tw / 2));
      const py = Math.max(8, my - 68);
      ctx.fillStyle = 'rgba(127, 29, 29, 0.94)';
      ctx.fillRect(px, py, tw, 22);
      ctx.strokeRect(px, py, tw, 22);
      ctx.fillStyle = '#fee2e2';
      ctx.fillText(tLabel, px + 8, py + 15);
      ctx.restore();
    }

    if (hasOre) {
      const p = outcome.primary;
      const tx = p.x * w;
      const ty = p.y * h;

      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.setLineDash([]);

      const bx = p.bbox.left * w;
      const by = p.bbox.top * h;
      const bw = Math.max(28, (p.bbox.right - p.bbox.left) * w);
      const bh = Math.max(28, (p.bbox.bottom - p.bbox.top) * h);

      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2.5;
      ctx.shadowColor = '#06b6d4';
      ctx.shadowBlur = 12;
      ctx.strokeRect(bx, by, bw, bh);

      const label = `MOONSTONE (-85): ${p.direction}`;
      ctx.font = 'bold 12px -apple-system, BlinkMacSystemFont, sans-serif';
      const textW = ctx.measureText(label).width + 16;
      const pillX = Math.max(8, Math.min(w - textW - 8, bx));
      const pillY = Math.max(8, by - 26);

      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(8, 47, 73, 0.92)';
      ctx.fillRect(pillX, pillY, textW, 22);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1;
      ctx.strokeRect(pillX, pillY, textW, 22);
      ctx.fillStyle = '#e0f2fe';
      ctx.fillText(label, pillX + 8, pillY + 15);
      ctx.restore();
    }

    clearTargetTimer = setTimeout(() => {
      ctx.clearRect(0, 0, w, h);
    }, 5500);
  }

  // Global keyboard shortcuts (work even when game has Pointer Lock!)
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.altKey && e.code === 'KeyM') {
        e.preventDefault();
        setHudVisible(!hudVisible);
      } else if (e.altKey && e.code === 'KeyS') {
        e.preventDefault();
        if (controller.running) {
          controller.stop('Emergency stop (Alt+S) triggered.');
        }
      } else if (e.altKey && e.code === 'KeyG') {
        e.preventDefault();
        setHudVisible(true);
        if (controller.running) {
          controller.stop('Paused (Alt+G).');
        } else {
          controller.start();
        }
      } else if (e.altKey && e.code === 'KeyX') {
        e.preventDefault();
        setHudVisible(true);
        hudPanel?.querySelector('#dc-btn-scan-now')?.click();
      }
    },
    true
  );

  // Listen to Extension Toolbar Popup commands
  if (chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg.type === 'TOGGLE_HUD') {
        const next = typeof msg.visible === 'boolean' ? msg.visible : !hudVisible;
        setHudVisible(next);
        sendResponse({ ok: true, hudVisible });
      } else if (msg.type === 'GET_HUD_STATE') {
        sendResponse({
          ok: true,
          hudVisible,
          running: controller.running,
          stats: controller.stats,
          settings: controller.settings
        });
      } else if (msg.type === 'POPUP_SCAN_NOW') {
        setHudVisible(true);
        hudPanel?.querySelector('#dc-btn-scan-now')?.click();
        sendResponse({ ok: true });
      } else if (msg.type === 'POPUP_START_STOP') {
        setHudVisible(true);
        if (controller.running) {
          controller.stop('Stopped from popup.');
        } else {
          controller.start();
        }
        sendResponse({ ok: true, running: controller.running });
      }
      return false;
    });
  }

  // Initialize settings and auto-open HUD on simulator pages
  loadSavedSettings().then(() => {
    if (document.documentElement.hasAttribute('data-dirtcraft-sim')) {
      setHudVisible(true);
    }
  });
})();
