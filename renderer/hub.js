const $ = (id) => document.getElementById(id);
const views = [...document.querySelectorAll(".view")];
const navBtns = [...document.querySelectorAll(".nav-btn")];
const feed = $("homeFeed");
const homeEmpty = $("homeEmpty");
const dictList = $("dictList");
const snipList = $("snipList");
const settingsForm = $("settingsForm");
const sheet = $("sheet");

let history = [];
let dictionary = [];
let snippets = [];
let labels = { ptt: "⌥", handsfree: "⌥ ⌥", cancel: "esc", handsfreeHow: "" };
let openItem = null;
let saveTimer = 0;
let savedTimer = 0;
let editingDict = null;
let editingSnip = null;
let newestSeenId = null;

/* ---------- helpers ---------- */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "ico");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function iconButton(name, title, onClick, extra = "") {
  const btn = el("button", `icon-btn ${extra}`.trim());
  btn.type = "button";
  btn.title = title;
  btn.setAttribute("aria-label", title);
  btn.append(icon(name));
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick(btn);
  });
  return btn;
}

function textButton(label, className, onClick) {
  const btn = el("button", `btn ${className || ""}`.trim(), label);
  btn.type = "button";
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return btn;
}

function renderKeys(target, label) {
  target.replaceChildren(
    ...String(label || "")
      .split(" ")
      .filter(Boolean)
      .map((part) => el("kbd", "", part === "space" ? "Space" : part))
  );
}

function flash(btn) {
  btn.classList.add("done");
  btn.replaceChildren(icon("check"));
  setTimeout(() => {
    btn.classList.remove("done");
    btn.replaceChildren(icon("copy"));
  }, 1000);
}

function words(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean).length;
}

function showView(name) {
  views.forEach((view) => view.classList.toggle("active", view.id === `view-${name}`));
  navBtns.forEach((btn) => btn.classList.toggle("active", btn.dataset.view === name));
}

navBtns.forEach((btn) => btn.addEventListener("click", () => showView(btn.dataset.view)));

function applyTheme(theme, systemDark) {
  const resolved = theme === "system" || !theme ? (systemDark ? "dark" : "light") : theme;
  document.documentElement.dataset.theme = resolved;
}

function dayLabel(ts) {
  const d = new Date(ts);
  const today = new Date();
  const yest = new Date();
  yest.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yest.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

function timeLabel(ts) {
  return new Date(ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function applyLabels(next) {
  labels = { ...labels, ...(next || {}) };
  renderKeys($("pttKbd"), labels.ptt);
  renderKeys($("handsfreeKbd"), labels.handsfree);
  renderKeys($("cancelKbd"), labels.cancel);
  if (labels.handsfreeHow) $("handsfreeHow").textContent = labels.handsfreeHow;
  renderKeys($("sideKeys"), labels.ptt);
  renderKeys($("homeKeys"), labels.ptt);
  $("shortcutHint").textContent = `Hold ${labels.ptt} to dictate. Release to transcribe.`;
}

/* ---------- Home ---------- */

function renderStats() {
  const today = new Date().toDateString();
  const todayWords = history
    .filter((item) => new Date(item.at).toDateString() === today)
    .reduce((sum, item) => sum + words(item.text), 0);
  $("statToday").textContent = todayWords.toLocaleString();
  $("statWords").textContent = history.reduce((sum, item) => sum + words(item.text), 0).toLocaleString();
  $("statCount").textContent = history.length.toLocaleString();
}

function renderHome() {
  renderStats();
  const query = $("homeSearch").value.trim().toLowerCase();
  const items = history.filter((item) => !query || String(item.text).toLowerCase().includes(query));
  $("clearHistory").classList.toggle("hidden", history.length === 0);
  homeEmpty.classList.toggle("hidden", items.length > 0);
  $("homeEmptyTitle").textContent = query ? "No matches" : "No dictations yet";
  $("homeEmptyCopy").textContent = query
    ? "Try a different word or clear the search."
    : "Your transcripts will appear here as soon as they are inserted.";

  const freshId = history[0]?.id;
  const isFresh = newestSeenId !== null && freshId && freshId !== newestSeenId;
  newestSeenId = freshId || newestSeenId || "";

  feed.replaceChildren();
  let group = null;
  let lastDay = "";
  items.forEach((item) => {
    const day = dayLabel(item.at);
    if (day !== lastDay) {
      group = el("section", "day-group");
      group.append(el("h2", "", day));
      const list = el("div", "list");
      group.append(list);
      feed.append(group);
      lastDay = day;
    }
    const row = el("article", "entry dictation clickable");
    if (isFresh && item.id === freshId) row.classList.add("fresh");
    row.tabIndex = 0;
    const time = el("time", "", timeLabel(item.at));
    const main = el("div", "entry-main");
    main.append(el("p", "entry-text", item.text));
    const meta = [];
    if (item.app) meta.push(item.app);
    if (item.durationMs) meta.push(`${Math.max(1, Math.round(item.durationMs / 1000))}s`);
    meta.push(`${words(item.text)} words`);
    main.append(el("p", "entry-meta", meta.join(" · ")));
    const actions = el("div", "entry-actions");
    actions.append(
      iconButton("copy", "Copy", (btn) => {
        navigator.clipboard.writeText(item.text);
        flash(btn);
      }),
      iconButton("insert", "Insert into the last app", () => window.voxa.pasteHistory(item.id)),
      iconButton(
        "trash",
        "Delete",
        async () => {
          history = await window.voxa.deleteHistory(item.id);
          renderHome();
        },
        "danger"
      )
    );
    row.append(time, main, actions);
    row.addEventListener("click", () => openSheet(item));
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter") openSheet(item);
    });
    group.querySelector(".list").append(row);
  });
}

function applyHistory(items) {
  history = Array.isArray(items) ? items : [];
  renderHome();
}

function applyIncomingHistory(payload) {
  if (payload && Array.isArray(payload.history)) {
    if (payload.history.length === 0 && history.length > 0 && !payload.cleared) return;
    applyHistory(payload.history);
    return;
  }
  window.voxa.getHistory().then(applyHistory);
}

function setLiveStatus(state) {
  const map = {
    listening: "Listening…",
    transcribing: "Transcribing…",
    done: "Inserted",
  };
  const key = map[state] ? state : "idle";
  $("liveStatus").dataset.state = key;
  $("liveLabel").textContent = map[key] || "Ready";
}

/* ---------- Dictionary ---------- */

function renderDictionary() {
  const query = $("dictSearch").value.trim().toLowerCase();
  const items = dictionary.filter((item) => !query || `${item.term} ${item.hint || ""}`.toLowerCase().includes(query));
  dictList.replaceChildren();
  const empty = $("dictEmpty") || makeEmpty("dictEmpty", "book", dictList);
  empty.classList.toggle("hidden", items.length > 0);
  empty.querySelector(".empty-title").textContent = query ? "No matches" : "No words yet";
  empty.querySelector(".empty-copy").textContent = query
    ? "Try a different search."
    : "Add names, acronyms and product terms so they are spelled correctly.";

  items.forEach((item) => {
    const row = el("article", "entry");
    if (editingDict === item.id) {
      row.classList.add("editing");
      const form = el("form", "edit-form");
      const pair = el("div", "edit-row");
      const term = el("input", "input");
      term.value = item.term;
      term.required = true;
      const hint = el("input", "input");
      hint.value = item.hint || "";
      hint.placeholder = "Sounds like (optional)";
      pair.append(term, hint);
      const bar = el("div", "edit-actions");
      bar.append(
        textButton("Cancel", "", () => {
          editingDict = null;
          renderDictionary();
        }),
        Object.assign(el("button", "btn btn-primary", "Save"), { type: "submit" })
      );
      form.append(pair, bar);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!term.value.trim()) return;
        dictionary = await window.voxa.updateDictionary({ id: item.id, term: term.value.trim(), hint: hint.value.trim() });
        editingDict = null;
        renderDictionary();
      });
      form.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          editingDict = null;
          renderDictionary();
        }
      });
      row.style.gridTemplateColumns = "1fr";
      row.append(form);
      dictList.append(row);
      setTimeout(() => term.focus(), 0);
      return;
    }
    const main = el("div", "entry-main");
    main.append(el("p", "entry-title", item.term));
    if (item.hint) main.append(el("p", "entry-meta", item.hint));
    const actions = el("div", "entry-actions");
    actions.append(
      iconButton("edit", "Edit", () => {
        editingDict = item.id;
        renderDictionary();
      }),
      iconButton(
        "trash",
        "Delete",
        async () => {
          dictionary = await window.voxa.removeDictionary(item.id);
          renderDictionary();
        },
        "danger"
      )
    );
    row.append(main, actions);
    dictList.append(row);
  });
}

function makeEmpty(id, iconName, after) {
  const box = el("div", "empty hidden");
  box.id = id;
  box.append(icon(iconName), el("p", "empty-title"), el("p", "empty-copy"));
  after.after(box);
  return box;
}

/* ---------- Snippets ---------- */

function renderSnippets() {
  const query = $("snipSearch").value.trim().toLowerCase();
  const items = snippets.filter((item) => !query || `${item.trigger} ${item.expansion}`.toLowerCase().includes(query));
  snipList.replaceChildren();
  const empty = $("snipEmpty") || makeEmpty("snipEmpty", "snippet", snipList);
  empty.classList.toggle("hidden", items.length > 0);
  empty.querySelector(".empty-title").textContent = query ? "No matches" : "No snippets yet";
  empty.querySelector(".empty-copy").textContent = query
    ? "Try a different search."
    : "Save greetings, signatures and links, then say the trigger phrase while dictating.";

  items.forEach((item) => {
    const row = el("article", "entry");
    if (item.enabled === false) row.classList.add("disabled");
    if (editingSnip === item.id) {
      row.classList.add("editing");
      row.style.gridTemplateColumns = "1fr";
      const form = el("form", "edit-form");
      const trigger = el("input", "input");
      trigger.value = item.trigger;
      trigger.required = true;
      const expansion = el("textarea", "input");
      expansion.value = item.expansion;
      expansion.rows = 3;
      expansion.required = true;
      const bar = el("div", "edit-actions");
      bar.append(
        textButton("Cancel", "", () => {
          editingSnip = null;
          renderSnippets();
        }),
        Object.assign(el("button", "btn btn-primary", "Save"), { type: "submit" })
      );
      form.append(trigger, expansion, bar);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!trigger.value.trim() || !expansion.value.trim()) return;
        snippets = await window.voxa.updateSnippet({
          id: item.id,
          trigger: trigger.value.trim(),
          expansion: expansion.value.trim(),
        });
        editingSnip = null;
        renderSnippets();
      });
      form.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          editingSnip = null;
          renderSnippets();
        }
      });
      row.append(form);
      snipList.append(row);
      setTimeout(() => trigger.focus(), 0);
      return;
    }
    const main = el("div", "entry-main");
    main.append(el("span", "trigger", item.trigger), el("p", "entry-text", item.expansion));
    const actions = el("div", "entry-actions");
    const toggle = el("input", "switch");
    toggle.type = "checkbox";
    toggle.checked = item.enabled !== false;
    toggle.title = toggle.checked ? "Enabled" : "Disabled";
    toggle.addEventListener("change", async () => {
      snippets = await window.voxa.updateSnippet({ id: item.id, enabled: toggle.checked });
      renderSnippets();
    });
    actions.append(
      toggle,
      iconButton("edit", "Edit", () => {
        editingSnip = item.id;
        renderSnippets();
      }),
      iconButton(
        "trash",
        "Delete",
        async () => {
          snippets = await window.voxa.removeSnippet(item.id);
          renderSnippets();
        },
        "danger"
      )
    );
    row.append(main, actions);
    snipList.append(row);
  });
}

/* ---------- Detail sheet ---------- */

function openSheet(item) {
  openItem = item;
  const meta = [item.app || "Dictation", new Date(item.at).toLocaleString()];
  $("sheetMeta").textContent = meta.join(" · ");
  $("sheetBody").textContent = item.text;
  const original = $("sheetOriginal");
  const showOriginal = item.raw && item.raw !== item.text;
  original.textContent = showOriginal ? `Before cleanup: ${item.raw}` : "";
  original.classList.toggle("hidden", !showOriginal);
  sheet.classList.remove("hidden");
}

function closeSheet() {
  openItem = null;
  sheet.classList.add("hidden");
}

$("sheetClose").addEventListener("click", closeSheet);
$("sheetCopy").addEventListener("click", () => openItem && navigator.clipboard.writeText(openItem.text));
$("sheetPaste").addEventListener("click", () => openItem && window.voxa.pasteHistory(openItem.id));
$("sheetDelete").addEventListener("click", async () => {
  if (!openItem) return;
  history = await window.voxa.deleteHistory(openItem.id);
  closeSheet();
  renderHome();
});
sheet.addEventListener("click", (event) => {
  if (event.target === sheet) closeSheet();
});

/* ---------- Shortcut dialog ---------- */

const keyDialog = $("keyDialog");
const MODIFIER_CODES = new Set([
  "AltLeft",
  "AltRight",
  "ControlLeft",
  "ControlRight",
  "MetaLeft",
  "MetaRight",
  "ShiftLeft",
  "ShiftRight",
]);
const capture = { kind: null, peak: [], combo: "", valid: false };

function modsOf(event) {
  const mods = [];
  if (event.metaKey) mods.push("cmd");
  if (event.ctrlKey) mods.push("ctrl");
  if (event.altKey) mods.push("alt");
  if (event.shiftKey) mods.push("shift");
  return mods;
}

function keyFromCode(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9])$/.test(code)) return code.toLowerCase();
  return { Space: "space", Enter: "enter", Tab: "tab" }[code] || null;
}

const GLYPHS = { cmd: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧", space: "space", enter: "return", tab: "tab" };

function comboLabel(parts) {
  return parts.map((part) => GLYPHS[part] || part.toUpperCase()).join(" ");
}

function setCaptureView(state, parts, error = "") {
  $("keyCapture").dataset.state = state;
  const show = parts && parts.length;
  renderKeys($("keyPreview"), show ? comboLabel(parts) : "");
  $("keyPlaceholder").classList.toggle("hidden", Boolean(show));
  $("keyError").textContent = error;
  $("keySave").disabled = state !== "ready";
}

async function openKeyDialog(kind) {
  const result = await window.voxa.captureShortcut(kind);
  if (!result || !result.ok) return;
  capture.kind = kind;
  capture.peak = [];
  capture.combo = "";
  capture.valid = false;
  $("keyTitle").textContent = kind === "ptt" ? "Push to talk shortcut" : "Hands-free shortcut";
  $("keyInstruction").textContent =
    kind === "ptt"
      ? "Press and hold the modifier keys you want to hold while speaking, then release. Left and right keys both work."
      : "Press a key combination with at least one modifier, for example ⌃ ⌥ Space.";
  setCaptureView("waiting", []);
  keyDialog.classList.remove("hidden");
  window.addEventListener("keydown", onCaptureKeyDown, true);
  window.addEventListener("keyup", onCaptureKeyUp, true);
  $("keySave").blur();
}

function closeKeyDialog() {
  window.removeEventListener("keydown", onCaptureKeyDown, true);
  window.removeEventListener("keyup", onCaptureKeyUp, true);
  keyDialog.classList.add("hidden");
  capture.kind = null;
}

async function evaluate(parts) {
  const combo = parts.join("+");
  capture.combo = combo;
  const kind = capture.kind;
  const result = await window.voxa.checkShortcut(kind, combo);
  if (capture.kind !== kind || capture.combo !== combo) return;
  capture.valid = !result.error;
  setCaptureView(result.error ? "invalid" : "ready", parts, result.error || "");
}

function onCaptureKeyDown(event) {
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return;
  if (event.code === "Escape" && !modsOf(event).length) {
    cancelKeyDialog();
    return;
  }
  if (event.code === "Enter" && !modsOf(event).length && capture.valid) {
    saveKeyDialog();
    return;
  }
  const mods = modsOf(event);
  if (capture.kind === "ptt") {
    if (!MODIFIER_CODES.has(event.code)) {
      capture.valid = false;
      setCaptureView("invalid", mods, "Push to talk uses modifier keys only, so it can be held. Try ⌥ or ⌃ ⌥.");
      return;
    }
    if (mods.length >= capture.peak.length) capture.peak = mods;
    setCaptureView("pressing", mods);
    return;
  }
  if (MODIFIER_CODES.has(event.code)) {
    setCaptureView("pressing", mods);
    return;
  }
  const key = keyFromCode(event.code);
  if (!key) {
    capture.valid = false;
    setCaptureView("invalid", mods, "Use a letter, number, Space, Return, Tab or a function key.");
    return;
  }
  evaluate([...mods, key]);
}

function onCaptureKeyUp(event) {
  event.preventDefault();
  event.stopPropagation();
  if (capture.kind !== "ptt") return;
  if (modsOf(event).length) return;
  if (!capture.peak.length) return;
  const parts = capture.peak;
  capture.peak = [];
  evaluate(parts);
}

async function saveKeyDialog() {
  if (!capture.valid || !capture.combo) return;
  const result = await window.voxa.setShortcut(capture.kind, capture.combo);
  if (!result || !result.ok) {
    capture.valid = false;
    setCaptureView("invalid", capture.combo.split("+"), (result && result.error) || "Could not save that shortcut.");
    return;
  }
  applyLabels(result.labels);
  closeKeyDialog();
  $("shortcutHint").textContent = "Shortcut saved and active.";
}

async function cancelKeyDialog() {
  closeKeyDialog();
  await window.voxa.cancelCapture();
}

$("keyCancel").addEventListener("click", cancelKeyDialog);
$("keySave").addEventListener("click", saveKeyDialog);
keyDialog.addEventListener("click", (event) => {
  if (event.target === keyDialog) cancelKeyDialog();
});
$("changePtt").addEventListener("click", () => openKeyDialog("ptt"));
$("changeHandsfree").addEventListener("click", () => openKeyDialog("handsfree"));
$("restoreShortcuts").addEventListener("click", async () => {
  const settings = await window.voxa.restoreShortcuts();
  applyLabels(settings.shortcutLabels);
  $("shortcutHint").textContent = `Defaults restored. Hold ${labels.ptt} to dictate.`;
});

window.voxa.onCapture((payload) => {
  if (!payload.active && capture.kind) closeKeyDialog();
  if (payload.labels) applyLabels(payload.labels);
});

/* ---------- Settings ---------- */

function setWelcome(name) {
  $("welcome").textContent = name ? `Welcome back, ${name}` : "Welcome back";
}

async function fillSettings() {
  const settings = await window.voxa.getSettings();
  applyTheme(settings.theme, settings.systemDark);
  setWelcome(settings.userName);
  const form = settingsForm;
  form.userName.value = settings.userName || "";
  form.userName.placeholder = settings.detectedName || "Your first name";
  form.launchAtLogin.checked = Boolean(settings.launchAtLogin);
  form.showBubble.checked = Boolean(settings.showBubble);
  form.serviceEnabled.checked = settings.serviceEnabled !== false;
  form.autoPaste.checked = settings.autoPaste !== false;
  form.theme.value = settings.theme || "system";
  form.writingStyle.value = settings.writingStyle || "casual";
  form.cleanup.value = settings.cleanup || "medium";
  form.insertedDismissMs.value = String(settings.insertedDismissMs || 1200);
  if (!form.insertedDismissMs.value) form.insertedDismissMs.value = "1200";
  const devices = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter(
    (d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications"
  );
  form.microphoneId.replaceChildren(
    Object.assign(el("option", "", "System default"), { value: "" }),
    ...devices.map((d) => Object.assign(el("option", "", d.label || "Microphone"), { value: d.deviceId }))
  );
  form.microphoneId.value = settings.microphoneId || "";
  if (form.microphoneId.value !== (settings.microphoneId || "")) form.microphoneId.value = "";
  applyLabels(settings.shortcutLabels);
  dictionary = settings.dictionary || [];
  snippets = settings.snippets || [];
}

function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettings, 150);
}

async function saveSettings() {
  const form = settingsForm;
  const settings = await window.voxa.setSettings({
    launchAtLogin: form.launchAtLogin.checked,
    showBubble: form.showBubble.checked,
    serviceEnabled: form.serviceEnabled.checked,
    autoPaste: form.autoPaste.checked,
    theme: form.theme.value,
    writingStyle: form.writingStyle.value,
    cleanup: form.cleanup.value,
    microphoneId: form.microphoneId.value,
    insertedDismissMs: Number(form.insertedDismissMs.value),
    userName: form.userName.value,
  });
  applyTheme(settings.theme, settings.systemDark);
  setWelcome(settings.userName);
  if (document.activeElement !== form.userName) form.userName.value = settings.userName || "";
  const hint = $("saveHint");
  hint.textContent = "Saved";
  hint.classList.add("show");
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => hint.classList.remove("show"), 1200);
}

/* ---------- Voxa updates ---------- */

function clockLabel(value) {
  const [h, m] = value.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

function addTimeOption(value) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = clockLabel(value);
  $("updateTime").append(option);
}

for (let minutes = 0; minutes < 24 * 60; minutes += 15) {
  addTimeOption(`${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`);
}

function renderUpdates(state) {
  if (!state) return;
  if (![...$("updateTime").options].some((option) => option.value === state.time)) addTimeOption(state.time);
  const status = state.status;
  const box = $("updateStatus");
  box.dataset.ok = status ? String(status.ok) : "";
  $("updateTitle").textContent = state.running ? "Checking for updates…" : status ? status.title : "Not checked yet";
  const parts = [status ? status.detail : `This is Voxa ${state.version}.`];
  parts.push(state.next ? `Next update: ${state.next}.` : "Daily updates are off.");
  $("updateDetail").textContent = parts.join(" ");
  if (document.activeElement !== $("updateTime")) $("updateTime").value = state.time;
  $("updateDaily").checked = state.enabled;
  $("updateTime").disabled = !state.enabled;
  $("updateNow").disabled = state.running;
  $("updateNow").textContent = state.running ? "Updating…" : "Update now";
  $("settingsDot").classList.toggle("hidden", !(status && status.ok === false));
  $("sideUpdate").classList.toggle("hidden", !state.available);
  $("sideUpdateTitle").textContent = state.running ? "Updating Voxa…" : "Update available";
  $("sideUpdateCopy").textContent = state.running
    ? "Voxa restarts by itself when it's done."
    : `Voxa ${state.available} is ready. You have ${state.version}.`;
  $("sideUpdateBtn").classList.toggle("hidden", Boolean(state.running));
}

$("updateDaily").addEventListener("change", async (event) => {
  event.stopPropagation();
  renderUpdates(await window.voxa.setUpdates({ enabled: event.target.checked }));
});
$("updateTime").addEventListener("change", async (event) => {
  event.stopPropagation();
  if (!event.target.value) return;
  renderUpdates(await window.voxa.setUpdates({ time: event.target.value }));
});
$("updateNow").addEventListener("click", async () => {
  renderUpdates(await window.voxa.runUpdate());
});
$("sideUpdateBtn").addEventListener("click", async () => {
  renderUpdates(await window.voxa.runUpdate());
});
window.voxa.onUpdates(renderUpdates);

async function refreshPermissions() {
  const perms = await window.voxa.getPermissions();
  const micOk = perms.microphone === "granted";
  $("micStatus").textContent = micOk ? "Allowed" : `Not allowed (${perms.microphone})`;
  $("micStatus").className = `row-sub ${micOk ? "" : "warn-text"}`;
  $("askMic").classList.toggle("hidden", micOk);
  $("accessStatus").textContent = perms.accessibility ? "Allowed" : "Needed to insert text into other apps.";
  $("accessStatus").className = `row-sub ${perms.accessibility ? "" : "warn-text"}`;
  $("askAccess").classList.toggle("hidden", perms.accessibility);
  const ok = permissionStates(perms);
  const count = Object.values(ok).filter((value) => !value).length;
  $("permLine").textContent = count ? `${count} permission${count > 1 ? "s" : ""} needed` : "Ready";
}

/* ---------- First-run setup ---------- */

const setup = $("setup");
let setupTimer = 0;

function permissionStates(perms) {
  return {
    microphone: perms.microphone === "granted",
    speech: perms.speech === "authorized",
    accessibility: Boolean(perms.accessibility) && perms.automation !== "denied",
    keyboard: perms.keyboard === "granted",
  };
}

async function refreshSetup() {
  const perms = await window.voxa.getPermissions();
  const ok = permissionStates(perms);
  setup.querySelectorAll("[data-perm]").forEach((row) => {
    const key = row.dataset.perm;
    row.dataset.ok = String(ok[key]);
    row.querySelector(".perm-state").textContent = ok[key] ? "Allowed" : "Needed";
  });
  const micBtn = setup.querySelector('[data-action="microphone"]');
  micBtn.textContent = perms.microphone === "denied" ? "Open Settings" : "Allow";
  const speechBtn = setup.querySelector('[data-action="speech"]');
  speechBtn.textContent = perms.speech === "denied" || perms.speech === "restricted" ? "Open Settings" : "Allow";
  $("accessHint").textContent =
    perms.accessibility && perms.automation === "denied"
      ? "Also allow Voxa to control System Events under Automation, so it can paste."
      : "Lets Voxa paste text where your cursor is. Turn on Voxa in the list that opens. If it is already on, remove it with − and click this button again.";
  const missing = Object.values(ok).filter((value) => !value).length;
  $("setupNote").textContent = missing
    ? `${missing} of 4 still needed. This list updates on its own after you switch a permission on in System Settings.`
    : "All set. Try a dictation below, then click Done.";
  $("setupDone").textContent = missing ? "Done" : "Start using Voxa";
  if (!missing && !practiceFocused) {
    practiceFocused = true;
    $("practice").focus();
  }
}

let practiceFocused = false;

async function openSetup() {
  renderKeys(setup.querySelector(".setup-keys"), labels.ptt);
  $("practice").placeholder = `Click here, hold ${labels.ptt}, say a sentence, then release.`;
  setup.classList.remove("hidden");
  practiceFocused = false;
  await refreshSetup();
  clearInterval(setupTimer);
  setupTimer = setInterval(refreshSetup, 1500);
}

function closeSetup() {
  clearInterval(setupTimer);
  setup.classList.add("hidden");
  refreshPermissions();
}

setup.querySelectorAll("[data-action]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const action = btn.dataset.action;
    const perms = await window.voxa.getPermissions();
    if (action === "microphone") {
      if (perms.microphone === "denied") await window.voxa.openPermissionSettings("microphone");
      else await window.voxa.requestMic();
    } else if (action === "speech") {
      if (perms.speech === "denied" || perms.speech === "restricted") await window.voxa.openPermissionSettings("speech");
      else await window.voxa.requestSpeech();
    } else if (action === "accessibility") {
      if (perms.accessibility && perms.automation === "denied") {
        await window.voxa.openPermissionSettings("automation");
      } else {
        await window.voxa.requestAccessibility();
        await window.voxa.openPermissionSettings("accessibility");
        window.voxa.requestAutomation();
      }
    } else if (action === "keyboard") {
      await window.voxa.openPermissionSettings("keyboard");
    }
    refreshSetup();
  });
});

$("setupSkip").addEventListener("click", closeSetup);
$("setupDone").addEventListener("click", async () => {
  await window.voxa.finishSetup();
  closeSetup();
});
$("openSetup").addEventListener("click", openSetup);

/* ---------- Wiring ---------- */

$("homeSearch").addEventListener("input", renderHome);
$("dictSearch").addEventListener("input", renderDictionary);
$("snipSearch").addEventListener("input", renderSnippets);
$("clearHistory").addEventListener("click", async () => {
  if (!confirm("Clear all dictation history? This cannot be undone.")) return;
  history = await window.voxa.clearHistory();
  renderHome();
});
$("dictForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(event.target);
  const term = String(data.get("term") || "").trim();
  if (!term) return;
  dictionary = await window.voxa.addDictionary({ term, hint: String(data.get("hint") || "").trim() });
  event.target.reset();
  renderDictionary();
});
$("snipForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(event.target);
  const trigger = String(data.get("trigger") || "").trim();
  const expansion = String(data.get("expansion") || "").trim();
  if (!trigger || !expansion) return;
  snippets = await window.voxa.addSnippet({ trigger, expansion, enabled: true });
  event.target.reset();
  renderSnippets();
});
settingsForm.addEventListener("change", queueSave);
settingsForm.addEventListener("submit", (event) => event.preventDefault());
$("askMic").addEventListener("click", async () => {
  await window.voxa.requestMic();
  refreshPermissions();
});
$("askAccess").addEventListener("click", async () => {
  await window.voxa.requestAccessibility();
  refreshPermissions();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !sheet.classList.contains("hidden")) closeSheet();
});

window.voxa.onHistory(applyIncomingHistory);
window.voxa.onResult(applyIncomingHistory);
window.voxa.onState((state) => {
  applyTheme(state.theme, state.systemDark);
  if (state.shortcutLabel && state.shortcutLabel !== labels.ptt) applyLabels({ ptt: state.shortcutLabel });
  if (state.state && state.state !== "hidden") setLiveStatus(state.state);
  if (state.state === "hidden" || state.state === "error") setLiveStatus("idle");
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  window.voxa.getHistory().then(applyHistory);
  refreshPermissions();
});
window.addEventListener("focus", refreshPermissions);
setInterval(() => {
  window.voxa.getHistory().then((items) => {
    if (!Array.isArray(items)) return;
    if (items.length !== history.length || items[0]?.id !== history[0]?.id) applyHistory(items);
  });
}, 2000);

async function boot() {
  await fillSettings();
  renderUpdates(await window.voxa.getUpdates());
  history = await window.voxa.getHistory();
  newestSeenId = history[0]?.id || "";
  renderHome();
  renderDictionary();
  renderSnippets();
  refreshPermissions();
  const status = await window.voxa.getSetupStatus();
  if (status.needed) openSetup();
}

boot();
