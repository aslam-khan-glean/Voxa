const bar = document.getElementById("bar");
const title = document.getElementById("title");
const kbd = document.getElementById("kbd");
const wave = document.getElementById("wave");
const timer = document.getElementById("timer");

for (let i = 0; i < 4; i += 1) wave.appendChild(document.createElement("i"));
const bars = [...wave.children];
const BAR_SHAPE = [0.55, 1, 0.8, 0.45];

// The microphone opens this long into a push-to-talk hold, so a quick ⌥ tap or ⌥+key
// shortcut (which cancels the hold) usually never touches it, while speech that starts
// before the hold threshold is still captured.
const PREROLL_DELAY_MS = 120;
const PREROLL_GIVE_UP_MS = 2500;

// idle → (arming → prerolling) → listening → stopping → idle
let recState = "idle";
let pendingStop = false;
let capture = null;
let captureGen = 0;
let prerollTimer = 0;
let prerollGiveUp = 0;
let turnId = 0;
let startedAt = 0;
let clock = 0;
let lastPreview = "";
let shortcutLabel = "⌥";
let level = 0;

function setBars(value) {
  bars.forEach((el, index) => {
    el.style.height = `${Math.round(3 + value * 9 * BAR_SHAPE[index])}px`;
  });
}

function onLevel(rms) {
  level = Math.min(1, rms * 8);
  if (recState === "listening") setBars(level);
}

function toBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x2000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x2000));
  }
  return btoa(binary);
}

function formatClock(ms) {
  const sec = Math.floor(ms / 1000);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

function startClock() {
  startedAt = Date.now();
  timer.textContent = "0:00";
  clearInterval(clock);
  clock = setInterval(() => {
    timer.textContent = formatClock(Date.now() - startedAt);
  }, 250);
}

function stopClock() {
  clearInterval(clock);
  clock = 0;
}

function clearPrerollTimers() {
  clearTimeout(prerollTimer);
  clearTimeout(prerollGiveUp);
  prerollTimer = 0;
  prerollGiveUp = 0;
}

function abortCapture() {
  captureGen += 1;
  clearPrerollTimers();
  pendingStop = false;
  stopClock();
  if (capture) capture.abort();
  capture = null;
  recState = "idle";
  setBars(0.2);
}

function openCapture(deviceId) {
  const gen = captureGen;
  const cap = new VoxaCapture({ onLevel });
  capture = cap;
  cap.open(deviceId).catch((error) => {
    if (gen !== captureGen || capture !== cap) return;
    const wasListening = recState === "listening" || recState === "stopping";
    abortCapture();
    // A failed pre-roll stays silent; "listening" opens the microphone again and reports.
    if (!wasListening) return;
    const denied = /denied|not allowed|permission/i.test(`${error.name} ${error.message}`);
    window.voxa.fail(denied ? "Microphone permission needed" : "Microphone unavailable.");
  });
  return cap;
}

function beginPreroll(payload) {
  if (recState !== "idle") return;
  recState = "arming";
  clearPrerollTimers();
  prerollTimer = setTimeout(() => {
    prerollTimer = 0;
    if (recState !== "arming") return;
    recState = "prerolling";
    openCapture(payload.microphoneId);
  }, PREROLL_DELAY_MS);
  // Safety net: a hold that never turns into "listening" must not leave the mic open.
  prerollGiveUp = setTimeout(() => {
    if (recState === "arming" || recState === "prerolling") abortCapture();
  }, (payload.holdMs || 500) + PREROLL_GIVE_UP_MS);
}

function beginListening(payload) {
  clearPrerollTimers();
  if (recState !== "prerolling" || !capture) {
    abortCapture();
    openCapture(payload.microphoneId);
  }
  recState = "listening";
  capture.markStart();
  startClock();
  if (pendingStop) stopCapture();
}

async function stopCapture() {
  if (recState !== "listening") return;
  recState = "stopping";
  pendingStop = false;
  const elapsed = Date.now() - startedAt;
  const thisTurn = turnId;
  const gen = captureGen;
  const cap = capture;
  stopClock();
  setBars(0.2);
  if (!cap) {
    window.voxa.fail("No speech detected.");
    return;
  }
  let take = null;
  try {
    take = await cap.finish();
  } catch (error) {
    if (gen !== captureGen || thisTurn !== turnId) return;
    capture = null;
    recState = "idle";
    window.voxa.fail(error.message || "Could not process the recording.");
    return;
  }
  if (gen !== captureGen || thisTurn !== turnId) return;
  capture = null;
  recState = "idle";
  if (!take) {
    window.voxa.fail("No speech detected.");
    return;
  }
  await window.voxa.completeAudio({
    mime: "audio/wav",
    base64: toBase64(take.wav),
    turnId: thisTurn,
    durationMs: elapsed,
    capture: take.stats,
  });
}

const LABELS = {
  idle: "",
  listening: "Listening…",
  transcribing: "Transcribing…",
  done: "Inserted",
};

function setLabel(text) {
  if (title.textContent === text) return;
  title.textContent = text;
  title.style.animation = "none";
  void title.offsetWidth;
  title.style.animation = "";
}

function paint(state, payload = {}) {
  const visual = state === "stopping" ? "transcribing" : state;
  kbd.textContent = payload.shortcutLabel || shortcutLabel;
  if (visual === "hidden") {
    bar.dataset.state = "hidden";
    return;
  }
  if (visual === "arming") {
    bar.style.setProperty("--hold", `${payload.holdMs || 500}ms`);
    bar.dataset.state = "arming";
    return;
  }
  bar.dataset.state = visual;
  if (visual === "error") setLabel(payload.error || "Something went wrong");
  else if (visual === "done") setLabel(payload.label || LABELS.done);
  else setLabel(LABELS[visual] || LABELS.idle);
}

function applyState(payload) {
  const next = payload.state || "idle";
  shortcutLabel = payload.shortcutLabel || shortcutLabel;
  lastPreview = payload.preview || lastPreview;
  document.documentElement.dataset.theme = payload.resolvedTheme || "light";

  const newTurn = Boolean(payload.turnId && payload.turnId !== turnId);
  if (payload.turnId && next !== "arming") turnId = payload.turnId;

  paint(next, payload);

  if (next === "arming") {
    beginPreroll(payload);
    return;
  }

  if (next === "listening") {
    if (recState === "listening" && newTurn) abortCapture();
    if (recState !== "listening") beginListening(payload);
    return;
  }

  if (next === "stopping" || next === "transcribing") {
    if (recState === "listening") stopCapture();
    else if (recState === "arming" || recState === "prerolling") pendingStop = true;
    return;
  }

  if (next === "hidden" || next === "idle" || next === "done" || next === "error") {
    if (recState === "stopping") return;
    if (recState !== "idle") abortCapture();
    setBars(0.2);
  }
}

window.voxa.onState(applyState);
window.voxa.getState().then(applyState);
setBars(0.2);
VoxaCapture.warm();
