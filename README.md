# 3D Globe Travel Studio

100% offline **9:16 (1080×1920) · 60fps** 3D globe travel route animator built with Three.js, Natural Earth 1:50m TopoJSON vectors, and a Van Wijk & Nuij spherical fly-to camera system.

All Timeline JSON processing and `.webm` video rendering runs locally in your browser with **zero network calls**.

---

## Quick Start on Your Laptop

### Option 1 — Instant Run (No `npm install` Required)
1. Download ZIP (or `git clone`) and unzip it on your laptop.
2. **Windows:** Double-click `start-local.bat`
   **macOS:** Double-click `start-local.command` *(or run `bash start-local.command` in Terminal)*
   **Or manually with Node / Python:**
   ```bash
   node server.js
   # then open http://localhost:8080
   ```
   *(You can also open `standalone/3D-Globe-Travel-Studio.html` directly in Chrome or Edge.)*

### Option 2 — Developer Mode (Vite Dev Server)
```bash
npm install
npm run dev
```
Then open the printed `http://localhost:5173` link in your browser.

---

## Features
- **Zero-Network Location History Parsers:** Supports Google `Timeline.json` (`semanticSegments`, `rawSignals`, and iOS array exports), `Records.json`, `Semantic Location History` (`timelineObjects`), and `GeoJSON`.
- **Reworked Van Wijk & Nuij Camera Trajectory:** Smoothly scales mid-flight zoom-out height to great-circle distance and dives cleanly down to tight regional/city focus (~690 km default frame width at `1.35×`) centered on every stop.
- **1:50m Vector Globe & Offline Geocoding:** 241 Natural Earth countries, 7,481 bundled global cities, and 236 vector SVG country flags — zero external map tiles or API calls.
- **Strict Privacy:** Date filters (`1Y`, `2Y`, `All`, `Custom`) are UI-only and never rendered onto the 1080×1920 video canvas.
- **60fps Video Export:** Export `1080×1920` `.webm` videos with `Flag + Name`, `Flag Only`, or `Name Only` badges in `Soft Cyan` or `Warm Gold` themes.

## Tests & Build
```bash
npm test
npm run build
```
