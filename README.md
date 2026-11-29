# DirtCraft Moonstone Strip-Miner & Vision Finder

A Chrome Extension (Manifest V3) and 3D underground voxel test sandbox built for automated grid strip-mining and visual **Moonstone Ore** detection (character feet register at **Y = -86**, Moonstone Ore spawns at head/eye level **Y = -85**).

## Features

- **6-Block Drill & Strip-Mining Modes**
  - **6-Sq Side-Drill Spine (Default)**: Advances 3 squares along a center spine, turns Left `-90°` to drill 6 squares straight into the wall & scan down the bore for `-85` Moonstone, turns `+180°` to drill 6 squares Right & scan, and re-aligns with the spine (covering a 13-square wide swath with zero side-tunnel walking).
  - **Serpentine (Snake) & Walk-In Branch Grids**: Configurable 6-square (or custom length) snake lanes and walk-in branches spaced 3 squares apart.
- **Dirt Spade Farming Mode (`Dirt Spade: Back/Forth + Up`)**
  - Moves forward in straight-line segments using the spade, tilts the camera straight up (`-72°`) to dig out overhead dirt so gravity drops it onto the ground, levels back to `0°`, and sweeps backward along the trench to collect drops continuously (with an optional 1-square sideways shift per pass).
- **Auto-Jump / Unstuck Movement (`Space` + Strafe Wiggle)**
  - Compares consecutive tunnel frame signatures while digging; if blocked on uneven `-86`/`-85` rock or ledges, automatically hops (`Space`), wiggles (`A`/`D`), and sweeps pitch to clear obstacles—or can jump periodically on every dig step.
- **Monster & Damage Defense**
  - Detects hostile underground monsters and red hit-flashes (while masking out bottom HUD health hearts) via pixel analysis and Vision LLM.
  - Configurable responses: **Fight Back & Pause** (aims at threat, jump-swings + strafes, steps back, and sounds alarm), **Auto-Fight & Resume**, or **Alarm & Pause Only**.
- **Fast Canvas HSV Pixel Clustering (`< 5ms` per scan)**
  - Captures rendered frames via `chrome.tabs.captureVisibleTab` (works on any WebGL `<canvas>`, even when `preserveDrawingBuffer` is `false` and HUD/coordinates are drawn inside the canvas).
  - Automatically masks out the bottom hotbar, right-hand held pickaxe, and the extension's own HUD panel to prevent false positives.
  - Draws a live target bounding box + directional guide arrow from your crosshair (e.g., `MOONSTONE (-85): 14° Left, 3° Up`).
- **Interactive Calibration & Eyedropper**
  - **🎯 Pick Color**: Click directly on any Moonstone crystal pixel on screen to auto-calibrate HSV bounds.
  - **↻ Test 90° Turn** & **⛏ Test 1-Sq Dig**: Dial in exact mouse sensitivity (`pixelsPer90Deg`) and digging walk speed (`msPerBlock`) in seconds.
- **Optional Vision LLM Integration (Hybrid or Full Loop)**
  - Supports **Google Gemini** (`gemini-2.5-flash`) and **OpenAI-compatible** (`gpt-4o-mini`, OpenRouter, or local Ollama `http://localhost:11434/v1`) endpoints.
  - Confirms candidate Moonstone veins at `-85`, checks for hostile monsters, and reads on-canvas `Y = -86` coordinates.
- **Trusted Browser Input + Pointer Lock Hotkeys**
  - Combines Chrome DevTools Protocol (`chrome.debugger` `Input.dispatchKeyEvent` / `Input.dispatchMouseEvent`) with Pointer Lock `movementX`/`movementY` deltas.

## Repository Structure

```text
dirtcraft/
├── extension/                # Chrome Extension (Manifest V3) — load this folder unpacked
│   ├── manifest.json
│   ├── background.js         # Tab frame capture, CDP trusted input, Gemini/OpenAI API client
│   ├── content/
│   │   ├── detector.js       # HSV pixel scanner, ROI masks, connected-component clustering
│   │   ├── miner-engine.js   # Serpentine/Branch grid state machine & camera/input controller
│   │   ├── overlay.js        # Draggable in-game HUD, target overlay canvas, eyedropper
│   │   └── overlay.css
│   └── popup/                # Toolbar launcher popup
├── simulator/
│   └── index.html            # 3D voxel underground test sandbox at Y = -86 with Moonstone veins
└── tests/
    └── test-suite.mjs        # Automated Node unit tests
```

## Quick Start

### 1. Load the Chrome Extension
1. Open Chrome / Chromium and navigate to `chrome://extensions`.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `extension/` folder in this repository.

### 2. Test in the Included Y = -86 Voxel Sandbox
1. Serve or open `simulator/index.html` in Chrome (e.g., `npx serve simulator` or `python3 -m http.server 8080`).
2. The **DirtCraft Miner** HUD opens automatically in the top-left corner (or press `Alt+M` on any game tab).
3. Click the game canvas to lock your cursor, then press **`Alt+G`** to watch it autonomously strip-mine 18-block tunnels and lock onto glowing Moonstone Ore veins!

### 3. Calibrate on Your Target Web Game
1. Equip your digging pickaxe at **Y = -86** and press **`Alt+M`** (or click the extension icon -> **Launch In-Game HUD**).
2. Open the **Calibrate** tab in the HUD:
   - Click **↻ Test 90° Turn** and adjust **Turn 90° (pixels)** until the character rotates an exact 90°.
   - Click **⛏ Test 1-Sq Dig** and adjust **Walk+Dig (ms / sq)** so holding click + `W` advances ~1 block.
   - When you see Moonstone Ore once, click **🎯 Pick Color** and click the ore crystal to lock in its exact color profile.
   - Toggle **2-Block Pitch Sweep** on if your pickaxe requires nodding up/down to clear a 2-block-high tunnel while walking.

## Hotkeys (Work While Cursor Is Pointer-Locked)

| Shortcut | Action |
| :--- | :--- |
| `Alt + M` | Show / Hide the in-game DirtCraft HUD |
| `Alt + G` | Start / Pause automated grid strip-mining |
| `Alt + X` | Run a single visual scan for Moonstone direction |
| `Alt + S` | **Emergency Stop** — immediately halts and releases all keys/clicks |

## Running Automated Tests

```bash
node tests/test-suite.mjs
```
