# RTL Smart — Smart Runtime Text-Direction Corrector for Pake Apps

RTL Smart is a lightweight, persistent layer installed on top of [Pake](https://github.com/tw93/Pake) (Tauri) desktop apps. At runtime it:

- renders Persian / Arabic / Hebrew text **right-to-left (RTL)**,
- keeps English text **left-to-right (LTR)**,
- decides mixed Persian + English text with a weighted heuristic,
- updates inputs, textareas and `contenteditable` editors as you type,
- aligns list markers (bullets / numbers) with the item's direction, so in Persian lists the bullets sit on the right,
- covers dynamic content (tweets, chat messages, search results, Shadow DOM, cross-origin iframes) live.

Persian documentation: [README.md](README.md)

## Platform support

| Platform | Web engine | Injection method | Status |
|---|---|---|---|
| **Windows** | WebView2 (Chromium) | wrapper exe + Node.js host over CDP | ✅ tested on real WebView2 (DeepSeek, Twitter, Excalidraw) |
| **Linux** | WebKitGTK (webkit2gtk-4.0 / 4.1) | shell wrapper + `LD_PRELOAD` hook (`linux/rtl-hook.c`) | 🧪 source and installers ready; needs testing on a real Linux machine |
| **macOS** | WKWebView | shell wrapper + `DYLD_INSERT_LIBRARIES` hook (`macos/rtl-hook.m`) | 🧪 source and installers ready; needs testing on a real Mac |

## Architecture

### Windows (WebView2)

```
shortcut / taskbar item
        │
        ▼
pake-xxx.exe  (RTLWrapper)
        │  spawns hidden
        ▼
node host.mjs --exe pake-xxx.rtl-orig.exe
   • picks a free 127.0.0.1 port
   • sets WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS only for this child
   • launches the original exe
   • attaches via CDP and injects the engine into every page / iframe /
     new document (Page.addScriptToEvaluateOnNewDocument)
        │
        ▼
WebView2 (original app)  ──►  engine/rtl-engine.js
```

If Node.js or the host is missing, the wrapper falls back to launching the original exe directly (without injection).

### Linux (WebKitGTK) and macOS (WKWebView)

On Linux and macOS, Pake uses the native WebKit WebView instead of WebView2, so the engine is injected as a **UserScript**:

```
pake-xxx (shell wrapper)  ──►  pake-xxx.rtl-orig (original app)
   │  Linux:  LD_PRELOAD=librtl_smart_hook.so
   │  macOS:  DYLD_INSERT_LIBRARIES=librtl_smart_hook.dylib
   ▼
hook inside the app process:
   Linux:  webkit_user_content_manager_new() → webkit_user_content_manager_add_script()
   macOS:  -[WKWebView initWithFrame:configuration:] / -[WKUserContentController addUserScript:]
   ▼
WebKitUserScript / WKUserScript (document start, all frames) → engine/rtl-engine.js
```

- **Linux** (`linux/rtl-hook.c`): interposes `webkit_user_content_manager_new` (the function wry calls for every WebView) through `LD_PRELOAD` and registers the engine as a `WebKitUserScript` with `DOCUMENT_START` timing and `ALL_FRAMES`. It is not linked against WebKit at build time; symbols are resolved with `dlsym(RTLD_NEXT, ...)`, so a plain C compiler is enough and it works with both `webkit2gtk-4.0` and `4.1`.
- **macOS** (`macos/rtl-hook.m`): swizzles `-[WKWebView initWithFrame:configuration:]` (adds the engine to the configuration's `userContentController` before the web view is created) and `-[WKUserContentController addUserScript:]` (fallback, alongside Tauri's own initialization scripts). The engine is registered as a `WKUserScript` with `WKUserScriptInjectionTimeAtDocumentStart` and `forMainFrameOnly:NO`.

### Why this approach

Windows findings:

1. The apps are **Pake / Tauri 2.12.7** and render remote sites in **WebView2** (Edge 144).
2. The WebView2 extension route (`--load-extension`) did **not** work: the arguments reached the engine but the extension never loaded.
3. **CDP** via `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` works: the variable is merged with Tauri's own arguments, and `Target.setAutoAttach` with `flatten: true` exposes pages and iframes.
4. The variable is **never set globally**; only the wrapped app's child process receives it, so the debugging port is not opened for other WebView2 apps.
5. On Linux/macOS, wry creates a `WebKitUserContentManager` / `WKUserContentController` per WebView and registers its initialization scripts there; the hooks attach at exactly that point, with no debugging port and no changes to the app.

## Repository layout

| Path | Purpose |
|---|---|
| `engine/rtl-engine.js` | Injected engine: direction detection, `dir`/alignment, MutationObserver, inputs, lists, Shadow DOM |
| `host/host.mjs` | Windows companion process (Node.js): private debugging port, CDP attach, engine injection |
| `wrapper/RTLWrapper.cs` | C# wrapper source compiled per app with the app's own icon |
| `scripts/Install-RTL.ps1` / `scripts/Uninstall-RTL.ps1` | Windows installer / uninstaller |
| `Install-RTL.cmd` / `Uninstall-RTL.cmd` | Double-click entry points for Windows (auto UAC) |
| `linux/rtl-hook.c` | `LD_PRELOAD` WebKitGTK hook |
| `linux/install.sh` / `linux/uninstall.sh` | Linux installer / uninstaller |
| `macos/rtl-hook.m` | `DYLD_INSERT_LIBRARIES` WKWebView hook |
| `macos/install.sh` / `macos/uninstall.sh` | macOS installer / uninstaller (re-signs apps ad-hoc) |
| `config.json` | Engine configuration |
| `tests/` | 43-check test page, local server, CDP helper |
| `analysis/` | REA outputs for the 7 Windows apps and `rea-summary.json` |

### How the executable is replaced

- **Windows**: `pake-xxx.exe` is renamed to `pake-xxx.rtl-orig.exe`; a wrapper compiled with the app's own icon (`png\*_256.ico`) is placed at `pake-xxx.exe`. All launch paths (Start Menu, desktop, taskbar, MSI "Launch") therefore go through the wrapper. Taskbar identity (`com.pake.<hash>`) and WebView2 profile data are preserved.
- **Linux**: the original binary is renamed to `<name>.rtl-orig` and a shell wrapper with the same name/path is installed, so launchers, `.desktop` entries and symlinks keep working.
- **macOS**: the app's `Contents/MacOS/<exec>` is renamed to `<exec>.rtl-orig`, a shell wrapper is placed at `<exec>`, and the bundle is re-signed ad-hoc.

## Installation

### Requirements

- **Windows**: Windows 10/11 x64, [Node.js 22+](https://nodejs.org/), .NET Framework 4 (`csc.exe` ships with Windows).
- **Linux**: a C compiler (`gcc` or `clang`) only at install time to build the hook (e.g. `sudo apt install build-essential`). Node.js is not needed.
- **macOS**: Xcode Command Line Tools for `clang` (`xcode-select --install`). Node.js is not needed.

### Windows

```powershell
# double-click Install-RTL.cmd (requests admin automatically), or:
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Install-RTL.ps1

# options
.\scripts\Install-RTL.ps1 -App DeepSeek,Twitter
.\scripts\Install-RTL.ps1 -ExtraExe "C:\Path\To\App.exe"
.\scripts\Install-RTL.ps1 -DryRun
```

Auto-detected targets: apps registered in the Uninstall registry with `Publisher = pake`, the default `C:\Program Files\{ChatGPT,DeepSeek,Excalidraw,Gemini,Grok,Qwerty,Twitter}` paths, and apps already recorded in `install-state.json`. The installer is idempotent; re-run it to refresh wrapped apps after changing `host.mjs` or `rtl-engine.js`.

### Linux

```bash
git clone https://github.com/saeead/rtl-smart.git
cd rtl-smart
chmod +x linux/install.sh linux/uninstall.sh
./linux/install.sh

# options
./linux/install.sh --dry-run
./linux/install.sh --app /usr/bin/pake-deepseek
./linux/install.sh --app /opt/DeepSeek/pake-deepseek
```

Auto-detected targets: `pake-*` executables in `/usr/bin`, `/usr/local/bin`, `~/.local/bin`, `/opt` (up to two levels deep), and `.desktop` entries whose `Exec` is `pake-*`. `sudo` is used automatically when a target directory is not writable.

Notes:

- **AppImage** is not wrapped automatically (it is a self-mounting image). Prefer the `.deb`/`.rpm` package, or extract the AppImage with `--appimage-extract` and pass the binary path via `--app`.
- Quit and reopen the app after installing.
- Debug: run the app with `RTL_SMART_DEBUG=1` to write `~/.local/share/rtl-smart/logs/hook.log`.

### macOS

```bash
cd rtl-smart
chmod +x macos/install.sh macos/uninstall.sh
./macos/install.sh

# options
./macos/install.sh --dry-run
./macos/install.sh --app "/Applications/DeepSeek.app"
```

Auto-detected targets: `.app` bundles in `/Applications` and `~/Applications` whose `CFBundleIdentifier` is `com.pake` / `com.pake.*`, whose name contains `Pake`, or whose executable starts with `pake-`.

Notes:

- Quit the app before installing.
- After wrapping, the bundle is re-signed ad-hoc (`codesign --force --deep --sign -`) and the quarantine attribute is removed so macOS allows `DYLD_INSERT_LIBRARIES`.
- After installing/updating the app from a DMG, run `./macos/install.sh` again.

### Uninstall

```powershell
Uninstall-RTL.cmd
# or
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Uninstall-RTL.ps1
```

```bash
./linux/uninstall.sh                 # restore all recorded apps + remove runtime
./linux/uninstall.sh --keep-runtime  # restore apps, keep config/logs
./linux/uninstall.sh --app /usr/bin/pake-deepseek

./macos/uninstall.sh
./macos/uninstall.sh --keep-runtime
./macos/uninstall.sh --app "/Applications/DeepSeek.app"
```

## Configuration

`config.json` in the runtime directory:

- Windows: `%LOCALAPPDATA%\RTL-Smart\config.json`
- Linux / macOS: `~/.local/share/rtl-smart/config.json` (or `$RTL_SMART_HOME/config.json`)

```json
{
  "enabled": true,
  "rtlThreshold": 0.3,
  "ltrThreshold": 0.15,
  "maxTextLength": 6000,
  "observeShadowRoots": true
}
```

| Key | Meaning |
|---|---|
| `enabled` | Turn the engine on/off (restart the app) |
| `rtlThreshold` | RTL letter share ≥ this value selects RTL (default 0.3) |
| `ltrThreshold` | RTL letter share ≤ this value selects LTR (default 0.15) |
| `maxTextLength` | Maximum text length analyzed per block |
| `observeShadowRoots` | Observe open and newly attached Shadow DOMs |

Restart the app after editing the file (the host and the Linux/macOS hooks read it on each launch).

## Direction algorithm

For each text block (direct text of an element plus inline children such as `span`, `a`, `strong`, ...):

1. Count RTL letters (Arabic, Persian, Hebrew and presentation forms) and non-RTL letters (`\p{L}`). Digits, punctuation, emoji and icon-font Private Use Area glyphs are ignored.
2. No strong letter → neutral, the element is left untouched.
3. Only RTL → `rtl`; only LTR → `ltr`.
4. Mixed:
   - RTL share ≥ 0.3 → `rtl`
   - RTL share ≤ 0.15 → `ltr`
   - in between → the **first strong character** decides.

Examples:

| Text | Result |
|---|---|
| `سلام دنیا` | RTL |
| `Hello world` | LTR |
| `ChatGPT چیست؟` | RTL (first strong letter is Persian) |
| `I traveled to تهران last year and it was great.` | LTR (low RTL share) |
| `تهران is nice` | RTL |
| `OpenAI GPT-4 توضیح بده` | RTL (RTL share ≥ 0.3) |
| `12345 !!!` | neutral (untouched) |

### Application and maintenance

- Only elements that **directly contain text** are marked; `html`/`body` and `flex`/`grid` layout containers are never re-directed.
- Subtrees such as `script`, `style`, `svg`, `canvas`, `video`, `iframe`, `code`, `pre`, `kbd`, `select` are ignored.
- When the computed direction differs from the current one, `dir="rtl|ltr"` and `data-rtl-smart="rtl|ltr"` are set and a global stylesheet guarantees `direction`.
- Physical alignment is fixed only when it contradicts the new direction (`left/end` → `right` for RTL, `right/end` → `left` for LTR); `center` and `justify` are untouched.
- Inline elements inside an RTL block (e.g. `<strong>ChatGPT</strong>`) receive their own direction.
- **Lists**: the `li` marker follows the direction of the `li` itself. For markup like `<li><p>متن فارسی</p></li>`, the `li` direction is computed from the whole item text (excluding nested lists). `ul`/`ol` direction is computed from their direct items, and in RTL the list indentation is mirrored (`padding-left` ↔ `padding-right`) so bullets sit inside the list box next to the right edge of the text. Flex/grid lists are never flipped.
- `input` (text/search), `textarea` and `contenteditable` roots follow their real value / text through `input`, `change` and `compositionend` events.
- A `MutationObserver` on `document` and Shadow DOMs (including Shadow Roots created later via `attachShadow`) processes dynamic content as it arrives.
- Debug API: `window.__RTL_SMART_ENGINE__` (`analyze`, `rescan`, `markedCount`, `version`).

## Testing

### Automated engine tests (43 checks)

`tests/test-page.html` contains 43 checks covering Persian/English/mixed text, center/forced-left/justify alignment, nested lists, `<li><p>...</p></li>` lists in Persian/English/mixed/nested forms, dynamic list text and item insertion, tables, inputs, textareas, contenteditable, an RTL container with an English paragraph, flex rows, `pre/code`, Shadow DOM, hidden elements, dynamic content, Persian↔English switching, typing in inputs and contenteditable switching.

```powershell
node tests/serve-tests.mjs 8765

node tests/cdp-run.mjs 9345 navigate "http://127.0.0.1:8765/test-page.html" --page "x.com"
node tests/cdp-run.mjs 9345 eval "window.runChecks().then(r => JSON.stringify({total:r.total, failed:r.failed, fails:Object.fromEntries(Object.entries(r.results).filter(([k,v])=>!v.pass))}))" --page "test-page"
```

Result on real Windows WebView2 (Twitter app, engine `1.1.0`): **43 / 43 passed**.

On Linux/macOS, open `http://127.0.0.1:8765/test-page.html` in the WebKit browser or a wrapped Pake app and run `window.runChecks()` from Web Inspector.

### Linux and macOS status

- The install/uninstall scripts pass `bash -n` syntax checks.
- The hooks are written against the real `wry` (Tauri 2) sources and WebKitGTK / WebKit APIs, but **have not yet been executed on a real Linux or macOS machine**. If you test them and hit an issue, please open an issue or PR.

## Limitations

- **Canvas apps (e.g. Excalidraw)**: text drawn inside `<canvas>` is not DOM, so the engine only handles the HTML UI around it.
- **Closed Shadow Roots created before engine boot** cannot be reached (open Shadow DOM and later-attached roots are covered).
- **Browser-internal pages** (`edge://`, `chrome://`, `devtools://`, `about:`) cannot be injected.
- **Windows debugging port**: the host opens a random `127.0.0.1` port only while the wrapped app runs. Some security software may flag `--remote-debugging-port`; uninstall if that is a problem.
- **Non-Pake apps**: only auto-detected Pake apps, or apps passed explicitly via `--app` / `-ExtraExe`.
- **App updates**: re-run the installer after updating or reinstalling an app.
- **Windows Node.js**: the wrapper needs `node.exe`; without it, it launches the original exe directly.
- **macOS hardening**: `macos/install.sh` re-signs the bundle ad-hoc. Sandboxed / App Store apps do not allow dylib injection.

## Troubleshooting

| What | Where |
|---|---|
| Host log (Windows) | `%LOCALAPPDATA%\RTL-Smart\logs\host.log` |
| Config | `%LOCALAPPDATA%\RTL-Smart\config.json` / `~/.local/share/rtl-smart/config.json` |
| Install state (Windows) | `%LOCALAPPDATA%\RTL-Smart\install-state.json` |
| Install state (Linux/macOS) | `~/.local/share/rtl-smart/install-state.tsv` |
| Hook log (Linux) | `RTL_SMART_DEBUG=1` → `~/.local/share/rtl-smart/logs/hook.log` |
| Engine status in an app | DevTools / Web Inspector: `window.__RTL_SMART_ENGINE__?.version`, `markedCount` |
| Running port (Windows) | `launch ... port=NNNN` line in `host.log`, then `http://127.0.0.1:NNNN/json/list` |
| Manual host run (Windows) | `node host\host.mjs --exe "C:\Program Files\Twitter\pake-twitter.rtl-orig.exe" --port 9345 --duration 120` |
| Linux hook check | `RTL_SMART_DEBUG=1` and inspect `logs/hook.log` |
| macOS hook check | `DYLD_PRINT_LIBRARIES=1 /Applications/DeepSeek.app/Contents/MacOS/pake-deepseek` and look for `librtl_smart_hook.dylib` |

## Security

- **Windows**: the debugging port listens on `127.0.0.1` only and only for the wrapped app's process tree; no global environment variable is set. The wrapper runs only the local `host.mjs` and the original exe in the same directory, and falls back to the original exe on failure.
- **Linux/macOS**: the hook is loaded only into the wrapped app's process, opens no network port and only reads the local `engine/rtl-engine.js` and `config.json`.
- The engine makes no network requests; it only reads/updates page DOM.

## License

[MIT](LICENSE)
