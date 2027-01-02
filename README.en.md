<div align="center">

# Vibe Logisim

**A modern Logisim workbench bringing fast simulation, reference docs, and AI collaboration together.**

Standard-component circuits are directly compatible with original Logisim (Logisim-ITA 2.16).

[中文](README.md) · [Download Latest](https://github.com/FIY-pc/vibe-logisim/releases/latest) · [Benchmarks](benchmarks/README.md) · [Release Notes](docs/releases/v27.1.3.en.md)

<p>
  <a href="https://raw.githubusercontent.com/FIY-pc/vibe-logisim/assets/v27.1.2/ai-workflow-demo.gif"><img src="https://raw.githubusercontent.com/FIY-pc/vibe-logisim/assets/v27.1.2/ai-workflow-demo.gif" width="49%" alt="AI building a 16-bit CPU and 40×25 color Text VRAM arcade from a PDF spec" /></a>
  <a href="https://raw.githubusercontent.com/FIY-pc/vibe-logisim/assets/v27.1.2/fast-sim-demo.gif"><img src="https://raw.githubusercontent.com/FIY-pc/vibe-logisim/assets/v27.1.2/fast-sim-demo.gif" width="49%" alt="16-bit CPU driving a 32×32 RGB332 VRAM Display over bus wires at ~16,350 tick/s" /></a>
</p>

</div>

## What You Can Do

- **Fast Simulation Engine**: Powered by [Slew](https://github.com/Zebraine/Slew) with automatic acceleration and full legacy fallback—smooth enough for full CPUs and large circuits.
- **Modern Logisim Workbench**: Side-by-side subcircuit panes, live waveform tracing, and drag-and-drop CSV/Excel truth-table synthesis.
- **Interactive Circuit Projects**: Built-in bus-driven **VRAM Display** and **Text VRAM**, alongside Custom Panels, keyboard-bound buttons, and mouse input—with one-click export to standalone original Logisim-ITA 2.16 packages.
- **Circuit-Aware AI Assistant**: Select a circuit region or reference PDFs, images, and other project files to build logic, explain wiring, or debug live signals, with diffable one-click undo. Works with ChatGPT, custom APIs, and local Codex.

## Simulation Performance

Median headless simulation time comparing the built-in fast engine against original Logisim-ITA 2.16.2.2 ([reproduction](benchmarks/README.md)):

| Workload | Platform | Legacy Engine | Fast Engine | Result |
| --- | --- | ---: | ---: | --- |
| 16-bit single-cycle CPU (197,893 ticks, headless) | Windows x64 | 30.06 s | **2.48 s** | **12.1× faster** |
| 64-line direct-mapped Cache (412,575 ticks, headless) | Windows x64 | 40.78 s | **2.93 s** | **13.9× faster** |
| 16-bit single-cycle CPU (197,893 ticks, headless) | Linux x64 | 22.28 s | **1.48 s** | **15.1× faster** |
| 64-line direct-mapped Cache (412,575 ticks, headless) | Linux x64 | 30.44 s | **2.02 s** | **15.1× faster** |

## Installation

Download the package for your OS from [Releases](https://github.com/FIY-pc/vibe-logisim/releases/latest) — no separate Java or runtime installation needed.

| Platform | Download | How to Run |
| --- | --- | --- |
| **Windows 10/11 (x64)** | `…-win32-x64-setup.exe` (Installer)<br>`…-win32-x64.zip` (Portable) | Launch from Start Menu (offline install requires WebView2 pre-installed); for portable, extract and run `start.cmd` |
| **Linux (x64)** | `…-linux-x64.deb` / `…-linux-x64.tar.xz` | Install `.deb`, or extract and run `./start.sh` (requires GTK 3 and WebKitGTK 4.1) |
| **macOS 13.5+ (Apple Silicon)** | `…-darwin-arm64.dmg` / `.zip` | Drag `Vibe Logisim.app` to Applications (preview build, not notarized) |
| **macOS 13.5+ (Intel)** | `…-darwin-x64.dmg` / `.zip` | Drag `Vibe Logisim.app` to Applications (preview build, not notarized) |

> macOS packages are currently preview builds with development signing and without Apple notarization; macOS may prompt for security approval on first launch.

**Headless Python SDK & CLI** (~5 MB, no desktop app, Java, or Node.js required — for autograders, scripted circuits, and external AI coding agents):

```sh
pip install vibelogisim
```

Offline `.whl` packages are also in [Releases](https://github.com/FIY-pc/vibe-logisim/releases/latest); see the [Python SDK Guide](sdk/python/README.md).

## Quick Start

1. **Open or create a circuit**: Open a single `.circ` file (manual save), or open a project folder to browse docs and libraries alongside your schematics.
2. **Design & simulate**:
   - Drag any subcircuit from the left circuit list to the right edge of the canvas to **inspect both side by side** on the same clock.
   - Use **Circuit → Generate Combinational Logic → Truth Table** to paste or drop CSV/Excel tables, test inputs in the preview, and apply to the canvas.
3. **Connect an AI assistant (optional)**: Click **Assistant** in the top-right corner and choose your setup:
   - **Custom API / ChatGPT sign-in**: Open Assistant Settings and pick custom API or ChatGPT sign-in.
   - **Local Codex**: Signed-in local Codex installations (Desktop app or CLI) are detected automatically. Start or resume threads in the sidebar, or enable circuit access under Assistant Settings → Codex to use `@Vibe Logisim` in Codex Desktop (or `$vibe-logisim` in Codex CLI; see the [Codex Integration Guide](plugins/codex/README.md)).

## Development

Built with Rust, Tauri 2, React 19, and TypeScript.

Install Node.js 24 (24.15.0+), rustup, JDK 17+, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), then run:

```sh
npm ci
npm run setup
npm run desktop
```

More docs: [Development](docs/development.md) · [Architecture](docs/architecture.md) · [Distribution](docs/distribution.md) · [Python SDK & CLI](sdk/python/README.md)

## Credits

- [Slew](https://github.com/Zebraine/Slew) (formerly `logisim-rs`; this project integrates its MIT-licensed `1d9f3dc` snapshot): Core Rust simulation and combinational logic synthesis engine (`logisim-core`, `logisim-sim`).
- [Logisim-ITA](https://github.com/Logisim-Ita/Logisim) (GPL-3.0): Original circuit format, compatibility simulation, and component library ecosystem.

## License

[GPL-3.0](LICENSE). Third-party notices for bundled components are listed in [THIRD_PARTY.md](THIRD_PARTY.md).
