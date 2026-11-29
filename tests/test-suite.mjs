// Automated test suite for DirtCraft Moonstone Detector, Strip-Mine Planner & Manifest Integrity
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const detector = require('../extension/content/detector.js');
const miner = require('../extension/content/miner-engine.js');

const W = 480;
const H = 270;

function makeStoneFrame() {
  const buf = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = 54;     // R (dark grey stone)
    buf[i + 1] = 56; // G
    buf[i + 2] = 62; // B
    buf[i + 3] = 255;
  }
  return buf;
}

function paintRect(buf, x0, y0, w, h, [r, g, b]) {
  for (let y = y0; y < y0 + h; y++) {
    if (y < 0 || y >= H) continue;
    for (let x = x0; x < x0 + w; x++) {
      if (x < 0 || x >= W) continue;
      const idx = (y * W + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }
}

console.log('1. Testing HSV conversion & Moonstone color matching...');
{
  const hsv = detector.rgbToHsv(58, 218, 255);
  assert.ok(hsv.h >= 185 && hsv.h <= 200, `Expected cyan-blue hue, got ${hsv.h}`);
  assert.equal(detector.pixelMatchesProfile(58, 218, 255, detector.DEFAULT_COLOR_PROFILE), true);
  assert.equal(detector.pixelMatchesProfile(65, 68, 72, detector.DEFAULT_COLOR_PROFILE), false);
}

console.log('2. Testing empty stone frame + hotbar & held-pickaxe false-positive masks...');
{
  const frame = makeStoneFrame();
  // Paint cyan held pickaxe in bottom-right & cyan icon in bottom hotbar
  paintRect(frame, Math.floor(W * 0.80), Math.floor(H * 0.72), 45, 25, [56, 189, 248]);
  paintRect(frame, Math.floor(W * 0.48), Math.floor(H * 0.90), 24, 18, [56, 189, 248]);
  // Paint cyan badge inside HUD exclusion rect in top-left
  paintRect(frame, 20, 30, 30, 20, [56, 189, 248]);

  const res = detector.scanRgbaFrame(frame, W, H, {
    excludeRects: [{ left: 0, top: 0, right: 0.25, bottom: 0.30 }]
  });
  assert.equal(res.found, false, 'Held pickaxe, hotbar, and HUD rect must NOT trigger false ore detection');
}

console.log('3. Testing Moonstone Ore cluster detection & directional angle calculation...');
{
  const frame = makeStoneFrame();
  // Paint Moonstone Ore vein on left-upper tunnel wall around (0.25, 0.40)
  paintRect(frame, Math.floor(W * 0.25) - 6, Math.floor(H * 0.40) - 6, 12, 12, [58, 218, 255]);

  const res = detector.scanRgbaFrame(frame, W, H);
  assert.equal(res.found, true, 'Expected Moonstone cluster to be detected');
  assert.ok(Math.abs(res.primary.x - 0.25) < 0.03, `Centroid X near 0.25, got ${res.primary.x}`);
  assert.ok(Math.abs(res.primary.y - 0.40) < 0.03, `Centroid Y near 0.40, got ${res.primary.y}`);
  assert.ok(res.primary.yawDeg < -10, `Expected Left negative yaw, got ${res.primary.yawDeg}`);
  assert.ok(res.primary.direction.includes('Left'), `Expected direction label to include Left, got "${res.primary.direction}"`);
}

console.log('4. Testing Eyedropper color calibration (custom violet-blue ore)...');
{
  const cal = detector.calibrateFromRgb(150, 95, 255, 16);
  assert.equal(detector.pixelMatchesProfile(152, 98, 250, { ...detector.DEFAULT_COLOR_PROFILE, ...cal }), true);
  assert.equal(detector.pixelMatchesProfile(70, 70, 70, { ...detector.DEFAULT_COLOR_PROFILE, ...cal }), false);
}

console.log('5. Testing 6-Sq Side-Drill Spine, Dirt Spade, Serpentine & Branch planners...');
{
  // Default 6-block Side-Drill Spine: net yaw must be 0° and drills 6 blocks Left & Right
  assert.equal(miner.DEFAULT_SETTINGS.pattern, 'spine_drill6');
  assert.equal(miner.DEFAULT_SETTINGS.tunnelLength, 6);
  const drill6 = miner.buildGridCycleSteps({ pattern: 'spine_drill6', tunnelLength: 6, laneSpacing: 3 }, 0);
  const drillTurns = drill6.filter((s) => s.type === 'turn').reduce((sum, s) => sum + s.yawDeg, 0);
  const sideDrills = drill6.filter((s) => s.type === 'stationary_drill');
  assert.equal(drillTurns, 0, `6-block drill spine net yaw must be 0°, got ${drillTurns}`);
  assert.equal(sideDrills.length, 2, 'Should drill both Left and Right walls');
  assert.equal(sideDrills[0].blocks, 6);
  assert.equal(sideDrills[1].blocks, 6);

  // Dirt Spade mode: forward segments + overhead drops + backward sweep matching forward distance
  const dirtSteps = miner.buildGridCycleSteps({ pattern: 'dirt_spade', tunnelLength: 6, dirtShiftLane: false }, 0);
  const fwdTotal = dirtSteps.filter((s) => s.type === 'dirt_forward').reduce((sum, s) => sum + s.blocks, 0);
  const bwdTotal = dirtSteps.filter((s) => s.type === 'dirt_backward').reduce((sum, s) => sum + s.blocks, 0);
  const overheadCount = dirtSteps.filter((s) => s.type === 'dirt_overhead').length;
  assert.equal(fwdTotal, 6, 'Dirt forward segments should sum to 6 squares');
  assert.equal(bwdTotal, 6, 'Dirt backward return should equal forward distance');
  assert.ok(overheadCount >= 2, 'Dirt mode should include overhead gravity dig steps');

  const dirtShifted = miner.buildGridCycleSteps({ pattern: 'dirt_spade', tunnelLength: 6, dirtShiftLane: true }, 0);
  assert.ok(dirtShifted.some((s) => s.type === 'dirt_strafe'), 'dirtShiftLane should append a sideways strafe step');

  // Serpentine alternates Right (+90,+90) and Left (-90,-90)
  const c0 = miner.buildGridCycleSteps({ pattern: 'serpentine', tunnelLength: 6, laneSpacing: 3 }, 0);
  const c1 = miner.buildGridCycleSteps({ pattern: 'serpentine', tunnelLength: 6, laneSpacing: 3 }, 1);
  assert.equal(c0[0].blocks, 6);
  assert.equal(c0[1].yawDeg, 90);
  assert.equal(c0[2].blocks, 3);
  assert.equal(c0[3].yawDeg, 90);
  assert.equal(c1[1].yawDeg, -90);
  assert.equal(c1[3].yawDeg, -90);

  // Spine + Branch net yaw over a full cycle must equal 0° so spine never drifts!
  const branchSteps = miner.buildGridCycleSteps({ pattern: 'branch', tunnelLength: 6, laneSpacing: 3 }, 0);
  const netYaw = branchSteps
    .filter((s) => s.type === 'turn')
    .reduce((sum, s) => sum + s.yawDeg, 0);
  assert.equal(netYaw % 360, 0, `Branch cycle net yaw must be 0°, got ${netYaw}`);
}

console.log('6. Validating Chrome Extension manifest.json and referenced assets...');
{
  const extDir = path.resolve(import.meta.dirname, '../extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);

  const filesToCheck = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap((cs) => [...(cs.css || []), ...(cs.js || [])])
  ];

  for (const rel of filesToCheck) {
    const full = path.join(extDir, rel);
    assert.ok(fs.existsSync(full), `Missing extension asset: ${rel}`);
  }
}

console.log('7. Testing Monster / Damage detection & bottom health-heart exclusion...');
{
  const safeFrame = makeStoneFrame();
  // Red health hearts at bottom (y = 0.85) must NOT trigger a monster threat
  paintRect(safeFrame, Math.floor(W * 0.35), Math.floor(H * 0.85), 80, 18, [220, 30, 30]);
  const safeRes = detector.scanRgbaFrame(safeFrame, W, H);
  assert.equal(safeRes.threat.detected, false, 'Bottom health hearts must not trigger monster alert');

  // Hostile monster / red damage flash inside the tunnel (x = 0.60, y = 0.48) MUST trigger threat
  const monsterFrame = makeStoneFrame();
  paintRect(monsterFrame, Math.floor(W * 0.60) - 18, Math.floor(H * 0.48) - 24, 36, 48, [220, 28, 28]);
  const threatRes = detector.scanRgbaFrame(monsterFrame, W, H);
  assert.equal(threatRes.threat.detected, true, 'Hostile monster in tunnel must be detected');
  assert.ok(threatRes.threat.yawDeg > 4, `Expected Right positive yaw toward monster, got ${threatRes.threat.yawDeg}`);
}

console.log('8. Testing Stuck-Frame motion signature delta...');
{
  const f1 = makeStoneFrame();
  const f2 = makeStoneFrame();
  const sig1 = detector.computeMotionSignature(f1, W, H);
  const sig2 = detector.computeMotionSignature(f2, W, H);
  assert.equal(detector.computeSignatureDelta(sig1, sig2), 0, 'Identical frames should have 0 delta (stuck)');

  paintRect(f2, 120, 60, 180, 110, [180, 190, 200]);
  const sigMoved = detector.computeMotionSignature(f2, W, H);
  assert.ok(detector.computeSignatureDelta(sig1, sigMoved) > 10, 'Changed tunnel frame should have high delta');
}

console.log('\n✅ All DirtCraft unit & manifest checks passed!');

