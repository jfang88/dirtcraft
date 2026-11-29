// DirtCraft Moonstone Detector — Fast HSV Pixel Clustering & Direction Solver
// Works both in Chrome Extension content script (window.DirtCraftDetector) and Node test runner.

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DirtCraftDetector = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_COLOR_PROFILE = {
    hueMin: 175,
    hueMax: 222,
    satMin: 28,
    satMax: 100,
    valMin: 48,
    valMax: 100,
    minClusterPixels: 18,
    fovDegrees: 75
  };

  const DEFAULT_ROI = {
    top: 0.08,
    bottom: 0.82,
    left: 0.03,
    right: 0.97,
    maskHeldTool: true // Masks bottom-right held pickaxe/weapon region (x > 0.72, y > 0.55)
  };

  function rgbToHsv(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;

    let h = 0;
    if (d !== 0) {
      if (max === rn) {
        h = ((gn - bn) / d) % 6;
      } else if (max === gn) {
        h = (bn - rn) / d + 2;
      } else {
        h = (rn - gn) / d + 4;
      }
      h = Math.round(h * 60);
      if (h < 0) h += 360;
    }

    const s = max === 0 ? 0 : (d / max) * 100;
    const v = max * 100;
    return { h, s, v };
  }

  function hueMatches(h, hueMin, hueMax) {
    if (hueMin <= hueMax) {
      return h >= hueMin && h <= hueMax;
    }
    // Wrap-around across 360/0 (e.g., magenta/red ores)
    return h >= hueMin || h <= hueMax;
  }

  function pixelMatchesProfile(r, g, b, profile) {
    const { h, s, v } = rgbToHsv(r, g, b);
    if (s < profile.satMin || s > profile.satMax) return false;
    if (v < profile.valMin || v > profile.valMax) return false;
    return hueMatches(h, profile.hueMin, profile.hueMax);
  }

  function calibrateFromRgb(r, g, b, hueTolerance = 18) {
    const { h, s, v } = rgbToHsv(r, g, b);
    const hueMin = (h - hueTolerance + 360) % 360;
    const hueMax = (h + hueTolerance) % 360;
    return {
      hueMin: Math.round(hueMin),
      hueMax: Math.round(hueMax),
      satMin: Math.max(12, Math.round(s - 26)),
      satMax: 100,
      valMin: Math.max(25, Math.round(v - 28)),
      valMax: 100
    };
  }

  function describeDirection(normX, normY, fovDeg = 75) {
    const dx = normX - 0.5;
    const dy = normY - 0.5;
    const yawDeg = Math.round(dx * fovDeg);
    const vFovDeg = fovDeg * 0.62;
    const pitchDeg = Math.round(dy * vFovDeg);

    if (Math.abs(yawDeg) <= 4 && Math.abs(pitchDeg) <= 4) {
      return {
        yawDeg,
        pitchDeg,
        label: 'Dead Ahead (Crosshair Aligned)'
      };
    }

    const parts = [];
    if (Math.abs(yawDeg) > 3) {
      parts.push(`${Math.abs(yawDeg)}° ${yawDeg < 0 ? 'Left' : 'Right'}`);
    }
    if (Math.abs(pitchDeg) > 3) {
      parts.push(`${Math.abs(pitchDeg)}° ${pitchDeg < 0 ? 'Up' : 'Down'}`);
    }
    return {
      yawDeg,
      pitchDeg,
      label: parts.join(', ') || 'Dead Ahead'
    };
  }

  /**
   * Scans RGBA Uint8ClampedArray buffer for Moonstone Ore clusters.
   * @param {Uint8ClampedArray|Uint8Array} rgba - Raw RGBA pixel array
   * @param {number} width - Frame width in pixels
   * @param {number} height - Frame height in pixels
   * @param {object} options - { profile, roi, excludeRects, stride, cellSize }
   */
  function scanRgbaFrame(rgba, width, height, options = {}) {
    const profile = { ...DEFAULT_COLOR_PROFILE, ...(options.profile || {}) };
    const roi = { ...DEFAULT_ROI, ...(options.roi || {}) };
    const excludeRects = options.excludeRects || []; // normalized { left, top, right, bottom }
    const stride = Math.max(1, options.stride || 2);
    const cellSize = Math.max(4, options.cellSize || 10);

    const cols = Math.ceil(width / cellSize);
    const rows = Math.ceil(height / cellSize);
    const cellCounts = new Int32Array(cols * rows);
    const cellSumX = new Float64Array(cols * rows);
    const cellSumY = new Float64Array(cols * rows);

    const minX = Math.max(0, Math.floor(width * roi.left));
    const maxX = Math.min(width - 1, Math.ceil(width * roi.right));
    const minY = Math.max(0, Math.floor(height * roi.top));
    const maxY = Math.min(height - 1, Math.ceil(height * roi.bottom));

    const sampleWeight = stride * stride;

    for (let y = minY; y <= maxY; y += stride) {
      const ny = y / height;
      const rowOffset = y * width;

      for (let x = minX; x <= maxX; x += stride) {
        const nx = x / width;

        // Mask first-person held pickaxe/weapon in bottom-right corner
        if (roi.maskHeldTool && nx > 0.72 && ny > 0.55) {
          continue;
        }

        // Mask excluded UI rectangles (e.g. our own HUD overlay)
        let excluded = false;
        for (let i = 0; i < excludeRects.length; i++) {
          const r = excludeRects[i];
          if (nx >= r.left && nx <= r.right && ny >= r.top && ny <= r.bottom) {
            excluded = true;
            break;
          }
        }
        if (excluded) continue;

        const idx = (rowOffset + x) * 4;
        const r = rgba[idx];
        const g = rgba[idx + 1];
        const b = rgba[idx + 2];

        if (pixelMatchesProfile(r, g, b, profile)) {
          const cx = Math.floor(x / cellSize);
          const cy = Math.floor(y / cellSize);
          const cIdx = cy * cols + cx;
          cellCounts[cIdx] += sampleWeight;
          cellSumX[cIdx] += x * sampleWeight;
          cellSumY[cIdx] += y * sampleWeight;
        }
      }
    }

    // 8-connected BFS clustering over active cells
    const visited = new Uint8Array(cols * rows);
    const clusters = [];
    const queue = [];

    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        const startIdx = cy * cols + cx;
        if (cellCounts[startIdx] === 0 || visited[startIdx]) continue;

        visited[startIdx] = 1;
        queue.length = 0;
        queue.push(startIdx);

        let totalPixels = 0;
        let sumX = 0;
        let sumY = 0;
        let minCellX = cx;
        let maxCellX = cx;
        let minCellY = cy;
        let maxCellY = cy;

        while (queue.length > 0) {
          const cur = queue.pop();
          const qy = Math.floor(cur / cols);
          const qx = cur - qy * cols;

          totalPixels += cellCounts[cur];
          sumX += cellSumX[cur];
          sumY += cellSumY[cur];

          if (qx < minCellX) minCellX = qx;
          if (qx > maxCellX) maxCellX = qx;
          if (qy < minCellY) minCellY = qy;
          if (qy > maxCellY) maxCellY = qy;

          for (let dy = -1; dy <= 1; dy++) {
            const nbhY = qy + dy;
            if (nbhY < 0 || nbhY >= rows) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nbhX = qx + dx;
              if (nbhX < 0 || nbhX >= cols) continue;
              const nbhIdx = nbhY * cols + nbhX;
              if (!visited[nbhIdx] && cellCounts[nbhIdx] > 0) {
                visited[nbhIdx] = 1;
                queue.push(nbhIdx);
              }
            }
          }
        }

        if (totalPixels >= profile.minClusterPixels) {
          const centerX = sumX / totalPixels / width;
          const centerY = sumY / totalPixels / height;
          const distFromCenter = Math.hypot(centerX - 0.5, centerY - 0.5);
          const dir = describeDirection(centerX, centerY, profile.fovDegrees);

          clusters.push({
            pixelCount: totalPixels,
            x: Number(centerX.toFixed(4)),
            y: Number(centerY.toFixed(4)),
            bbox: {
              left: Number(((minCellX * cellSize) / width).toFixed(4)),
              top: Number(((minCellY * cellSize) / height).toFixed(4)),
              right: Number((Math.min(width, (maxCellX + 1) * cellSize) / width).toFixed(4)),
              bottom: Number((Math.min(height, (maxCellY + 1) * cellSize) / height).toFixed(4))
            },
            yawDeg: dir.yawDeg,
            pitchDeg: dir.pitchDeg,
            direction: dir.label,
            // Prefer large clusters closer to the crosshair
            score: totalPixels / (0.35 + distFromCenter)
          });
        }
      }
    }

    clusters.sort((a, b) => b.score - a.score);
    const primary = clusters[0] || null;
    const threat = detectThreatInRgba(rgba, width, height, { roi, excludeRects, fovDegrees: profile.fovDegrees });
    const motionSignature = computeMotionSignature(rgba, width, height);

    return {
      found: Boolean(primary),
      primary,
      clusters: clusters.slice(0, 5),
      threat,
      motionSignature,
      scannedSize: { width, height }
    };
  }

  /**
   * Detects hostile monster red eyes/bodies inside the 3D tunnel ROI or full-screen red damage flashes,
   * while masking out bottom health hearts / hotbar (y > 0.80) and HUD excludeRects.
   */
  function detectThreatInRgba(rgba, width, height, options = {}) {
    const roi = { ...DEFAULT_ROI, ...(options.roi || {}) };
    const excludeRects = options.excludeRects || [];
    const fovDegrees = options.fovDegrees || 75;
    const stride = 3;

    const minX = Math.floor(width * roi.left);
    const maxX = Math.ceil(width * roi.right) - 1;
    const minY = Math.floor(height * 0.12); // Skip top health bars if any
    const maxY = Math.ceil(height * 0.78) - 1; // Skip bottom health hearts / hotbar

    let redPixels = 0;
    let totalSampled = 0;
    let sumX = 0;
    let sumY = 0;

    for (let y = minY; y <= maxY; y += stride) {
      const ny = y / height;
      const rowOffset = y * width;
      for (let x = minX; x <= maxX; x += stride) {
        const nx = x / width;
        if (roi.maskHeldTool && nx > 0.72 && ny > 0.55) continue;

        let excluded = false;
        for (let i = 0; i < excludeRects.length; i++) {
          const r = excludeRects[i];
          if (nx >= r.left && nx <= r.right && ny >= r.top && ny <= r.bottom) {
            excluded = true;
            break;
          }
        }
        if (excluded) continue;

        totalSampled++;
        const idx = (rowOffset + x) * 4;
        const r = rgba[idx];
        const g = rgba[idx + 1];
        const b = rgba[idx + 2];

        // Strong crimson/red hit-flash or hostile mob glow
        if (r >= 155 && r > g * 2.15 && r > b * 2.15) {
          redPixels++;
          sumX += x;
          sumY += y;
        }
      }
    }

    const redRatio = totalSampled > 0 ? redPixels / totalSampled : 0;
    const damageFlash = redRatio >= 0.035;
    const mobSpotted = redPixels >= Math.max(10, Math.round((width * height) / 9000));

    if (!damageFlash && !mobSpotted) {
      return { detected: false, reason: null, x: 0.5, y: 0.5, yawDeg: 0, pitchDeg: 0, direction: '—' };
    }

    const cx = redPixels > 0 ? sumX / redPixels / width : 0.5;
    const cy = redPixels > 0 ? sumY / redPixels / height : 0.5;
    const dir = describeDirection(cx, cy, fovDegrees);

    return {
      detected: true,
      reason: damageFlash ? 'damage_flash' : 'hostile_entity',
      redRatio: Number(redRatio.toFixed(4)),
      x: Number(cx.toFixed(4)),
      y: Number(cy.toFixed(4)),
      yawDeg: dir.yawDeg,
      pitchDeg: dir.pitchDeg,
      direction: dir.label
    };
  }

  /**
   * Computes a 12x8 luminance signature of the central tunnel view to detect if the player is stuck on terrain.
   */
  function computeMotionSignature(rgba, width, height) {
    const gx = 12;
    const gy = 8;
    const sig = new Float32Array(gx * gy);
    const x0 = Math.floor(width * 0.18);
    const y0 = Math.floor(height * 0.18);
    const wSpan = Math.max(gx, Math.floor(width * 0.64));
    const hSpan = Math.max(gy, Math.floor(height * 0.56));

    for (let cy = 0; cy < gy; cy++) {
      const py = y0 + Math.floor(((cy + 0.5) * hSpan) / gy);
      for (let cx = 0; cx < gx; cx++) {
        const px = x0 + Math.floor(((cx + 0.5) * wSpan) / gx);
        const idx = (py * width + px) * 4;
        sig[cy * gx + cx] = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      }
    }
    return Array.from(sig);
  }

  function computeSignatureDelta(sigA, sigB) {
    if (!sigA || !sigB || sigA.length !== sigB.length || sigA.length === 0) return Infinity;
    let sumDiff = 0;
    for (let i = 0; i < sigA.length; i++) {
      sumDiff += Math.abs(sigA[i] - sigB[i]);
    }
    return sumDiff / sigA.length;
  }

  async function scanDataUrl(dataUrl, options = {}) {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('Failed to decode captured frame'));
      img.src = dataUrl;
    });

    // Downscale massive Retina frames to ~960px wide for ultra-fast (<3ms) scanning
    const maxWidth = options.maxScanWidth || 960;
    const scale = img.width > maxWidth ? maxWidth / img.width : 1;
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);

    // Adjust minClusterPixels proportionally when downscaled
    const scaledMinPixels = Math.max(
      6,
      Math.round(((options.profile?.minClusterPixels ?? DEFAULT_COLOR_PROFILE.minClusterPixels) * scale * scale))
    );

    return scanRgbaFrame(imageData.data, width, height, {
      ...options,
      stride: 1,
      cellSize: Math.max(6, Math.round(10 * scale)),
      profile: {
        ...(options.profile || {}),
        minClusterPixels: scaledMinPixels
      }
    });
  }

  return {
    DEFAULT_COLOR_PROFILE,
    DEFAULT_ROI,
    rgbToHsv,
    calibrateFromRgb,
    pixelMatchesProfile,
    describeDirection,
    detectThreatInRgba,
    computeMotionSignature,
    computeSignatureDelta,
    scanRgbaFrame,
    scanDataUrl
  };
});

