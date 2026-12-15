const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  clipboard,
  ClipboardItem,
  ipcMain,
  nativeImage,
  nativeTheme,
  screen,
  shell,
  systemPreferences,
  session,
} = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { execFile, execFileSync, spawn } = require("child_process");
const { promisify } = require("util");
const Store = require("electron-store");
const whisper = require("./whisper.cjs");
const { formatDictation } = require("./format.cjs");
const { applyLexicon } = require("./lexicon.cjs");
const { createPersonalisation } = require("./personalisation.cjs");
const { createUpdater, UPDATED_FLAG } = require("./updater.cjs");

const execFileAsync = promisify(execFile);
const ROOT = path.join(__dirname, "..");

const STYLE_BY_APP = {
  mail: "email",
  spark: "email",
  outlook: "email",
  superhuman: "email",
  airmail: "email",
  slack: "work",
  "microsoft teams": "work",
  teams: "work",
  discord: "work",
  linear: "work",
  notion: "notes",
  obsidian: "notes",
  notes: "notes",
  bear: "notes",
  craft: "notes",
  "google chrome": "notes",
  safari: "notes",
  arc: "notes",
  firefox: "notes",
  cursor: "notes",
  glean: "work",
  code: "notes",
  "visual studio code": "notes",
  messages: "personal",
  whatsapp: "personal",
  telegram: "personal",
  signal: "personal",
  imessage: "personal",
};

// Hands-free by default is a double tap of the push-to-talk keys rather than a key combo.
const DOUBLE_TAP = "double-tap";
const DEFAULT_SHORTCUTS = {
  ptt: "alt",
  handsfree: DOUBLE_TAP,
  cancel: "escape",
};

const store = new Store({
  name: "voxa-settings",
  cwd: path.join(os.homedir(), "Library", "Application Support", "Voxa"),
  defaults: {
    provider: "local",
    hotkey: "Control+Alt",
    language: "en",
    writingStyle: "casual",
    cleanup: "medium",
    theme: "system",
    autoPaste: true,
    showBubble: true,
    insertedDismissMs: 1200,
    serviceEnabled: true,
    launchAtLogin: false,
    microphoneId: "",
    onboarded: true,
    dictionary: [],
    snippets: [],
    history: [],
    widgetBounds: null,
    shortcuts: { ...DEFAULT_SHORTCUTS },
  },
});

let tray = null;
let overlay = null;
let hub = null;
const updater = createUpdater({
  app,
  store,
  isBusy: () => recording || transcribing,
  onStatus: (state) => {
    if (hub && !hub.isDestroyed()) hub.webContents.send("voxa:updates", state);
  },
});
const personal = createPersonalisation({
  store,
  readHistory: () => readHistory(),
  onError: (error) => trace("personalisation-error", { error: String(error && error.message ? error.message : error).slice(0, 160) }),
});
let recording = false;
let transcribing = false;
let lastFrontApp = "";
let dictationTarget = "";
let cancelledTurns = new Set();
const handledTurns = new Set();
let hideTimer = null;
let lastPreview = "";
let overlayHover = false;
let keyProc = null;
let userName = "";
let pttArmed = false;
let pttHeld = false;
let pttTimer = null;
let releaseTimer = null;
let handsfreeLock = false;
let pttDownAt = 0;
let lastTapAt = 0;
let pttTapSpoiled = false;
// A tap is a press and release of the push-to-talk keys shorter than TAP_MAX_MS; two taps
// within DOUBLE_TAP_MS start or stop hands-free.
const TAP_MAX_MS = 300;
const DOUBLE_TAP_MS = 400;
// How long the push-to-talk keys must be held before recording starts. Tune here, or
// set "pttHoldMs" in voxa-settings.json (clamped to 300–3000).
const DEFAULT_PTT_HOLD_MS = 500;
const PTT_RELEASE_MS = 40;
// A take is stopped and transcribed automatically at this length (~40 spoken sentences).
const MAX_RECORDING_MS = 5 * 60 * 1000;
let pendingTarget = null;
const MIN_LISTEN_MS = 200;
let recordWatchdog = null;
// Seeded from the clock so turn ids never collide with ids saved by an earlier launch.
let turnSeq = Date.now();
let activeTurn = 0;
let lastDurationMs = 0;
let listenStartedAt = 0;
let captureKind = null;
let captureHold = "";
let captureTimer = null;
let currentHold = "";
let lastOverlayDisplayId = null;
let followTimer = null;

const TRACE_FILE = path.join(os.homedir(), "Library", "Application Support", "Voxa", "voxa-trace.log");
// Installed builds only write the step-by-step log when started with VOXA_TRACE=1.
const TRACE_ENABLED = !app.isPackaged || process.env.VOXA_TRACE === "1";
// Helpers live in the repo while developing and in Contents/Resources once packaged.
const NATIVE_DIR = app.isPackaged ? path.join(process.resourcesPath, "native") : path.join(ROOT, "native");
const HUB_TARGET = "Voxa";
const SETUP_VERSION = 1;
let keyTap = null;
let automationStatus = "unknown";

function trace(...parts) {
  if (!TRACE_ENABLED) return;
  const line = `${new Date().toISOString()} ${parts
    .map((part) => (typeof part === "string" ? part : JSON.stringify(part)))
    .join(" ")}\n`;
  try {
    fs.appendFileSync(TRACE_FILE, line);
  } catch {
    /* tracing is best effort */
  }
}

// One JSON line per dictation with timings, audio levels and engine details. It never holds
// transcript text or audio, so it is always on; the file is capped at ~1 MB.
const DIAG_FILE = path.join(os.homedir(), "Library", "Application Support", "Voxa", "voxa-diagnostics.log");
const DIAG_MAX_BYTES = 1024 * 1024;

function logDictation(entry) {
  try {
    if (fs.existsSync(DIAG_FILE) && fs.statSync(DIAG_FILE).size > DIAG_MAX_BYTES) {
      fs.renameSync(DIAG_FILE, `${DIAG_FILE}.1`);
    }
    fs.appendFileSync(DIAG_FILE, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
  } catch {
    /* diagnostics are best effort */
  }
}

// Recordings are never written to disk unless a developer starts Voxa with
// VOXA_KEEP_AUDIO=1; then the last 20 takes are kept in debug-audio/ for inspection.
const KEEP_AUDIO = process.env.VOXA_KEEP_AUDIO === "1";
const DEBUG_AUDIO_DIR = path.join(os.homedir(), "Library", "Application Support", "Voxa", "debug-audio");
const DEBUG_AUDIO_KEEP = 20;

function keepDebugAudio(buffer, turnId) {
  if (!KEEP_AUDIO) return;
  try {
    fs.mkdirSync(DEBUG_AUDIO_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(DEBUG_AUDIO_DIR, `take-${turnId}.wav`), buffer, { mode: 0o600 });
    const takes = fs.readdirSync(DEBUG_AUDIO_DIR).filter((f) => f.endsWith(".wav")).sort();
    for (const old of takes.slice(0, Math.max(0, takes.length - DEBUG_AUDIO_KEEP))) {
      fs.unlinkSync(path.join(DEBUG_AUDIO_DIR, old));
    }
  } catch {
    /* debug capture is best effort */
  }
}

function applyTheme() {
  const theme = store.get("theme") || "system";
  nativeTheme.themeSource = theme === "dark" || theme === "light" ? theme : "system";
}

function resolvedTheme() {
  const theme = store.get("theme") || "system";
  if (theme === "dark" || theme === "light") return theme;
  return nativeTheme.shouldUseDarkColors ? "dark" : "light";
}

function normalizeCombo(value) {
  const raw = String(value || "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/option/g, "alt")
    .replace(/control/g, "ctrl")
    .replace(/command|meta/g, "cmd")
    .replace(/return/g, "enter")
    .replace(/esc$/, "escape");
  const parts = raw.split("+").filter(Boolean);
  const order = ["cmd", "ctrl", "alt", "shift", "fn"];
  const mods = order.filter((mod) => parts.includes(mod));
  const key = parts.find((part) => !order.includes(part)) || "";
  return [...mods, key].filter(Boolean).join("+");
}

function shortcutGlyph(combo) {
  if (combo === DOUBLE_TAP) return `${shortcutGlyph(getShortcuts().ptt)} ${shortcutGlyph(getShortcuts().ptt)}`;
  const map = {
    cmd: "⌘",
    ctrl: "⌃",
    alt: "⌥",
    shift: "⇧",
    fn: "fn",
    space: "space",
    escape: "esc",
    enter: "return",
    tab: "tab",
  };
  const parts = normalizeCombo(combo).split("+").filter(Boolean);
  if (!parts.length) return "⌥";
  return parts.map((part) => map[part] || part.toUpperCase()).join(" ");
}

function getShortcuts() {
  const stored = store.get("shortcuts") || {};
  return {
    ptt: normalizeCombo(stored.ptt || DEFAULT_SHORTCUTS.ptt) || DEFAULT_SHORTCUTS.ptt,
    handsfree:
      stored.handsfree === DOUBLE_TAP || !stored.handsfree
        ? DOUBLE_TAP
        : normalizeCombo(stored.handsfree) || DEFAULT_SHORTCUTS.handsfree,
    cancel: normalizeCombo(stored.cancel || DEFAULT_SHORTCUTS.cancel) || DEFAULT_SHORTCUTS.cancel,
  };
}

function migrateShortcuts() {
  const stored = store.get("shortcuts") || {};
  const next = {
    ptt: stored.ptt === "fn" || stored.ptt === "cmd" || !stored.ptt ? DEFAULT_SHORTCUTS.ptt : stored.ptt,
    handsfree: stored.handsfree === "fn+space" || !stored.handsfree ? DEFAULT_SHORTCUTS.handsfree : stored.handsfree,
    cancel: stored.cancel || DEFAULT_SHORTCUTS.cancel,
  };
  // The old default combo moves to double tap once; a combo picked later is kept.
  if (!store.get("doubleTapMigrated")) {
    if (next.handsfree === "ctrl+alt+space") next.handsfree = DOUBLE_TAP;
    store.set("doubleTapMigrated", true);
  }
  store.set("shortcuts", next);
}

function migrateWidgetPosition() {
  if (store.get("widgetLayout") === "bar-v5") return;
  store.set("widgetBounds", null);
  // Idle is now a slim text-free bar, so it is shown by default again.
  store.set("showBubble", true);
  store.set("widgetLayout", "bar-v5");
}

function holdOf(combo) {
  return normalizeCombo(combo)
    .split("+")
    .filter((part) => ["cmd", "ctrl", "alt", "shift", "fn"].includes(part))
    .join("+");
}

function keyOf(combo) {
  return (
    normalizeCombo(combo)
      .split("+")
      .find((part) => !["cmd", "ctrl", "alt", "shift", "fn"].includes(part)) || ""
  );
}

function toAccelerator(combo) {
  const parts = normalizeCombo(combo).split("+").filter(Boolean);
  if (parts.includes("fn") || parts.includes("escape")) return "";
  const map = { cmd: "Command", ctrl: "Control", alt: "Alt", shift: "Shift", space: "Space", enter: "Return" };
  const mapped = parts.map((part) => map[part] || part.toUpperCase());
  if (mapped.length < 2) return "";
  return mapped.join("+");
}

function shortcutConflict(next, kind) {
  const current = { ...getShortcuts(), [kind]: next };
  if (current.ptt && current.handsfree && current.ptt === current.handsfree) {
    return "Push to Talk and Hands-free cannot use the same shortcut.";
  }
  if (current.cancel && (current.cancel === current.ptt || current.cancel === current.handsfree)) {
    return "That shortcut is already used to cancel recording.";
  }
  return "";
}

const SYSTEM_SHORTCUTS = new Set([
  "cmd+space",
  "cmd+alt+space",
  "ctrl+space",
  "cmd+tab",
  "cmd+q",
  "cmd+w",
  "cmd+h",
  "cmd+m",
  "cmd+a",
  "cmd+c",
  "cmd+v",
  "cmd+x",
  "cmd+z",
  "cmd+s",
  "cmd+f",
  "cmd+n",
  "cmd+t",
  "cmd+p",
  "cmd+o",
  "cmd+shift+3",
  "cmd+shift+4",
  "cmd+shift+5",
  "cmd+ctrl+q",
  "cmd+ctrl+space",
  "cmd+ctrl+f",
]);

function validatePtt(combo) {
  const normalized = normalizeCombo(combo);
  if (!normalized) return "Hold one or more modifier keys, such as Option.";
  if (keyOf(normalized)) {
    return "Push to talk must be modifier keys only (⌥, ⌃, ⌘ or ⇧), so it can be held.";
  }
  if (normalized === "shift") return "Shift alone triggers while typing capitals. Combine it with another modifier.";
  return "";
}

function validateHandsfree(combo) {
  const normalized = normalizeCombo(combo);
  if (!normalized || !keyOf(normalized)) {
    return "Hands-free needs modifiers plus a key, such as ⌃ ⌥ Space.";
  }
  if (!holdOf(normalized)) return "Add at least one modifier (⌃, ⌥, ⌘ or ⇧).";
  if (holdOf(normalized) === "shift") return "Shift plus a key types a character. Add ⌃, ⌥ or ⌘.";
  return "";
}

function detectFirstName() {
  let full = "";
  try {
    full = execFileSync("/usr/bin/id", ["-F"], { encoding: "utf8", timeout: 2000 }).trim();
  } catch {}
  if (!full) {
    try {
      full = os.userInfo().username.split(/[._-]/)[0];
    } catch {}
  }
  const first = (full.split(/\s+/)[0] || "").slice(0, 40);
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : "";
}

function displayName() {
  return String(store.get("userName") || "").trim() || userName;
}

function publicSettings() {
  const shortcuts = getShortcuts();
  return {
    language: "en",
    writingStyle: store.get("writingStyle") || "casual",
    cleanup: store.get("cleanup") || "medium",
    theme: store.get("theme") || "system",
    resolvedTheme: resolvedTheme(),
    systemDark: nativeTheme.shouldUseDarkColors,
    autoPaste: store.get("autoPaste") !== false,
    showBubble: store.get("showBubble") === true,
    insertedDismissMs: insertedDismissMs(),
    serviceEnabled: store.get("serviceEnabled") !== false,
    launchAtLogin: store.get("launchAtLogin"),
    microphoneId: store.get("microphoneId") || "",
    dictionary: store.get("dictionary") || [],
    corrections: personal.corrections(),
    snippets: store.get("snippets") || [],
    shortcuts,
    shortcutLabels: {
      ptt: shortcutGlyph(shortcuts.ptt),
      handsfree: shortcutGlyph(shortcuts.handsfree),
      cancel: shortcutGlyph(shortcuts.cancel),
      handsfreeHow:
        shortcuts.handsfree === DOUBLE_TAP
          ? `Double-tap ${shortcutGlyph(shortcuts.ptt)} to start recording, double-tap again to stop.`
          : "Press once to start recording, press again to stop.",
    },
    userName: displayName(),
    detectedName: userName,
  };
}

function overlayConfig(extra = {}) {
  if (extra.preview) lastPreview = extra.preview;
  const shortcuts = getShortcuts();
  return {
    state: extra.state || (recording ? "listening" : transcribing ? "transcribing" : "idle"),
    turnId: extra.turnId != null ? extra.turnId : activeTurn,
    shortcutLabel: extra.shortcutLabel || shortcutGlyph(shortcuts.ptt),
    label: extra.label || "",
    holdMs: extra.holdMs || 0,
    preview: extra.preview || lastPreview,
    error: extra.error || "",
    theme: store.get("theme") || "system",
    resolvedTheme: resolvedTheme(),
    systemDark: nativeTheme.shouldUseDarkColors,
    microphoneId: store.get("microphoneId") || "",
    durationMs: extra.durationMs || lastDurationMs,
  };
}

function sendState(extra = {}) {
  const payload = overlayConfig(extra);
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send("voxa:state", payload);
  if (hub && !hub.isDestroyed()) hub.webContents.send("voxa:state", payload);
}

function sendHistory(history = readHistory(), extra = {}) {
  const payload = {
    history,
    text: extra.text || history[0]?.text || "",
    hubFocused: Boolean(hub && !hub.isDestroyed() && hub.isFocused()),
    ...extra,
  };
  if (hub && !hub.isDestroyed()) {
    try {
      hub.webContents.send("voxa:history", payload);
      hub.webContents.send("voxa:result", payload);
    } catch (error) {
      console.warn("[voxa] could not push history to Home:", error.message);
    }
  }
}

// Window is slightly larger than the pill so its soft shadow is not clipped.
const OVERLAY_WIDTH = 232;
const OVERLAY_HEIGHT = 60;

function displayForCursor() {
  const point = screen.getCursorScreenPoint();
  return screen.getDisplayNearestPoint(point);
}

function bottomCenterOnDisplay(display) {
  const area = display.workArea;
  return {
    id: display.id,
    x: Math.round(area.x + (area.width - OVERLAY_WIDTH) / 2),
    y: Math.round(area.y + area.height - OVERLAY_HEIGHT - 8),
  };
}

function followCursorDisplay(force = false) {
  if (!overlay || overlay.isDestroyed()) return;
  if (overlayHover && !force) return;
  const next = bottomCenterOnDisplay(displayForCursor());
  if (!force && next.id === lastOverlayDisplayId) return;
  lastOverlayDisplayId = next.id;
  overlay.setSize(OVERLAY_WIDTH, OVERLAY_HEIGHT);
  const current = overlay.getBounds();
  if (current.x === next.x && current.y === next.y) return;
  overlay.setPosition(next.x, next.y);
}

function startFollowCursor() {
  if (followTimer) return;
  followCursorDisplay(true);
  followTimer = setInterval(() => followCursorDisplay(false), 250);
}

function stopFollowCursor() {
  clearInterval(followTimer);
  followTimer = null;
}

function positionOverlay() {
  followCursorDisplay(true);
}

function createOverlay() {
  if (overlay && !overlay.isDestroyed()) return overlay;
  overlay = new BrowserWindow({
    width: OVERLAY_WIDTH,
    height: OVERLAY_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    hasShadow: false,
    focusable: false,
    hiddenInMissionControl: true,
    type: "panel",
    acceptFirstMouse: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlay.setAlwaysOnTop(true, "screen-saver");
  overlay.loadFile(path.join(ROOT, "renderer", "overlay.html"));
  overlay.webContents.on("did-finish-load", () => {
    overlay.setIgnoreMouseEvents(true);
    overlay.webContents.send("voxa:state", overlayConfig({ state: recording ? "listening" : transcribing ? "transcribing" : "idle" }));
  });
  overlay.on("moved", () => {
    if (!overlay || overlay.isDestroyed()) return;
    const bounds = overlay.getBounds();
    const display = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y });
    lastOverlayDisplayId = display.id;
  });
  overlay.on("closed", () => {
    stopFollowCursor();
    overlay = null;
  });
  return overlay;
}

function createHub() {
  if (hub && !hub.isDestroyed()) return hub;
  hub = new BrowserWindow({
    width: 980,
    height: 680,
    minWidth: 820,
    minHeight: 560,
    show: false,
    title: "Voxa",
    backgroundColor: resolvedTheme() === "dark" ? "#1c1c1e" : "#ffffff",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  hub.loadFile(path.join(ROOT, "renderer", "hub.html"));
  hub.webContents.on("did-finish-load", () => {
    sendHistory(readHistory());
    sendState();
  });
  hub.on("show", () => sendHistory(readHistory()));
  hub.on("close", (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      hub.hide();
    }
  });
  hub.on("closed", () => {
    hub = null;
  });
  return hub;
}

function showHub() {
  if (!hub || hub.isDestroyed()) createHub();
  hub.show();
  hub.focus();
  sendHistory(readHistory());
}

function showOverlay() {
  clearTimeout(hideTimer);
  if (!overlay || overlay.isDestroyed()) createOverlay();
  followCursorDisplay(true);
  overlay.showInactive();
  startFollowCursor();
}

// The pill fades out in CSS first, then the window is hidden, so nothing pops.
const OVERLAY_FADE_MS = 160;

function hideOverlaySoon(ms = 1100) {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (recording || transcribing) return;
    if (store.get("showBubble")) {
      sendState({ state: "idle", preview: lastPreview });
      showOverlay();
      return;
    }
    if (!overlay || overlay.isDestroyed() || !overlay.isVisible()) return;
    sendState({ state: "hidden" });
    hideTimer = setTimeout(() => {
      if (recording || transcribing || !overlay || overlay.isDestroyed()) return;
      stopFollowCursor();
      overlay.hide();
    }, OVERLAY_FADE_MS);
  }, ms);
}

function trayImage() {
  const image = nativeImage.createFromPath(path.join(ROOT, "renderer", "iconTemplate.png"));
  image.setTemplateImage(true);
  return image.resize({ width: 18, height: 18 });
}

function updateTray() {
  if (!tray) return;
  const label = recording ? "● Voxa" : transcribing ? "… Voxa" : "Voxa";
  tray.setTitle(label);
  const last = readHistory()[0];
  const widgetOn = store.get("showBubble") === true;
  const shortcuts = getShortcuts();
  const template = [
    { label: "Open Voxa", click: () => showHub() },
    {
      label: widgetOn ? "Hide widget when idle" : "Show widget when idle",
      click: () => {
        store.set("showBubble", !widgetOn);
        if (!widgetOn) {
          sendState({ state: recording ? "listening" : "idle" });
          showOverlay();
        } else if (!recording && !transcribing && overlay) {
          stopFollowCursor();
          overlay.hide();
        }
        updateTray();
      },
    },
    { type: "separator" },
    {
      label: recording ? "Stop dictation" : "Start dictation",
      click: () => toggleDictation(),
    },
    { label: "Cancel", enabled: recording || transcribing, click: () => cancelDictation() },
    {
      label: last ? `Copy last: ${last.text.slice(0, 42)}${last.text.length > 42 ? "…" : ""}` : "No dictations yet",
      enabled: Boolean(last),
      click: () => last && clipboard.writeText(last.text),
    },
    { type: "separator" },
    { label: `Hold ${shortcutGlyph(shortcuts.ptt)} to dictate`, enabled: false },
    { label: "Quit Voxa", click: () => app.quit() },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
  tray.setToolTip(`Voxa — hold ${shortcutGlyph(shortcuts.ptt)} and speak`);
}

function registerHotkey() {
  globalShortcut.unregisterAll();
  if (!serviceOn() || captureKind) return false;
  const shortcuts = getShortcuts();
  const accel = toAccelerator(shortcuts.handsfree);
  if (accel) {
    try {
      globalShortcut.register(accel, () => toggleDictation());
    } catch (error) {
      console.warn("[voxa] could not register", accel, error.message);
    }
  }
  if (recording || transcribing) {
    globalShortcut.register("Escape", () => cancelDictation());
  }
  return true;
}

function styleForApp(appName) {
  const chosen = store.get("style") || "auto";
  if (chosen !== "auto") return chosen;
  const key = String(appName || "").toLowerCase();
  for (const [needle, style] of Object.entries(STYLE_BY_APP)) {
    if (key.includes(needle)) return style;
  }
  return "notes";
}

async function frontmostApp() {
  if (process.platform !== "darwin") return "";
  try {
    const { stdout } = await execFileAsync("osascript", [
      "-e",
      'tell application "System Events" to get name of first application process whose frontmost is true',
    ]);
    automationStatus = "granted";
    return stdout.trim();
  } catch (error) {
    if (/-1743|not allowed|not authori[sz]ed/i.test(String(error.stderr || error.message))) automationStatus = "denied";
    return "";
  }
}

function isVoxaApp(name) {
  return /^(electron|voxa|voxa keys|voxakeys)$/i.test(String(name || "").trim());
}

function quoteAS(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

async function snapshotTargetApp() {
  const name = await frontmostApp();
  if (name && !isVoxaApp(name)) lastFrontApp = name;
  return lastFrontApp;
}

// Voxa pastes through the clipboard, so it saves what the user had copied and puts it
// back right after the paste. The transcript is marked transient so clipboard managers
// (Clipy, Maccy, Paste…) don't record it.
const CLIPBOARD_RESTORE_MS = 800;
const TRANSIENT_TYPE = 'electron application/osclipboard;format="org.nspasteboard.TransientType"';
const RAW_CLIPBOARD_TYPE = /^electron application\/osclipboard;format="(.*)"$/;
// Pasteboard types Electron already exposes as text/plain, text/html, text/rtf or image/png.
// Writing an alias next to its standard type can stall the write, so only modern UTIs
// that aren't covered are kept.
const COVERED_UTIS = new Set([
  "public.utf8-plain-text",
  "public.utf16-external-plain-text",
  "public.utf16-plain-text",
  "public.rtf",
  "public.html",
  "public.png",
  "public.tiff",
]);
let pendingClipboardRestore = null;

function withTimeout(promise, ms, fallback) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(fallback), ms))]);
}

function keepClipboardType(type) {
  const raw = RAW_CLIPBOARD_TYPE.exec(type);
  if (!raw) return true;
  return /^[a-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(raw[1]) && !COVERED_UTIS.has(raw[1]);
}

async function snapshotClipboard() {
  if (pendingClipboardRestore) {
    clearTimeout(pendingClipboardRestore.timer);
    const { saved } = pendingClipboardRestore;
    pendingClipboardRestore = null;
    return saved;
  }
  const saved = [];
  try {
    const items = await withTimeout(clipboard.read(), 1000, []);
    for (const item of items) {
      const record = {};
      for (const type of item.types.filter(keepClipboardType)) {
        const value = await withTimeout(item.getType(type).catch(() => null), 500, null);
        if (!value) continue;
        if (typeof value.arrayBuffer === "function") {
          // Blobs from clipboard.read() are backed by the live pasteboard; copy the bytes now.
          if (value.size) record[type] = new Blob([await value.arrayBuffer()], { type: value.type });
        } else {
          record[type] = value;
        }
      }
      if (Object.keys(record).length) saved.push(new ClipboardItem(record));
    }
  } catch (error) {
    trace("clipboard-snapshot-failed", { error: error.message });
  }
  return saved;
}

async function restoreClipboard(saved) {
  try {
    if (saved.length) await withTimeout(clipboard.write(saved), 2000);
    else clipboard.clear();
  } catch (error) {
    trace("clipboard-restore-failed", { error: error.message });
  }
}

function scheduleClipboardRestore(saved, text) {
  const entry = { saved, text };
  entry.timer = setTimeout(async () => {
    if (pendingClipboardRestore !== entry) return;
    pendingClipboardRestore = null;
    // Leave it alone if something new was copied since the paste.
    if ((await clipboard.readText().catch(() => "")) !== text) return;
    await restoreClipboard(saved);
  }, CLIPBOARD_RESTORE_MS);
  pendingClipboardRestore = entry;
}

async function writeTransientText(text) {
  try {
    await clipboard.write([new ClipboardItem({ "text/plain": text, [TRANSIENT_TYPE]: "" })]);
  } catch {
    await clipboard.writeText(text);
  }
}

async function pasteText(text, targetApp) {
  if (!text) return { ok: false, reason: "empty" };
  if (targetApp === HUB_TARGET && hub && !hub.isDestroyed() && store.get("autoPaste") !== false) {
    sendHistory(readHistory(), { text });
    hub.webContents.insertText(text);
    return { ok: true };
  }
  sendHistory(readHistory(), { text });
  if (!store.get("autoPaste") || process.platform !== "darwin") {
    await clipboard.writeText(text);
    return { ok: true, usedClipboard: true };
  }
  if (!getAccessibilityStatus()) {
    return { ok: false, reason: "accessibility" };
  }
  const target = targetApp || dictationTarget || lastFrontApp;
  if (!target || isVoxaApp(target)) {
    return { ok: false, reason: "no-target" };
  }
  const current = await frontmostApp();
  const needsActivate = !current || isVoxaApp(current) || current !== target;
  const saved = await snapshotClipboard();
  await writeTransientText(text);
  try {
    const script = needsActivate
      ? `tell application "System Events"
  set targetName to ${quoteAS(target)}
  if exists (first application process whose name is targetName) then
    set frontmost of first application process whose name is targetName to true
  end if
end tell
delay 0.12
tell application "System Events" to keystroke "v" using command down`
      : `tell application "System Events" to keystroke "v" using command down`;
    await execFileAsync("osascript", ["-e", script], { timeout: 4000 });
    scheduleClipboardRestore(saved, text);
    return { ok: true };
  } catch (error) {
    await restoreClipboard(saved);
    return { ok: false, reason: error.message || "insert-failed" };
  }
}

function historyFile() {
  return path.join(os.homedir(), "Library", "Application Support", "Voxa", "voxa-history.json");
}

function readHistory() {
  let fromStore = [];
  try {
    fromStore = store.get("history") || [];
  } catch {
    fromStore = [];
  }
  let fromFile = [];
  try {
    fromFile = JSON.parse(fs.readFileSync(historyFile(), "utf8"));
    if (!Array.isArray(fromFile)) fromFile = [];
  } catch {
    fromFile = [];
  }
  const byId = new Map();
  for (const item of [...fromFile, ...fromStore]) {
    if (item && item.id && String(item.text || "").trim()) byId.set(String(item.id), item);
  }
  return [...byId.values()].sort((a, b) => Number(b.at || 0) - Number(a.at || 0)).slice(0, 150);
}

function writeHistory(next) {
  store.set("history", next);
  try {
    fs.mkdirSync(path.dirname(historyFile()), { recursive: true });
    fs.writeFileSync(historyFile(), JSON.stringify(next, null, 2));
  } catch (error) {
    console.error("[voxa] could not write history file:", error.message);
  }
}

function remember(entry) {
  const text = String(entry.text || "").trim();
  if (!text) return readHistory();
  const history = readHistory();
  if (
    entry.turnId &&
    history.some((item) => Number(item.turnId) === Number(entry.turnId) && item.text === text)
  ) {
    trace("skip-duplicate-turn", { turnId: entry.turnId, text });
    sendHistory(history, { text });
    return history;
  }
  const record = {
    id: entry.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    text,
    raw: entry.raw || text,
    ...(entry.uncorrected ? { uncorrected: entry.uncorrected, corrections: entry.corrections || [] } : {}),
    app: entry.app || lastFrontApp,
    style: entry.style || styleForApp(lastFrontApp),
    at: entry.at || Date.now(),
    durationMs: entry.durationMs || lastDurationMs || 0,
    turnId: entry.turnId || activeTurn || undefined,
  };
  history.unshift(record);
  const next = history.slice(0, 150);
  writeHistory(next);
  trace("saved", { turnId: record.turnId, text: record.text, hub: Boolean(hub && !hub.isDestroyed()) });
  sendHistory(next, { text: record.text });
  updateTray();
  return next;
}

function localCleanup(raw) {
  return formatDictation(raw, {
    cleanup: store.get("cleanup") || "medium",
    writingStyle: store.get("writingStyle") || "casual",
    dictionary: store.get("dictionary") || [],
    snippets: store.get("snippets") || [],
    applyLexicon,
  });
}

async function transcribeAudio(buffer) {
  sendState({ state: "transcribing", turnId: activeTurn });
  return whisper.transcribeWav(buffer, personal.contextTerms());
}

// The take stays in memory for one automatic retry (helper crash or timeout) and is then
// dropped; it is never written anywhere except the helper's private temp file.
async function transcribeWithRetry(buffer) {
  try {
    const result = await transcribeAudio(buffer);
    return { ...result, attempts: 1 };
  } catch (error) {
    if (isEmptySpeech(error.message) || /speech recognition|dictation|siri|helper is missing/i.test(error.message)) throw error;
    trace("transcribe-retry", { error: error.message });
    const result = await transcribeAudio(buffer);
    return { ...result, attempts: 2 };
  }
}

async function polishText(raw) {
  return localCleanup(raw);
}

function turnIsLive(turnId) {
  if (!turnId) return activeTurn !== 0 && (recording || transcribing);
  return Number(turnId) === Number(activeTurn);
}

function isEmptySpeech(message) {
  return /no speech|didn't catch|speak a little longer|couldn’t finish|couldn\'t finish/i.test(String(message || ""));
}

function comboHas(combo, required) {
  const have = new Set(normalizeCombo(combo).split("+").filter(Boolean));
  const need = normalizeCombo(required).split("+").filter(Boolean);
  return need.length > 0 && need.every((part) => have.has(part));
}

function rememberCancelled(turnId) {
  if (!turnId) return;
  cancelledTurns.add(Number(turnId));
  if (cancelledTurns.size > 40) {
    const oldest = cancelledTurns.values().next().value;
    cancelledTurns.delete(oldest);
  }
}

function silentDismiss(turnId) {
  recording = false;
  transcribing = false;
  pttArmed = false;
  handsfreeLock = false;
  lastDurationMs = 0;
  updateTray();
  hideOverlaySoon(0);
}

function showError(message, turnId) {
  recording = false;
  transcribing = false;
  pttArmed = false;
  handsfreeLock = false;
  updateTray();
  sendState({ state: "error", error: message, turnId: turnId || activeTurn });
  showOverlay();
  hideOverlaySoon(2600);
}

function insertedDismissMs() {
  const value = Number(store.get("insertedDismissMs"));
  return Number.isFinite(value) && value >= 600 && value <= 5000 ? value : 1200;
}

function insertFailureMessage(result) {
  if (result.reason === "accessibility") return "Allow Accessibility to insert";
  return "Not inserted — see Home";
}

async function finishWithTranscript(raw, meta = {}) {
  const turnId = meta.turnId || activeTurn;
  if (turnId && cancelledTurns.has(Number(turnId))) return "cancelled";
  const stale = Boolean(meta.turnId && Number(meta.turnId) !== Number(activeTurn));
  lastDurationMs = meta.durationMs || lastDurationMs || 0;
  if (!stale) {
    recording = false;
    transcribing = true;
    updateTray();
    sendState({ state: "transcribing", turnId, durationMs: lastDurationMs });
    showOverlay();
  }
  const spoken = String(raw || "").trim();
  if (!spoken) {
    if (!stale) silentDismiss(turnId);
    return "empty";
  }
  let cleaned = spoken;
  let formatError = "";
  try {
    cleaned = (await polishText(spoken)) || spoken;
  } catch (error) {
    formatError = error.message || String(error);
    cleaned = error.raw || spoken;
  }
  if (turnId && cancelledTurns.has(Number(turnId))) return "cancelled";
  const corrected = personal.apply(cleaned);
  const uncorrected = corrected.applied.length ? cleaned : "";
  if (corrected.applied.length) {
    cleaned = corrected.text;
    trace("corrections-applied", { turnId, count: corrected.applied.length });
  }
  remember({
    text: cleaned,
    raw: spoken,
    uncorrected,
    corrections: corrected.applied.map(({ from, to }) => ({ from, to })),
    app: dictationTarget || lastFrontApp,
    style: styleForApp(dictationTarget || lastFrontApp),
    at: Date.now(),
    durationMs: lastDurationMs,
    turnId,
  });
  if (stale) return "stale";
  const inserted = await pasteText(cleaned, dictationTarget || lastFrontApp);
  trace("insert", { turnId, ok: inserted.ok, reason: inserted.reason || "", usedClipboard: Boolean(inserted.usedClipboard) });
  setImmediate(() => personal.recordUsage(cleaned, corrected.applied.map((item) => item.id)));
  if (turnId && cancelledTurns.has(Number(turnId))) return "cancelled";
  if (meta.turnId && Number(meta.turnId) !== Number(activeTurn)) return "stale";
  if (!inserted.ok) {
    showError(insertFailureMessage(inserted), turnId);
    return `not-inserted:${inserted.reason || "unknown"}`;
  }
  transcribing = false;
  updateTray();
  sendState({ state: "done", label: inserted.usedClipboard ? "Copied" : "Inserted", preview: cleaned, turnId });
  hideOverlaySoon(insertedDismissMs());
  return inserted.usedClipboard ? "copied" : "inserted";
}

function serviceOn() {
  return store.get("serviceEnabled") !== false;
}

function nextTurn() {
  turnSeq += 1;
  activeTurn = turnSeq;
  lastDurationMs = 0;
  return activeTurn;
}

function pttHoldMs() {
  const value = Number(store.get("pttHoldMs"));
  return Number.isFinite(value) && value >= 300 && value <= 3000 ? value : DEFAULT_PTT_HOLD_MS;
}

// For push to talk the target app is looked up while the key is still being held
// (see syncPttFromMods), so the widget appears the moment the threshold is reached.
async function startDictation({ fromPtt = false, target = null } = {}) {
  if (!serviceOn() || recording || transcribing) return;
  if (fromPtt && !pttHeld) return;
  const mic = await getMicStatus();
  if (fromPtt && !pttHeld) return;
  if (mic === "denied" || mic === "restricted") {
    showError("Microphone access needed", activeTurn);
    return;
  }
  if (!target) await snapshotTargetApp();
  if (fromPtt && !pttHeld) return;
  const intoHub = Boolean(hub && !hub.isDestroyed() && hub.isFocused());
  dictationTarget = intoHub ? HUB_TARGET : lastFrontApp;
  recording = true;
  listenStartedAt = Date.now();
  const turnId = nextTurn();
  registerHotkey();
  updateTray();
  sendState({ state: "listening", turnId });
  showOverlay();
  if (target) {
    await target;
    if (activeTurn === turnId && !intoHub) dictationTarget = lastFrontApp;
  }
  trace("start", { turnId, target: dictationTarget, fromPtt });
  clearTimeout(recordWatchdog);
  recordWatchdog = setTimeout(() => {
    if (recording && activeTurn === turnId) stopDictation();
  }, MAX_RECORDING_MS);
  if (fromPtt && !pttHeld && recording) stopDictation();
}

function stopDictation() {
  if (!recording) return;
  const elapsed = listenStartedAt ? Date.now() - listenStartedAt : 0;
  trace("stop", { activeTurn, elapsed });
  recording = false;
  pttArmed = false;
  handsfreeLock = false;
  clearTimeout(recordWatchdog);
  recordWatchdog = null;
  if (elapsed < MIN_LISTEN_MS) {
    rememberCancelled(activeTurn);
    silentDismiss(activeTurn);
    turnSeq += 1;
    activeTurn = 0;
    registerHotkey();
    return;
  }
  transcribing = true;
  updateTray();
  sendState({ state: "transcribing", turnId: activeTurn });
}

let lastToggleAt = 0;

function toggleDictation() {
  const now = Date.now();
  if (now - lastToggleAt < 350) return;
  lastToggleAt = now;
  triggerHandsfree();
}

function cancelDictation() {
  const cancelledTurn = activeTurn;
  rememberCancelled(cancelledTurn);
  recording = false;
  transcribing = false;
  pttArmed = false;
  pttHeld = false;
  handsfreeLock = false;
  dictationTarget = "";
  lastDurationMs = 0;
  clearTimeout(recordWatchdog);
  recordWatchdog = null;
  clearTimeout(pttTimer);
  clearTimeout(releaseTimer);
  pttTimer = null;
  releaseTimer = null;
  turnSeq += 1;
  activeTurn = 0;
  registerHotkey();
  updateTray();
  sendState({ state: "idle", turnId: cancelledTurn, preview: lastPreview });
  hideOverlaySoon(200);
}

async function getMicStatus() {
  if (process.platform !== "darwin") return "unknown";
  return systemPreferences.getMediaAccessStatus("microphone");
}

function getAccessibilityStatus() {
  if (process.platform !== "darwin") return true;
  return systemPreferences.isTrustedAccessibilityClient(false);
}

function applyLoginItem(force = false) {
  const enabled = Boolean(store.get("launchAtLogin"));
  if (!enabled && !force) return;
  try {
    app.setLoginItemSettings({ openAtLogin: enabled });
  } catch (error) {
    console.warn("Could not update login item:", error.message);
  }
}

function sendCapture(payload) {
  if (hub && !hub.isDestroyed()) hub.webContents.send("voxa:capture", payload);
}

// While the Hub's shortcut dialog is open, dictation shortcuts are paused so pressing
// the current combo to pick a new one does not start a recording.
function stopCaptureMode(result = {}) {
  captureKind = null;
  captureHold = "";
  clearTimeout(captureTimer);
  captureTimer = null;
  registerHotkey();
  sendCapture({ active: false, ...result });
}

function startCaptureMode(kind) {
  if (kind !== "ptt" && kind !== "handsfree") {
    return { ok: false, error: "That shortcut cannot be changed." };
  }
  if (recording || transcribing) cancelDictation();
  captureKind = kind;
  captureHold = "";
  globalShortcut.unregisterAll();
  clearTimeout(captureTimer);
  captureTimer = setTimeout(() => stopCaptureMode({ error: "" }), 120000);
  sendCapture({ active: true, kind });
  return { ok: true, kind };
}

function testAccelerator(accel) {
  if (!accel) return false;
  try {
    const ok = globalShortcut.register(accel, () => {});
    if (ok) globalShortcut.unregister(accel);
    return ok;
  } catch {
    return false;
  }
}

function checkShortcut(kind, combo) {
  const normalized = normalizeCombo(combo);
  let error =
    kind === "ptt"
      ? validatePtt(normalized) || shortcutConflict(normalized, kind)
      : validateHandsfree(normalized) || shortcutConflict(normalized, kind);
  if (!error && kind === "handsfree") {
    if (SYSTEM_SHORTCUTS.has(normalized)) {
      error = "macOS already uses that shortcut. Pick a different combination.";
    } else if (normalized !== getShortcuts().handsfree && !testAccelerator(toAccelerator(normalized))) {
      error = "Another app already owns that shortcut, or macOS will not allow it.";
    }
  }
  return { normalized, error, label: shortcutGlyph(normalized) };
}

function commitShortcut(kind, combo) {
  const { normalized, error } = checkShortcut(kind, combo);
  if (error) return { ok: false, error };
  const shortcuts = { ...getShortcuts(), [kind]: normalized };
  store.set("shortcuts", shortcuts);
  updateTray();
  sendState();
  stopCaptureMode({ combo: normalized, labels: publicSettings().shortcutLabels });
  return { ok: true, shortcuts: publicSettings().shortcuts, labels: publicSettings().shortcutLabels };
}

function restoreShortcuts() {
  store.set("shortcuts", { ...DEFAULT_SHORTCUTS });
  registerHotkey();
  updateTray();
  sendState();
  return publicSettings();
}

function effectiveMods(combo) {
  const live = normalizeCombo(combo);
  const ptt = getShortcuts().ptt;
  if (ptt === "fn" || ptt.split("+").includes("fn")) return live;
  return live
    .split("+")
    .filter((part) => part && part !== "fn")
    .join("+");
}

function syncPttFromMods(live) {
  currentHold = effectiveMods(live);
  if (captureKind) return;
  if (!serviceOn()) return;
  const ptt = getShortcuts().ptt;
  // Start only on the exact combo (so ⌃⌥ for hands-free never arms ⌥ push-to-talk),
  // but keep holding as long as the push-to-talk keys stay down.
  const down = pttHeld ? comboHas(currentHold, ptt) : currentHold === ptt;
  if (pttHeld && currentHold && currentHold !== ptt) pttTapSpoiled = true;
  if (down === pttHeld) return;
  if (down) {
    pttHeld = true;
    clearTimeout(releaseTimer);
    releaseTimer = null;
    const now = Date.now();
    const secondTap = lastTapAt && now - lastTapAt < DOUBLE_TAP_MS;
    pttDownAt = now;
    pttTapSpoiled = false;
    lastTapAt = 0;
    if (secondTap && getShortcuts().handsfree === DOUBLE_TAP && !transcribing) {
      pttTapSpoiled = true;
      trace("double-tap", { recording });
      triggerHandsfree();
      return;
    }
    if (recording || transcribing) return;
    clearTimeout(pttTimer);
    const holdMs = pttHoldMs();
    trace("ptt-down", { holdMs });
    sendState({ state: "arming", holdMs });
    showOverlay();
    pendingTarget = snapshotTargetApp().catch(() => lastFrontApp);
    pttTimer = setTimeout(() => {
      pttTimer = null;
      if (!pttHeld || recording || transcribing) return;
      pttArmed = true;
      startDictation({ fromPtt: true, target: pendingTarget });
    }, holdMs);
    return;
  }
  pttHeld = false;
  const tapped = !pttTapSpoiled && !pttArmed && !transcribing && Date.now() - pttDownAt < TAP_MAX_MS;
  lastTapAt = tapped ? Date.now() : 0;
  if (pttTimer) disarmPtt("released-early");
  clearTimeout(pttTimer);
  pttTimer = null;
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => {
    const ownedByPtt = pttArmed;
    pttArmed = false;
    if (recording && ownedByPtt && !handsfreeLock) stopDictation();
  }, PTT_RELEASE_MS);
}

function disarmPtt(reason) {
  clearTimeout(pttTimer);
  pttTimer = null;
  pttArmed = false;
  trace("ptt-cancel", { reason });
  if (!recording && !transcribing) hideOverlaySoon(0);
}

function triggerHandsfree() {
  if (captureKind || !serviceOn()) return;
  clearTimeout(pttTimer);
  pttTimer = null;
  pttArmed = false;
  if (recording) {
    handsfreeLock = false;
    stopDictation();
    return;
  }
  if (transcribing) return;
  handsfreeLock = true;
  startDictation();
}

function handleKeyEvent(msg) {
  if (msg.ready || msg.warn || typeof msg.tap === "boolean") {
    trace("keys", msg);
    if (typeof msg.tap === "boolean") keyTap = msg.tap;
    return;
  }
  if (Object.prototype.hasOwnProperty.call(msg, "mods")) {
    syncPttFromMods(msg.mods);
    return;
  }
  if (msg.hold && typeof msg.down === "boolean" && !msg.key && !msg.escape) {
    syncPttFromMods(msg.down ? msg.hold : "");
    return;
  }
  if (msg.hold && typeof msg.down === "boolean") {
    currentHold = msg.down ? normalizeCombo(msg.hold) : currentHold;
  }

  if (captureKind) return;

  if (!serviceOn()) return;
  // Any other input while the hold is pending (⌥+key, ⌥-click, ⌥-drag, Esc) means the
  // user is using Option for something else, so the pending activation is dropped.
  if (msg.key || msg.mouse || msg.escape) {
    pttTapSpoiled = true;
    lastTapAt = 0;
  }
  if ((msg.key || msg.mouse || msg.escape) && pttTimer && !recording && !transcribing) {
    disarmPtt(msg.mouse ? "mouse" : msg.escape ? "escape" : "key");
  }
  if (msg.mouse) return;
  const shortcuts = getShortcuts();
  if (msg.escape && (recording || transcribing) && shortcuts.cancel === "escape") {
    cancelDictation();
    return;
  }

  if (msg.key) {
    if (toAccelerator(shortcuts.handsfree)) return;
    const combo = normalizeCombo(`${effectiveMods(msg.hold || currentHold || "")}+${msg.key}`);
    if (combo === shortcuts.handsfree) toggleDictation();
  }
}

function startKeyMonitor() {
  if (keyProc || process.platform !== "darwin") return;
  const bin = path.join(NATIVE_DIR, "VoxaKeys.app", "Contents", "MacOS", "VoxaKeys");
  if (!fs.existsSync(bin)) {
    console.warn("[voxa] key monitor missing:", bin);
    return;
  }
  keyProc = spawn(bin, [], { stdio: ["ignore", "pipe", "pipe"] });
  let buf = "";
  keyProc.stdout.on("data", (chunk) => {
    buf += String(chunk);
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        handleKeyEvent(JSON.parse(trimmed));
      } catch {
        /* ignore partial JSON */
      }
    }
  });
  keyProc.stderr.on("data", (chunk) => {
    console.warn("[voxa-keys]", String(chunk).trim());
  });
  keyProc.on("exit", () => {
    keyProc = null;
    if (!app.isQuitting) setTimeout(startKeyMonitor, 1500);
  });
}

function bindIpc() {
  ipcMain.handle("voxa:state:get", () => overlayConfig());
  ipcMain.handle("voxa:toggle", () => toggleDictation());
  ipcMain.handle("voxa:cancel", () => cancelDictation());
  ipcMain.handle("voxa:settings:get", () => publicSettings());
  ipcMain.handle("voxa:updates:get", () => updater.state());
  ipcMain.handle("voxa:updates:set", (_event, patch) => updater.configure(patch || {}));
  ipcMain.handle("voxa:updates:run", () => updater.runNow());
  ipcMain.handle("voxa:settings:set", (_event, patch) => {
    const next = patch || {};
    const allowed = new Set([
      "launchAtLogin",
      "showBubble",
      "serviceEnabled",
      "autoPaste",
      "theme",
      "writingStyle",
      "cleanup",
      "microphoneId",
      "insertedDismissMs",
      "userName",
    ]);
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined || !allowed.has(key)) continue;
      if (key === "userName") store.set(key, String(value).trim().slice(0, 40));
      else store.set(key, key === "insertedDismissMs" ? Number(value) : value);
    }
    if ("theme" in next) applyTheme();
    if ("serviceEnabled" in next) registerHotkey();
    if ("launchAtLogin" in next) applyLoginItem(true);
    if ("showBubble" in next) {
      if (store.get("showBubble")) {
        sendState({ state: recording ? "listening" : "idle" });
        showOverlay();
      } else if (!recording && !transcribing && overlay) {
        stopFollowCursor();
        overlay.hide();
      }
    }
    updateTray();
    sendState();
    return publicSettings();
  });
  ipcMain.handle("voxa:shortcuts:capture", (_event, kind) => startCaptureMode(kind));
  ipcMain.handle("voxa:shortcuts:cancel", () => {
    stopCaptureMode({});
    return publicSettings();
  });
  ipcMain.handle("voxa:shortcuts:check", (_event, patch) => {
    const kind = patch && patch.kind;
    if (kind !== "ptt" && kind !== "handsfree") return { error: "Unsupported shortcut." };
    return checkShortcut(kind, patch.combo);
  });
  ipcMain.handle("voxa:shortcuts:restore", () => restoreShortcuts());
  ipcMain.handle("voxa:shortcuts:set", (_event, patch) => {
    const kind = patch && patch.kind;
    if (kind !== "ptt" && kind !== "handsfree") return { ok: false, error: "Unsupported shortcut." };
    return commitShortcut(kind, patch.combo);
  });
  ipcMain.on("voxa:overlay-hover", (_event, hovering) => {
    overlayHover = Boolean(hovering);
    if (!overlay || overlay.isDestroyed()) return;
    if (overlayHover) overlay.setIgnoreMouseEvents(false);
    else overlay.setIgnoreMouseEvents(true, { forward: true });
  });
  ipcMain.handle("voxa:history:get", () => readHistory());
  ipcMain.handle("voxa:history:clear", () => {
    writeHistory([]);
    updateTray();
    sendHistory([], { cleared: true });
    return [];
  });
  ipcMain.handle("voxa:history:delete", (_event, id) => {
    const history = readHistory().filter((item) => item.id !== id);
    writeHistory(history);
    updateTray();
    sendHistory(history);
    return history;
  });
  ipcMain.handle("voxa:history:paste", async (_event, id) => {
    const item = readHistory().find((entry) => entry.id === id);
    if (!item) return false;
    lastFrontApp = item.app || lastFrontApp;
    await pasteText(item.text);
    return true;
  });
  ipcMain.handle("voxa:dictionary:add", (_event, entry) => {
    const dictionary = store.get("dictionary") || [];
    const item = {
      id: `${Date.now()}`,
      term: String(entry.term || "").trim(),
      hint: String(entry.hint || "").trim(),
      source: "manual",
      addedAt: Date.now(),
    };
    if (!item.term) return dictionary;
    dictionary.unshift(item);
    store.set("dictionary", dictionary);
    return dictionary;
  });
  ipcMain.handle("voxa:dictionary:update", (_event, entry) => {
    const dictionary = (store.get("dictionary") || []).map((item) =>
      item.id === entry.id
        ? {
            ...item,
            term: String(entry.term ?? item.term).trim(),
            hint: String(entry.hint ?? item.hint ?? "").trim(),
          }
        : item
    );
    store.set("dictionary", dictionary);
    return dictionary;
  });
  ipcMain.handle("voxa:dictionary:remove", (_event, id) => {
    const dictionary = (store.get("dictionary") || []).filter((item) => item.id !== id);
    store.set("dictionary", dictionary);
    return dictionary;
  });
  ipcMain.handle("voxa:learning:suggestions", () => personal.suggestions());
  ipcMain.handle("voxa:learning:approve", (_event, term) => personal.approve(term));
  ipcMain.handle("voxa:learning:dismiss", (_event, term) => {
    personal.dismiss(term);
    return personal.suggestions();
  });
  ipcMain.handle("voxa:learning:clear", () => ({ dictionary: personal.clear(), corrections: personal.corrections() }));
  ipcMain.handle("voxa:corrections:diff", (_event, patch) => personal.diff(patch && patch.before, patch && patch.after));
  ipcMain.handle("voxa:corrections:save", (_event, pairs) => personal.saveCorrections(pairs));
  ipcMain.handle("voxa:corrections:update", (_event, patch) => personal.updateCorrection(patch));
  ipcMain.handle("voxa:corrections:remove", (_event, id) => personal.removeCorrection(id));
  // Edits keep the recognizer's raw text; only the shown text changes.
  ipcMain.handle("voxa:history:edit", (_event, patch) => {
    const text = String((patch && patch.text) || "").trim();
    const history = readHistory();
    const item = history.find((entry) => entry.id === (patch && patch.id));
    if (!item || !text) return history;
    item.text = text;
    item.edited = true;
    delete item.uncorrected;
    delete item.corrections;
    writeHistory(history);
    return history;
  });
  ipcMain.handle("voxa:history:undo-corrections", (_event, id) => {
    const history = readHistory();
    const item = history.find((entry) => entry.id === id);
    if (!item || !item.uncorrected) return history;
    item.text = item.uncorrected;
    delete item.uncorrected;
    delete item.corrections;
    writeHistory(history);
    return history;
  });
  ipcMain.handle("voxa:snippets:add", (_event, entry) => {
    const snippets = store.get("snippets") || [];
    const item = {
      id: `${Date.now()}`,
      trigger: String(entry.trigger || "").trim(),
      expansion: String(entry.expansion || "").trim(),
      enabled: entry.enabled !== false,
    };
    if (!item.trigger || !item.expansion) return snippets;
    snippets.unshift(item);
    store.set("snippets", snippets);
    return snippets;
  });
  ipcMain.handle("voxa:snippets:update", (_event, entry) => {
    const snippets = (store.get("snippets") || []).map((item) =>
      item.id === entry.id
        ? {
            ...item,
            trigger: String(entry.trigger ?? item.trigger).trim(),
            expansion: String(entry.expansion ?? item.expansion).trim(),
            enabled: entry.enabled === undefined ? item.enabled : Boolean(entry.enabled),
          }
        : item
    );
    store.set("snippets", snippets);
    return snippets;
  });
  ipcMain.handle("voxa:snippets:remove", (_event, id) => {
    const snippets = (store.get("snippets") || []).filter((item) => item.id !== id);
    store.set("snippets", snippets);
    return snippets;
  });
  ipcMain.handle("voxa:permissions:get", async () => ({
    microphone: await getMicStatus(),
    accessibility: getAccessibilityStatus(),
    speech: await whisper.speechAuth(false),
    keyboard: keyTap === null ? "unknown" : keyTap ? "granted" : "denied",
    automation: automationStatus,
  }));
  ipcMain.handle("voxa:permissions:speech", () => whisper.speechAuth(true));
  ipcMain.handle("voxa:permissions:automation", async () => {
    await frontmostApp();
    return automationStatus;
  });
  ipcMain.handle("voxa:permissions:open", (_event, pane) => {
    const panes = {
      microphone: "Privacy_Microphone",
      speech: "Privacy_SpeechRecognition",
      accessibility: "Privacy_Accessibility",
      keyboard: "Privacy_ListenEvent",
      automation: "Privacy_Automation",
    };
    if (!panes[pane]) return false;
    shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${panes[pane]}`);
    return true;
  });
  ipcMain.handle("voxa:setup:status", () => ({
    needed: Number(store.get("setupVersion") || 0) < SETUP_VERSION,
    shortcutLabel: shortcutGlyph(getShortcuts().ptt),
    packaged: app.isPackaged,
  }));
  ipcMain.handle("voxa:setup:done", () => {
    store.set("setupVersion", SETUP_VERSION);
    return true;
  });
  ipcMain.handle("voxa:permissions:mic", async () => {
    if (process.platform === "darwin") {
      await systemPreferences.askForMediaAccess("microphone");
    }
    return getMicStatus();
  });
  ipcMain.handle("voxa:permissions:accessibility", () => {
    if (process.platform === "darwin") {
      systemPreferences.isTrustedAccessibilityClient(true);
    }
    return getAccessibilityStatus();
  });
  ipcMain.handle("voxa:onboarding:done", () => {
    store.set("onboarded", true);
    return true;
  });
  ipcMain.handle("voxa:open", (_event, url) => {
    if (typeof url === "string" && /^https?:\/\//.test(url)) shell.openExternal(url);
    return true;
  });
  ipcMain.handle("voxa:audio", async (_event, payload) => {
    const turnId = payload && payload.turnId;
    trace("audio", { turnId, activeTurn, bytes: (payload.base64 || "").length, ms: payload.durationMs, cancelled: cancelledTurns.has(Number(turnId)) });
    if (turnId && cancelledTurns.has(Number(turnId))) return false;
    // Each take is transcribed and inserted at most once, even if it is delivered twice.
    if (turnId && handledTurns.has(Number(turnId))) return false;
    if (turnId) {
      handledTurns.add(Number(turnId));
      if (handledTurns.size > 40) handledTurns.delete(handledTurns.values().next().value);
    }
    const started = Date.now();
    const capture = payload.capture || {};
    const diag = {
      turnId,
      heldMs: Number(payload.durationMs || 0),
      audioMs: capture.totalMs,
      preRollMs: capture.preRollMs,
      tailMs: capture.tailMs,
      inputRate: capture.inputRate,
      peakDb: capture.peakDb,
      rmsDb: capture.rmsDb,
      clippedSamples: capture.clippedSamples,
      dictionaryTerms: personal.contextTerms().length,
    };
    recording = false;
    transcribing = true;
    lastDurationMs = Number(payload.durationMs || 0);
    updateTray();
    if (!turnId || Number(turnId) === Number(activeTurn)) {
      sendState({ state: "transcribing", turnId: activeTurn, durationMs: lastDurationMs });
    }
    try {
      const buffer = payload.base64
        ? Buffer.from(payload.base64, "base64")
        : Buffer.from(payload.bytes || []);
      keepDebugAudio(buffer, turnId || activeTurn);
      const { text: raw, diag: engineDiag, attempts } = await transcribeWithRetry(buffer);
      const transcribedAt = Date.now();
      trace("transcribed", { turnId, activeTurn, words: raw.split(/\s+/).filter(Boolean).length });
      const outcome = await finishWithTranscript(raw, { turnId: turnId || activeTurn, durationMs: lastDurationMs });
      logDictation({
        ...diag,
        ...engineDiag,
        attempts,
        words: raw.split(/\s+/).filter(Boolean).length,
        transcribeMs: transcribedAt - started,
        totalMs: Date.now() - started,
        outcome: outcome || "done",
      });
    } catch (error) {
      trace("transcribe-error", { turnId, activeTurn, error: error.message });
      logDictation({
        ...diag,
        ...(error.diag || {}),
        totalMs: Date.now() - started,
        outcome: isEmptySpeech(error.message) ? "no-speech" : "error",
        error: String(error.message || error).slice(0, 160),
        timedOut: Boolean(error.timedOut),
      });
      if (turnId && cancelledTurns.has(Number(turnId))) return false;
      if (turnId && Number(turnId) !== Number(activeTurn)) return false;
      if (isEmptySpeech(error.message)) {
        silentDismiss(turnId || activeTurn);
      } else {
        console.error("[voxa] transcription failed:", error);
        showError(/speech recognition|dictation|siri/i.test(error.message) ? "Speech Recognition is off" : "Couldn’t transcribe", turnId);
      }
      return false;
    }
    return true;
  });
  ipcMain.handle("voxa:transcript", async (_event, text) => {
    recording = false;
    await finishWithTranscript(String(text || "").trim(), { turnId: activeTurn, durationMs: lastDurationMs });
  });
  ipcMain.handle("voxa:fail", async (_event, message) => {
    trace("overlay-fail", { activeTurn, message });
    if (!message || isEmptySpeech(message)) {
      silentDismiss(activeTurn);
    } else {
      console.warn("[voxa]", message);
      showError(/microphone/i.test(message) ? "Microphone access needed" : "Couldn’t record", activeTurn);
    }
    return false;
  });
}

app.setName("Voxa");

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showHub());
  app.whenReady().then(() => {
    userName = detectFirstName();
    migrateShortcuts();
    migrateWidgetPosition();
    applyTheme();
    nativeTheme.on("updated", () => sendState());
    const allowPerms = new Set(["media", "microphone", "audioCapture", "clipboard-sanitized-write"]);
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(allowPerms.has(permission));
    });
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => allowPerms.has(permission));
    bindIpc();
    createOverlay();
    createHub();
    // After an automatic update Voxa restarts quietly instead of opening its window.
    if (!process.argv.includes(UPDATED_FLAG)) showHub();
    updater.start();
    whisper.warmup().then(() => sendState({ state: recording ? "listening" : "idle" }));
    tray = new Tray(trayImage());
    tray.setToolTip(`Voxa — hold ${shortcutGlyph(getShortcuts().ptt)} and speak`);
    tray.on("click", () => {
      if (tray) tray.popUpContextMenu();
    });
    updateTray();
    registerHotkey();
    startKeyMonitor();
    screen.on("display-added", () => followCursorDisplay(true));
    screen.on("display-removed", () => followCursorDisplay(true));
    screen.on("display-metrics-changed", () => followCursorDisplay(true));
    if (store.get("showBubble") === true) {
      sendState({ state: "idle" });
      showOverlay();
    }
  });
}

app.on("before-quit", () => {
  app.isQuitting = true;
});

app.on("will-quit", () => {
  stopFollowCursor();
  globalShortcut.unregisterAll();
  if (keyProc) {
    keyProc.removeAllListeners();
    keyProc.kill();
    keyProc = null;
  }
});

app.on("activate", () => showHub());

app.on("window-all-closed", (event) => {
  event.preventDefault();
});
