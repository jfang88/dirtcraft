// DirtCraft Strip-Mining Engine — Grid Planner, Input Controller & Vision Loop
// Supports Serpentine (zero-backtrack) and Spine-Branch grid patterns at Y = -86.

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DirtCraftMiner = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_SETTINGS = {
    pattern: 'spine_drill6',       // 'spine_drill6' | 'serpentine' | 'branch' | 'dirt_spade'
    tunnelLength: 6,               // 6-block drill range ahead (or trench length in dirt_spade mode)
    laneSpacing: 3,                // 3 blocks between tunnel centers = 2-block wall (100% ore exposure)
    scanEveryBlocks: 3,            // Visual scan interval while digging tunnel
    msPerBlock: 320,               // Calibration: milliseconds of hold-click + W to advance 1 block
    stationaryDrillMs: 900,        // Milliseconds to hold drill while standing still to bore 6 blocks ahead
    overheadDigMs: 1100,           // Milliseconds to hold spade pointing up (-72°) so overhead dirt falls
    dirtShiftLane: false,          // Optional: shift 1 block sideways after each back-and-forth dirt cycle
    pixelsPer90Deg: 450,           // Calibration: mouse movementX pixels for an exact 90° yaw turn
    digButton: 'left',             // 'left' | 'right'
    twoBlockPitchSweep: false,     // Oscillate pitch up/down while digging to break -86 & -85 blocks
    autoJumpMode: 'when_stuck',    // 'when_stuck' | 'periodic' | 'off' (jumps & wiggles over uneven ledges)
    monsterAction: 'defend_and_pause', // 'defend_and_pause' | 'auto_fight' | 'pause_alarm' | 'ignore'
    useDebuggerInput: true,        // Send trusted CDP keyboard/mouse events via background worker
    detectionMode: 'pixel',        // 'pixel' | 'hybrid' | 'llm'
    onOreAction: 'alert_and_aim',  // 'alert_and_aim' | 'auto_mine' | 'alert_only'
    soundAlert: true,
    targetYLevel: -86,             // Feet register at -86; Moonstone Ore spawns at -85 (eye/head level)
    llmProvider: 'gemini',         // 'gemini' | 'openai'
    llmModel: 'gemini-2.5-flash',
    llmBaseUrl: 'https://api.openai.com/v1',
    llmApiKey: '',
    colorProfile: {
      hueMin: 175,
      hueMax: 222,
      satMin: 28,
      satMax: 100,
      valMin: 48,
      valMax: 100,
      minClusterPixels: 18,
      fovDegrees: 75
    }
  };

  /**
   * Pure grid/path planner: generates the list of atomic actions for cycle `cycleIndex`.
   */
  function buildGridCycleSteps(settings, cycleIndex) {
    const len = Math.max(1, Number(settings.tunnelLength) || 6);
    const spacing = Math.max(2, Number(settings.laneSpacing) || 3);
    const pattern = settings.pattern || 'spine_drill6';

    // 1. 6-Block Drill Spine: walk 3 blocks along spine, drill 6 blocks Left & scan, drill 6 blocks Right & scan
    if (pattern === 'spine_drill6') {
      return [
        { type: 'dig_forward', blocks: spacing, label: `Spine +${spacing} sq` },
        { type: 'turn', yawDeg: -90, label: 'Face Left Wall (-90°)' },
        { type: 'stationary_drill', blocks: len, label: `Drill ${len} sq Left & Scan` },
        { type: 'turn', yawDeg: 180, label: 'Face Right Wall (+180°)' },
        { type: 'stationary_drill', blocks: len, label: `Drill ${len} sq Right & Scan` },
        { type: 'turn', yawDeg: -90, label: 'Re-align Spine (-90°)' }
      ];
    }

    // 2. Dirt Spade Mode: straight-line back & forth with spade + point up to let overhead dirt fall & land
    if (pattern === 'dirt_spade') {
      const steps = [];
      const chunk = Math.max(2, Math.min(3, len));
      let rem = len;
      while (rem > 0) {
        const seg = Math.min(chunk, rem);
        steps.push({ type: 'dirt_forward', blocks: seg, label: `Spade Forward (+${seg} sq)` });
        steps.push({ type: 'dirt_overhead', label: 'Point Up & Drop Overhead Dirt' });
        rem -= seg;
      }
      steps.push({ type: 'dirt_backward', blocks: len, label: `Spade Back & Sweep Drops (${len} sq)` });
      steps.push({ type: 'dirt_overhead', label: 'Point Up & Drop Overhead Dirt' });
      if (settings.dirtShiftLane) {
        const strafeDir = Math.floor(cycleIndex / 4) % 2 === 0 ? 'right' : 'left';
        steps.push({ type: 'dirt_strafe', direction: strafeDir, blocks: 1, label: `Shift 1 sq ${strafeDir}` });
      }
      return steps;
    }

    // 3. Walk-in Spine + Branches
    if (pattern === 'branch') {
      return [
        { type: 'dig_forward', blocks: spacing, label: `Spine +${spacing} sq` },
        { type: 'turn', yawDeg: -90, label: 'Turn Left 90° into branch' },
        { type: 'dig_forward', blocks: len, label: `Left Branch (${len} sq)` },
        { type: 'walk_backward', blocks: len, label: `Return to Spine (${len} sq)` },
        { type: 'turn', yawDeg: 180, label: 'Turn 180° to Right branch' },
        { type: 'dig_forward', blocks: len, label: `Right Branch (${len} sq)` },
        { type: 'walk_backward', blocks: len, label: `Return to Spine (${len} sq)` },
        { type: 'turn', yawDeg: -90, label: 'Re-align with Spine' }
      ];
    }

    // 4. Serpentine / Snake Grid (zero backtracking)
    const turnDir = cycleIndex % 2 === 0 ? 90 : -90;
    const dirName = turnDir > 0 ? 'Right' : 'Left';
    return [
      { type: 'dig_forward', blocks: len, label: `Dig Lane #${cycleIndex + 1} (${len} sq)` },
      { type: 'turn', yawDeg: turnDir, label: `Turn ${dirName} 90°` },
      { type: 'dig_forward', blocks: spacing, label: `Shift Lane (${spacing} sq)` },
      { type: 'turn', yawDeg: turnDir, label: `Turn ${dirName} 90°` }
    ];
  }

  class StripMinerController {
    constructor(deps = {}) {
      this.detector = deps.detector || (typeof window !== 'undefined' ? window.DirtCraftDetector : null);
      this.onStatusChange = deps.onStatusChange || (() => {});
      this.onDetection = deps.onDetection || (() => {});
      this.getExcludeRects = deps.getExcludeRects || (() => []);
      this.setOverlayCaptureHidden = deps.setOverlayCaptureHidden || (() => {});

      this.settings = {
        ...DEFAULT_SETTINGS,
        colorProfile: { ...DEFAULT_SETTINGS.colorProfile }
      };

      this.running = false;
      this.abortToken = 0;
      this.activeKeys = new Set();
      this.mouseHeld = false;

      this.stats = {
        cyclesCompleted: 0,
        blocksMined: 0,
        scansRun: 0,
        oresFound: 0,
        currentStepLabel: 'Idle',
        lastDirection: '—',
        lastYLevel: null
      };
    }

    updateSettings(partial) {
      if (!partial) return;
      const mergedProfile = partial.colorProfile
        ? { ...this.settings.colorProfile, ...partial.colorProfile }
        : this.settings.colorProfile;
      this.settings = {
        ...this.settings,
        ...partial,
        colorProfile: mergedProfile
      };
    }

    emitStatus(state, message) {
      this.onStatusChange({
        running: this.running,
        state,
        message,
        stats: { ...this.stats }
      });
    }

    findGameCanvas() {
      if (typeof document === 'undefined') return null;
      if (document.pointerLockElement && document.pointerLockElement.tagName === 'CANVAS') {
        return document.pointerLockElement;
      }
      const canvases = Array.from(document.querySelectorAll('canvas')).filter(
        (c) => !c.classList.contains('dc-target-canvas')
      );
      if (canvases.length === 0) return null;
      canvases.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight);
      return canvases[0];
    }

    sendBg(payload) {
      return new Promise((resolve) => {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
          resolve({ ok: false, error: 'Chrome extension runtime unavailable' });
          return;
        }
        chrome.runtime.sendMessage(payload, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(res || { ok: false });
          }
        });
      });
    }

    sleep(ms, token) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (token !== undefined && token !== this.abortToken) {
            reject(new Error('ABORTED'));
          } else {
            resolve();
          }
        }, ms);
        if (token !== undefined && token !== this.abortToken) {
          clearTimeout(timer);
          reject(new Error('ABORTED'));
        }
      });
    }

    async setKey(code, down) {
      if (down) {
        this.activeKeys.add(code);
      } else {
        this.activeKeys.delete(code);
      }

      const keyChar = code === 'KeyW' ? 'w' : code === 'KeyS' ? 's' : code === 'KeyA' ? 'a' : code === 'KeyD' ? 'd' : ' ';
      const keyCodeNum = code === 'KeyW' ? 87 : code === 'KeyS' ? 83 : code === 'KeyA' ? 65 : code === 'KeyD' ? 68 : 32;
      const target = this.findGameCanvas() || document.body;

      if (target) {
        const evtType = down ? 'keydown' : 'keyup';
        const evt = new KeyboardEvent(evtType, {
          key: keyChar,
          code,
          keyCode: keyCodeNum,
          which: keyCodeNum,
          bubbles: true,
          cancelable: true
        });
        target.dispatchEvent(evt);
      }

      if (this.settings.useDebuggerInput) {
        await this.sendBg({
          type: 'CDP_KEY',
          action: down ? 'down' : 'up',
          code
        });
      }
    }

    async setMouseDig(down) {
      this.mouseHeld = down;
      const canvas = this.findGameCanvas();
      const rect = canvas ? canvas.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const buttonStr = this.settings.digButton === 'right' ? 'right' : 'left';
      const buttonIndex = buttonStr === 'right' ? 2 : 0;
      const buttonsMask = down ? (buttonStr === 'right' ? 2 : 1) : 0;

      const target = document.pointerLockElement || canvas || document.body;
      if (target) {
        const ptrType = down ? 'pointerdown' : 'pointerup';
        const mseType = down ? 'mousedown' : 'mouseup';
        target.dispatchEvent(
          new PointerEvent(ptrType, {
            clientX: cx,
            clientY: cy,
            button: buttonIndex,
            buttons: buttonsMask,
            bubbles: true,
            cancelable: true
          })
        );
        target.dispatchEvent(
          new MouseEvent(mseType, {
            clientX: cx,
            clientY: cy,
            button: buttonIndex,
            buttons: buttonsMask,
            bubbles: true,
            cancelable: true
          })
        );
      }

      if (this.settings.useDebuggerInput) {
        await this.sendBg({
          type: 'CDP_MOUSE',
          payload: {
            type: down ? 'mousePressed' : 'mouseReleased',
            x: cx,
            y: cy,
            button: buttonStr,
            clickCount: 1
          }
        });
      }
    }

    async turnCamera(yawDeg, pitchDeg = 0, token) {
      const pxPer90 = Math.max(20, Number(this.settings.pixelsPer90Deg) || 450);
      const totalDx = (yawDeg / 90) * pxPer90;
      const totalDy = (pitchDeg / 90) * pxPer90;

      const steps = Math.max(6, Math.min(24, Math.ceil(Math.hypot(totalDx, totalDy) / 35)));
      const target = document.pointerLockElement || this.findGameCanvas() || document.body;
      const canvas = this.findGameCanvas();
      const rect = canvas ? canvas.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;

      let sentX = 0;
      let sentY = 0;

      for (let i = 1; i <= steps; i++) {
        if (token !== undefined && token !== this.abortToken) throw new Error('ABORTED');
        const nextX = Math.round((totalDx * i) / steps);
        const nextY = Math.round((totalDy * i) / steps);
        const stepDx = nextX - sentX;
        const stepDy = nextY - sentY;
        sentX = nextX;
        sentY = nextY;

        if (target && (stepDx !== 0 || stepDy !== 0)) {
          target.dispatchEvent(
            new PointerEvent('pointermove', {
              clientX: cx,
              clientY: cy,
              movementX: stepDx,
              movementY: stepDy,
              bubbles: true
            })
          );
          target.dispatchEvent(
            new MouseEvent('mousemove', {
              clientX: cx,
              clientY: cy,
              movementX: stepDx,
              movementY: stepDy,
              bubbles: true
            })
          );
        }

        await this.sleep(16, token);
      }
    }

    async releaseAllInputs() {
      const keys = Array.from(this.activeKeys);
      for (const k of keys) {
        await this.setKey(k, false);
      }
      if (this.mouseHeld) {
        await this.setMouseDig(false);
      }
    }

    playOreChime() {
      if (!this.settings.soundAlert || typeof AudioContext === 'undefined') return;
      try {
        const ctx = new AudioContext();
        const notes = [659.25, 880, 1318.5];
        notes.forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.09, ctx.currentTime + idx * 0.09);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + idx * 0.09 + 0.25);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(ctx.currentTime + idx * 0.09);
          osc.stop(ctx.currentTime + idx * 0.09 + 0.26);
        });
      } catch (_) {}
    }

    playMonsterAlarm() {
      if (!this.settings.soundAlert || typeof AudioContext === 'undefined') return;
      try {
        const ctx = new AudioContext();
        const notes = [330, 220, 330, 220];
        notes.forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.11, ctx.currentTime + idx * 0.11);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + idx * 0.11 + 0.1);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(ctx.currentTime + idx * 0.11);
          osc.stop(ctx.currentTime + idx * 0.11 + 0.105);
        });
      } catch (_) {}
    }

    async tapJump(token) {
      await this.setKey('Space', true);
      await this.sleep(110, token);
      await this.setKey('Space', false);
    }

    /**
     * Jumps up/down, wiggles left/right, and clears both -85 (head/ore level) and -86 (feet level) blocks
     * when the player gets caught on uneven rock or a 1-block ledge.
     */
    async performUnstuckManeuver(token) {
      this.emitStatus('moving', 'Unstuck hop: Jumping & clearing -85 / -86 blocks...');
      await this.setMouseDig(true);
      await this.setKey('KeyW', true);
      await this.tapJump(token);

      // Strafe wiggle A -> D while sweeping pitch to clear head (-85) & foot (-86) ledges
      await this.setKey('KeyA', true);
      await this.turnCamera(0, -14, token);
      await this.sleep(140, token);
      await this.setKey('KeyA', false);

      await this.setKey('KeyD', true);
      await this.turnCamera(0, 28, token);
      await this.sleep(140, token);
      await this.setKey('KeyD', false);

      await this.turnCamera(0, -14, token);
      await this.tapJump(token);
      await this.sleep(150, token);

      await this.setKey('KeyW', false);
      await this.setMouseDig(false);
    }

    async captureFrame() {
      // Hide target overlay boxes for 1 frame so we never scan our own marker boxes
      this.setOverlayCaptureHidden(true);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const res = await this.sendBg({ type: 'CAPTURE_TAB' });
      this.setOverlayCaptureHidden(false);

      if (!res.ok || !res.dataUrl) {
        throw new Error(res.error || 'Could not capture tab screenshot');
      }
      return res.dataUrl;
    }

    async compressForLlm(dataUrl, maxWidth = 640) {
      if (typeof Image === 'undefined' || typeof document === 'undefined') return dataUrl;
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('Failed to decode screenshot for LLM resize'));
        img.src = dataUrl;
      });
      const scale = img.width > maxWidth ? maxWidth / img.width : 1;
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      return c.toDataURL('image/jpeg', 0.8);
    }

    async scanNow(options = {}) {
      const mode = options.forceLlm ? 'llm' : this.settings.detectionMode;
      const dataUrl = await this.captureFrame();
      this.stats.scansRun += 1;

      const excludeRects = this.getExcludeRects();
      let pixelResult = null;

      if (mode === 'pixel' || mode === 'hybrid') {
        pixelResult = await this.detector.scanDataUrl(dataUrl, {
          profile: this.settings.colorProfile,
          excludeRects
        });
      }

      // Fast path: pixel mode only
      if (mode === 'pixel') {
        const outcome = this.formatPixelOutcome(pixelResult, dataUrl);
        this.onDetection(outcome);
        return outcome;
      }

      // Hybrid mode: call Vision LLM if pixel scanner sees Moonstone, a Monster/Damage threat, or end of tunnel
      if (
        mode === 'hybrid' &&
        !pixelResult?.found &&
        !pixelResult?.threat?.detected &&
        !options.endOfTunnel
      ) {
        const outcome = this.formatPixelOutcome(pixelResult, dataUrl);
        this.onDetection(outcome);
        return outcome;
      }

      // Downscale Retina PNG to ~640x360 JPEG (~45 KB) for fast local M1 / Ryzen AI / Cloud LLM inference
      const llmImage = await this.compressForLlm(dataUrl, 640);
      const llmRes = await this.sendBg({
        type: 'VISION_LLM_ANALYZE',
        dataUrl: llmImage,
        settings: {
          llmProvider: this.settings.llmProvider,
          llmModel: this.settings.llmModel,
          llmBaseUrl: this.settings.llmBaseUrl,
          llmApiKey: this.settings.llmApiKey
        }
      });

      if (!llmRes.ok || !llmRes.analysis) {
        if (pixelResult) {
          const fallback = this.formatPixelOutcome(pixelResult, dataUrl);
          fallback.llmWarning = llmRes.error;
          this.onDetection(fallback);
          return fallback;
        }
        throw new Error(llmRes.error || 'Vision LLM call failed');
      }

      const a = llmRes.analysis;
      if (typeof a.yLevel === 'number') {
        this.stats.lastYLevel = a.yLevel;
      }

      let primary = null;
      if (a.found) {
        const nx = typeof a.x === 'number' ? Math.max(0, Math.min(1, a.x)) : pixelResult?.primary?.x ?? 0.5;
        const ny = typeof a.y === 'number' ? Math.max(0, Math.min(1, a.y)) : pixelResult?.primary?.y ?? 0.5;
        const dir = this.detector.describeDirection(nx, ny, this.settings.colorProfile.fovDegrees);
        primary = {
          x: nx,
          y: ny,
          bbox: pixelResult?.primary?.bbox || {
            left: Math.max(0, nx - 0.06),
            top: Math.max(0, ny - 0.06),
            right: Math.min(1, nx + 0.06),
            bottom: Math.min(1, ny + 0.06)
          },
          yawDeg: dir.yawDeg,
          pitchDeg: dir.pitchDeg,
          direction: a.direction || dir.label,
          confidence: a.confidence ?? 0.9,
          notes: a.notes || ''
        };
      }

      let threat = pixelResult?.threat || { detected: false };
      if (a.monsterDetected) {
        const mx = typeof a.monsterX === 'number' ? Math.max(0, Math.min(1, a.monsterX)) : threat.x ?? 0.5;
        const my = typeof a.monsterY === 'number' ? Math.max(0, Math.min(1, a.monsterY)) : threat.y ?? 0.5;
        const mDir = this.detector.describeDirection(mx, my, this.settings.colorProfile.fovDegrees);
        threat = {
          detected: true,
          reason: 'llm_monster',
          x: mx,
          y: my,
          yawDeg: mDir.yawDeg,
          pitchDeg: mDir.pitchDeg,
          direction: a.monsterDirection || mDir.label
        };
      }

      const outcome = {
        found: Boolean(a.found && primary),
        source: mode === 'hybrid' ? 'hybrid-llm' : 'llm',
        primary,
        clusters: primary ? [primary] : [],
        threat,
        motionSignature: pixelResult?.motionSignature || null,
        yLevel: a.yLevel ?? null,
        notes: a.notes || '',
        dataUrl
      };

      if (outcome.found) {
        this.stats.lastDirection = outcome.primary.direction;
      }
      this.onDetection(outcome);
      return outcome;
    }

    formatPixelOutcome(pixelResult, dataUrl) {
      if (pixelResult?.found && pixelResult.primary) {
        this.stats.lastDirection = pixelResult.primary.direction;
      }
      return {
        found: Boolean(pixelResult?.found),
        source: 'pixel',
        primary: pixelResult?.primary || null,
        clusters: pixelResult?.clusters || [],
        threat: pixelResult?.threat || { detected: false },
        motionSignature: pixelResult?.motionSignature || null,
        yLevel: this.stats.lastYLevel,
        dataUrl
      };
    }

    async handleMonsterDetected(threat, token) {
      const mode = this.settings.monsterAction || 'defend_and_pause';
      if (mode === 'ignore') return 'continue';

      await this.releaseAllInputs();
      this.playMonsterAlarm();

      if (mode === 'pause_alarm') {
        this.running = false;
        this.emitStatus('error', `⚠️ Monster / Damage detected (${threat.direction})! Paused.`);
        return 'stop';
      }

      // Aim toward threat and perform rapid jump + attack swings
      const yaw = threat.yawDeg || 0;
      const pitch = threat.pitchDeg || 0;
      this.emitStatus('error', `⚔️ Monster attack (${threat.direction})! Defending...`);
      await this.turnCamera(yaw, pitch, token);

      for (let i = 0; i < 4; i++) {
        if (i % 2 === 0) await this.tapJump(token);
        const strafeKey = i % 2 === 0 ? 'KeyA' : 'KeyD';
        await this.setKey(strafeKey, true);
        await this.setMouseDig(true);
        await this.sleep(95, token);
        await this.setMouseDig(false);
        await this.setKey(strafeKey, false);
        await this.sleep(75, token);
      }

      if (mode === 'defend_and_pause') {
        // Step back slightly so player has breathing room and pause
        await this.setKey('KeyS', true);
        await this.sleep(220, token);
        await this.setKey('KeyS', false);
        this.running = false;
        this.emitStatus('error', `⚠️ Monster defended (${threat.direction})! Paused so you can check HP.`);
        return 'stop';
      }

      // 'auto_fight': Restore camera alignment and resume strip-mining
      await this.turnCamera(-yaw, -pitch, token);
      return 'continue';
    }

    async handleOreDetected(detection, token) {
      await this.releaseAllInputs();
      this.stats.oresFound += 1;
      this.playOreChime();

      const primary = detection.primary;
      const action = this.settings.onOreAction;

      if (action === 'alert_only') {
        this.running = false;
        this.emitStatus('ore_found', `Moonstone (-85) spotted (${primary.direction})! Paused.`);
        return 'stop';
      }

      if (action === 'alert_and_aim') {
        this.emitStatus('aiming', `Moonstone (-85) spotted! Aiming (${primary.direction})...`);
        await this.turnCamera(primary.yawDeg, primary.pitchDeg, token);
        this.running = false;
        this.emitStatus('ore_found', `Crosshair aimed at Moonstone (${primary.direction}). Ready to mine!`);
        return 'stop';
      }

      // 'auto_mine': Aim at -85 vein, dig in up to drill range, back out to grid line, restore camera orientation
      this.emitStatus('mining_ore', `Auto-mining Moonstone vein (${primary.direction})...`);
      await this.turnCamera(primary.yawDeg, primary.pitchDeg, token);
      const reachBlocks = Math.min(6, Math.max(3, Number(this.settings.tunnelLength) || 6));
      await this.setMouseDig(true);
      await this.setKey('KeyW', true);
      if (primary.pitchDeg < -8) {
        await this.tapJump(token);
      }
      await this.sleep(reachBlocks * this.settings.msPerBlock, token);
      await this.setKey('KeyW', false);
      await this.setMouseDig(false);

      await this.setKey('KeyS', true);
      await this.sleep(reachBlocks * this.settings.msPerBlock, token);
      await this.setKey('KeyS', false);
      await this.turnCamera(-primary.yawDeg, -primary.pitchDeg, token);

      return 'continue';
    }

    /**
     * Drills `blocks` (e.g. 6 blocks) straight ahead into the side wall while standing safely in the spine,
     * then scans down the freshly bored 6-block hole for Moonstone Ore at -85.
     */
    async executeStationaryDrill(blocks, label, token) {
      this.stats.currentStepLabel = label;
      this.emitStatus('mining', label);

      const drillMs = Math.max(250, Number(this.settings.stationaryDrillMs) || 900);
      await this.setMouseDig(true);
      if (this.settings.twoBlockPitchSweep) {
        const half = Math.round(drillMs / 2);
        await this.turnCamera(0, 14, token);
        await this.sleep(half, token);
        await this.turnCamera(0, -14, token);
        await this.sleep(half, token);
      } else {
        await this.sleep(drillMs, token);
      }
      await this.setMouseDig(false);
      this.stats.blocksMined += blocks;

      const scan = await this.scanNow({ endOfTunnel: true });

      if (scan.threat?.detected) {
        const threatDecision = await this.handleMonsterDetected(scan.threat, token);
        if (threatDecision === 'stop') return 'stop';
      }

      if (scan.found && scan.primary) {
        const decision = await this.handleOreDetected(scan, token);
        if (decision === 'stop') return 'stop';
      }

      return 'continue';
    }

    async executeDigForward(totalBlocks, label, token) {
      const chunkBlocks = Math.max(1, Number(this.settings.scanEveryBlocks) || 3);
      let remaining = totalBlocks;
      let prevSig = null;

      while (remaining > 0) {
        if (token !== this.abortToken) throw new Error('ABORTED');
        const stepBlocks = Math.min(chunkBlocks, remaining);
        this.stats.currentStepLabel = `${label} [${totalBlocks - remaining + stepBlocks}/${totalBlocks}]`;
        this.emitStatus('mining', this.stats.currentStepLabel);

        await this.setMouseDig(true);
        await this.setKey('KeyW', true);

        if (this.settings.autoJumpMode === 'periodic') {
          await this.tapJump(token);
        }

        const durationMs = stepBlocks * this.settings.msPerBlock;
        if (this.settings.twoBlockPitchSweep) {
          const halfMs = Math.max(40, Math.round(durationMs / 2));
          await this.turnCamera(0, 16, token);
          await this.sleep(halfMs, token);
          await this.turnCamera(0, -16, token);
          await this.sleep(halfMs, token);
        } else {
          await this.sleep(durationMs, token);
        }

        await this.setKey('KeyW', false);
        await this.setMouseDig(false);

        remaining -= stepBlocks;
        this.stats.blocksMined += stepBlocks;

        // Visual scan after each segment
        const scan = await this.scanNow({ endOfTunnel: remaining === 0 });

        // 1. Monster / Damage check takes top safety priority
        if (scan.threat?.detected) {
          const threatDecision = await this.handleMonsterDetected(scan.threat, token);
          if (threatDecision === 'stop') return 'stop';
        }

        // 2. Check Y-level (feet = -86, jumping = -85; warn if drifted >= 3 blocks away)
        if (typeof scan.yLevel === 'number' && Math.abs(scan.yLevel - this.settings.targetYLevel) >= 3) {
          this.running = false;
          this.emitStatus(
            'y_warning',
            `Feet Y-level is ${scan.yLevel} (expected ${this.settings.targetYLevel}). Paused for safety.`
          );
          return 'stop';
        }

        // 3. Check for Moonstone Ore at -85
        if (scan.found && scan.primary) {
          const decision = await this.handleOreDetected(scan, token);
          if (decision === 'stop') return 'stop';
        }

        // 4. Auto-Unstuck Jump & Wiggle if frame barely changed after trying to dig/walk forward
        if (this.settings.autoJumpMode === 'when_stuck' && prevSig && scan.motionSignature && this.detector?.computeSignatureDelta) {
          const delta = this.detector.computeSignatureDelta(prevSig, scan.motionSignature);
          if (delta < 1.6) {
            await this.performUnstuckManeuver(token);
          }
        }
        prevSig = scan.motionSignature || null;
      }

      return 'continue';
    }

    /**
     * Dirt Spade Forward: walks straight ahead digging dirt with the spade while checking for monsters & stuck ledges.
     */
    async executeDirtForward(blocks, label, token) {
      this.stats.currentStepLabel = label;
      this.emitStatus('mining', label);

      await this.setMouseDig(true);
      await this.setKey('KeyW', true);
      if (this.settings.autoJumpMode === 'periodic') {
        await this.tapJump(token);
      }
      await this.sleep(blocks * this.settings.msPerBlock, token);
      await this.setKey('KeyW', false);
      await this.setMouseDig(false);
      this.stats.blocksMined += blocks;

      const scan = await this.scanNow({ endOfTunnel: false });
      if (scan.threat?.detected) {
        const threatDecision = await this.handleMonsterDetected(scan.threat, token);
        if (threatDecision === 'stop') return 'stop';
      }
      return 'continue';
    }

    /**
     * Dirt Spade Overhead Gravity Drop: points camera up (-72°), digs overhead dirt column,
     * pauses briefly so falling dirt lands on the ground for pickup, then levels camera back to 0°.
     */
    async executeDirtOverhead(label, token) {
      this.stats.currentStepLabel = label;
      this.emitStatus('mining', label);

      const upPitch = -72;
      const digUpMs = Math.max(300, Number(this.settings.overheadDigMs) || 1100);
      await this.turnCamera(0, upPitch, token);
      await this.setMouseDig(true);
      await this.sleep(digUpMs, token);
      await this.setMouseDig(false);

      // Let gravity-dropped dirt blocks land on the ground around the player
      await this.sleep(380, token);
      await this.turnCamera(0, -upPitch, token);
      this.stats.blocksMined += 2;
      return 'continue';
    }

    /**
     * Dirt Spade Backward Sweep: walks backward along the trench with spade active to dig & collect fallen dirt.
     */
    async executeDirtBackward(blocks, label, token) {
      this.stats.currentStepLabel = label;
      this.emitStatus('moving', label);

      await this.setMouseDig(true);
      await this.setKey('KeyS', true);
      await this.sleep(blocks * this.settings.msPerBlock, token);
      await this.setKey('KeyS', false);
      await this.setMouseDig(false);

      const scan = await this.scanNow({ endOfTunnel: false });
      if (scan.threat?.detected) {
        const threatDecision = await this.handleMonsterDetected(scan.threat, token);
        if (threatDecision === 'stop') return 'stop';
      }
      return 'continue';
    }

    async executeDirtStrafe(direction, blocks, label, token) {
      this.stats.currentStepLabel = label;
      this.emitStatus('moving', label);
      const key = direction === 'left' ? 'KeyA' : 'KeyD';
      await this.setMouseDig(true);
      await this.setKey(key, true);
      await this.sleep(blocks * this.settings.msPerBlock, token);
      await this.setKey(key, false);
      await this.setMouseDig(false);
      return 'continue';
    }

    async executeWalkBackward(blocks, label, token) {
      this.stats.currentStepLabel = label;
      this.emitStatus('moving', label);
      await this.setKey('KeyS', true);
      await this.sleep(blocks * this.settings.msPerBlock, token);
      await this.setKey('KeyS', false);
    }

    async ensurePointerLockReady(token) {
      const canvas = this.findGameCanvas();
      if (!canvas || document.pointerLockElement === canvas) return;

      // Attempt to click canvas and request pointer lock before starting
      const rect = canvas.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;

      try {
        canvas.focus?.();
        canvas.requestPointerLock?.();
      } catch (_) {}

      if (this.settings.useDebuggerInput) {
        await this.sendBg({
          type: 'CDP_MOUSE',
          payload: { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 }
        });
        await this.sendBg({
          type: 'CDP_MOUSE',
          payload: { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 }
        });
      }

      this.emitStatus('arming', 'Engaging game canvas (1.2s)... Press Alt+S anytime to stop.');
      await this.sleep(1200, token);
    }

    async start() {
      if (this.running) return;
      this.running = true;
      this.abortToken += 1;
      const token = this.abortToken;

      try {
        if (this.settings.useDebuggerInput) {
          await this.sendBg({ type: 'CDP_ATTACH' });
        }

        await this.ensurePointerLockReady(token);

        // Initial scan before moving (check monsters in all modes; check Moonstone in ore modes)
        const initialScan = await this.scanNow({ endOfTunnel: false });
        if (initialScan.threat?.detected) {
          const threatDecision = await this.handleMonsterDetected(initialScan.threat, token);
          if (threatDecision === 'stop') return;
        }
        if (this.settings.pattern !== 'dirt_spade' && initialScan.found && initialScan.primary) {
          const decision = await this.handleOreDetected(initialScan, token);
          if (decision === 'stop') return;
        }

        while (this.running && token === this.abortToken) {
          const steps = buildGridCycleSteps(this.settings, this.stats.cyclesCompleted);
          for (const step of steps) {
            if (!this.running || token !== this.abortToken) break;

            if (step.type === 'dig_forward') {
              const res = await this.executeDigForward(step.blocks, step.label, token);
              if (res === 'stop') return;
            } else if (step.type === 'stationary_drill') {
              const res = await this.executeStationaryDrill(step.blocks, step.label, token);
              if (res === 'stop') return;
            } else if (step.type === 'dirt_forward') {
              const res = await this.executeDirtForward(step.blocks, step.label, token);
              if (res === 'stop') return;
            } else if (step.type === 'dirt_overhead') {
              const res = await this.executeDirtOverhead(step.label, token);
              if (res === 'stop') return;
            } else if (step.type === 'dirt_backward') {
              const res = await this.executeDirtBackward(step.blocks, step.label, token);
              if (res === 'stop') return;
            } else if (step.type === 'dirt_strafe') {
              const res = await this.executeDirtStrafe(step.direction, step.blocks, step.label, token);
              if (res === 'stop') return;
            } else if (step.type === 'walk_backward') {
              await this.executeWalkBackward(step.blocks, step.label, token);
            } else if (step.type === 'turn') {
              this.stats.currentStepLabel = step.label;
              this.emitStatus('turning', step.label);
              await this.turnCamera(step.yawDeg, 0, token);
              await this.sleep(120, token);
            }
          }

          if (this.running && token === this.abortToken) {
            this.stats.cyclesCompleted += 1;
            this.emitStatus('mining', `Completed cycle #${this.stats.cyclesCompleted}`);
          }
        }
      } catch (err) {
        if (err?.message !== 'ABORTED') {
          this.running = false;
          this.emitStatus('error', `Error: ${err?.message || String(err)}`);
        }
      } finally {
        await this.releaseAllInputs();
      }
    }

    async stop(reason = 'Stopped by user.') {
      this.running = false;
      this.abortToken += 1;
      await this.releaseAllInputs();
      this.stats.currentStepLabel = 'Stopped';
      this.emitStatus('idle', reason);
    }

    async calibrateTurn90() {
      if (this.running) return;
      this.abortToken += 1;
      const token = this.abortToken;
      await this.ensurePointerLockReady(token);
      this.emitStatus('calibrating', 'Testing +90° Right turn...');
      await this.turnCamera(90, 0, token);
      this.emitStatus('idle', '90° turn complete. Adjust "Px / 90°" if it under- or over-rotated.');
    }

    async calibrateOneBlockDig() {
      if (this.running) return;
      this.abortToken += 1;
      const token = this.abortToken;
      await this.ensurePointerLockReady(token);
      this.emitStatus('calibrating', 'Testing 1-block dig step...');
      await this.setMouseDig(true);
      await this.setKey('KeyW', true);
      await this.sleep(this.settings.msPerBlock, token);
      await this.setKey('KeyW', false);
      await this.setMouseDig(false);
      this.emitStatus('idle', '1-block dig test complete. Adjust "ms / Block" if needed.');
    }
  }

  return {
    DEFAULT_SETTINGS,
    buildGridCycleSteps,
    StripMinerController
  };
});
