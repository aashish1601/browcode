/* 
  Pyodide Web Worker — runs Python in a background thread so the UI never freezes.
  Communicates with the main thread via postMessage.
  
  Message protocol:
    Main -> Worker:
      { type: "init", packages: string[] }           — load Pyodide + packages
      { type: "run", id: string, code: string }       — execute Python code
      { type: "loadFile", name: string, url: string }  — fetch a file into the virtual FS
      { type: "writeFile", name: string, content: string } — write text content to virtual FS
      { type: "interrupt" }                            — interrupt running code
      { type: "find-imports", id: string, code: string } — AST-scan code for top-level imports

    Worker -> Main:
      { type: "init-progress", message: string }
      { type: "init-done" }
      { type: "init-error", error: string }
      { type: "stdout", text: string }
      { type: "stderr", text: string }
      { type: "result", id: string, value: any }
      { type: "error", id: string, error: string, traceback: string }
      { type: "chart", id: string, imageData: string } — base64 PNG of matplotlib chart
      { type: "file-loaded", name: string }
      { type: "imports", id: string, imports: string[] } — list of top-level module names
*/

importScripts("https://cdn.jsdelivr.net/pyodide/v0.29.3/full/pyodide.js");

let pyodide = null;
let interruptBuffer = null;

async function initPyodide(packages = []) {
  try {
    self.postMessage({ type: "init-progress", message: "Loading Python runtime..." });

    pyodide = await loadPyodide({
      stdout: (text) => self.postMessage({ type: "stdout", text }),
      stderr: (text) => self.postMessage({ type: "stderr", text }),
    });

    if (typeof SharedArrayBuffer !== "undefined") {
      interruptBuffer = new Int32Array(new SharedArrayBuffer(4));
      pyodide.setInterruptBuffer(interruptBuffer);
    } else {
      // SAB is gated behind cross-origin isolation (COOP/COEP). When this
      // path runs in production, KeyboardInterrupt won't work and the
      // student is at the mercy of the main-thread watchdog. Surface a
      // single warning so the operator notices the misconfiguration.
      self.postMessage({
        type: "stderr",
        text:
          "[stk.io] SharedArrayBuffer is unavailable — Stop button " +
          "will use the timeout fallback. Ensure your server sends " +
          "Cross-Origin-Opener-Policy: same-origin and " +
          "Cross-Origin-Embedder-Policy: credentialless.",
      });
    }

    if (packages.length > 0) {
      self.postMessage({ type: "init-progress", message: `Loading ${packages.join(", ")}...` });

      // First, try loading all packages via loadPackage (handles built-in Pyodide packages).
      // This works for numpy, pandas, matplotlib, scipy, etc.
      try {
        await pyodide.loadPackage(packages);
      } catch (e) {
        // Some packages aren't built-in — fall back to micropip for those
        self.postMessage({ type: "init-progress", message: "Installing additional packages..." });
        await pyodide.loadPackage("micropip");
        const micropip = pyodide.pyimport("micropip");

        for (const pkg of packages) {
          try {
            // Check if already loaded
            pyodide.pyimport(pkg.split("==")[0].split(">=")[0].replace(/-/g, "_"));
          } catch {
            // Not loaded — install via micropip
            self.postMessage({ type: "init-progress", message: `Installing ${pkg}...` });
            try {
              await micropip.install(pkg);
            } catch (installErr) {
              self.postMessage({ type: "stderr", text: `Warning: Could not install ${pkg}: ${installErr.message}` });
            }
          }
        }
      }

      self.postMessage({ type: "init-progress", message: "Packages loaded." });
    }

    // Set up matplotlib for browser rendering
    await pyodide.runPythonAsync(`
import sys, io, base64

def _stk_setup_matplotlib():
    try:
        import matplotlib
        matplotlib.use('AGG')
        import matplotlib.pyplot as plt
        return True
    except ImportError:
        return False

_stk_has_matplotlib = _stk_setup_matplotlib()

def _stk_capture_plots():
    """Capture all open matplotlib figures as base64 PNGs."""
    if not _stk_has_matplotlib:
        return []
    import matplotlib.pyplot as plt
    figs = [plt.figure(n) for n in plt.get_fignums()]
    images = []
    for fig in figs:
        buf = io.BytesIO()
        fig.savefig(buf, format='png', bbox_inches='tight', dpi=120, facecolor='#1e1e2e')
        buf.seek(0)
        images.append(base64.b64encode(buf.read()).decode('utf-8'))
        buf.close()
    plt.close('all')
    return images
`);

    self.postMessage({ type: "init-done" });
  } catch (err) {
    self.postMessage({ type: "init-error", error: err.message || String(err) });
  }
}

async function runCode(id, code) {
  if (!pyodide) {
    self.postMessage({ type: "error", id, error: "Python is not loaded yet", traceback: "" });
    return;
  }

  if (interruptBuffer) {
    Atomics.store(interruptBuffer, 0, 0);
  }

  try {
    const result = await pyodide.runPythonAsync(code);

    // Capture any matplotlib plots
    const charts = pyodide.runPython("_stk_capture_plots()");
    const chartList = charts ? charts.toJs() : [];

    if (chartList.length > 0) {
      for (const img of chartList) {
        self.postMessage({ type: "chart", id, imageData: img });
      }
    }

    const value = result !== undefined && result !== null
      ? (typeof result.toJs === "function" ? String(result) : String(result))
      : null;

    self.postMessage({ type: "result", id, value });
  } catch (err) {
    let traceback = "";
    try {
      traceback = pyodide.runPython(`
import sys, traceback as tb
if sys.last_traceback:
    "".join(tb.format_exception(sys.last_type, sys.last_value, sys.last_traceback))
else:
    ""
`);
    } catch { /* ignore */ }

    self.postMessage({
      type: "error",
      id,
      error: err.message || String(err),
      traceback: traceback || "",
    });
  }
}

function findImports(id, code) {
  if (!pyodide) {
    // Pyodide not ready yet — fall back to a simple regex scan so detection
    // still works during initial load.
    const regex = /^\s*(?:from\s+([\w.]+)|import\s+([\w.]+(?:\s*,\s*[\w.]+)*))/gm;
    const mods = new Set();
    let m;
    while ((m = regex.exec(code)) !== null) {
      const raw = m[1] || m[2] || "";
      raw.split(",").forEach((part) => {
        const top = part.trim().split(".")[0];
        if (top) mods.add(top);
      });
    }
    self.postMessage({ type: "imports", id, imports: Array.from(mods) });
    return;
  }

  try {
    // Pass the source via globals to avoid any string-escaping issues
    pyodide.globals.set("_stk_src", code);
    const imports = pyodide.runPython(`
import ast
_stk_mods = set()
try:
    _stk_tree = ast.parse(_stk_src)
    for _stk_node in ast.walk(_stk_tree):
        if isinstance(_stk_node, ast.Import):
            for _stk_alias in _stk_node.names:
                _stk_mods.add(_stk_alias.name.split('.')[0])
        elif isinstance(_stk_node, ast.ImportFrom):
            if _stk_node.module:
                _stk_mods.add(_stk_node.module.split('.')[0])
except SyntaxError:
    pass
list(_stk_mods)
`);
    const list = imports && typeof imports.toJs === "function" ? imports.toJs() : [];
    self.postMessage({ type: "imports", id, imports: Array.from(list) });
  } catch (err) {
    self.postMessage({ type: "imports", id, imports: [] });
  }
}

async function loadFileFromURL(name, url) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    const buffer = await response.arrayBuffer();
    pyodide.FS.writeFile(`/home/pyodide/${name}`, new Uint8Array(buffer));
    self.postMessage({ type: "file-loaded", name });
  } catch (err) {
    self.postMessage({ type: "stderr", text: `Failed to load ${name}: ${err.message}` });
  }
}

function writeFile(name, content) {
  if (!pyodide) return;
  const encoder = new TextEncoder();
  pyodide.FS.writeFile(`/home/pyodide/${name}`, encoder.encode(content));
  self.postMessage({ type: "file-loaded", name });
}

self.onmessage = async (event) => {
  const { type, ...data } = event.data;

  switch (type) {
    case "init":
      await initPyodide(data.packages || []);
      break;
    case "run":
      await runCode(data.id, data.code);
      break;
    case "loadFile":
      await loadFileFromURL(data.name, data.url);
      break;
    case "writeFile":
      writeFile(data.name, data.content);
      break;
    case "find-imports":
      findImports(data.id, data.code);
      break;
    case "interrupt":
      if (interruptBuffer) {
        Atomics.store(interruptBuffer, 0, 2);
      }
      break;
  }
};
