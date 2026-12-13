const bar = document.getElementById("bar");
const title = document.getElementById("title");
const kbd = document.getElementById("kbd");
const wave = document.getElementById("wave");
const timer = document.getElementById("timer");

for (let i = 0; i < 4; i += 1) wave.appendChild(document.createElement("i"));
const bars = [...wave.children];
const BAR_SHAPE = [0.55, 1, 0.8, 0.45];

let recState = "idle";
let pendingStop = false;
let mediaStream = null;
let mediaRecorder = null;
let analyser = null;
let audioContext = null;
let chunks = [];
let raf = 0;
let turnId = 0;
let captureGen = 0;
let cancelled = false;
let startedAt = 0;
let clock = 0;
let lastPreview = "";
let shortcutLabel = "⌥";

function setBars(level) {
  bars.forEach((el, index) => {
    el.style.height = `${Math.round(3 + level * 9 * BAR_SHAPE[index])}px`;
  });
}

function stopMeters() {
  cancelAnimationFrame(raf);
  raf = 0;
  if (audioContext) {
    audioContext.close().catch(() => {});
    audioContext = null;
  }
  analyser = null;
}

function watchLevels(stream) {
  audioContext = new AudioContext();
  const source = audioContext.createMediaStreamSource(stream);
  analyser = audioContext.createAnalyser();
  analyser.fftSize = 256;
  source.connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const loop = () => {
    if (!analyser) return;
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    setBars(Math.min(1, Math.sqrt(sum / data.length) * 8));
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
}

function downsample(input, fromRate, toRate) {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const length = Math.round(input.length / ratio);
  const output = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const start = Math.round(i * ratio);
    const end = Math.max(start + 1, Math.round((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end && j < input.length; j += 1) {
      sum += input[j];
      count += 1;
    }
    output[i] = count ? sum / count : 0;
  }
  return output;
}

function encodeWav(float32, sampleRate) {
  const buffer = new ArrayBuffer(44 + float32.length * 2);
  const view = new DataView(buffer);
  const write = (offset, string) => {
    for (let i = 0; i < string.length; i += 1) view.setUint8(offset + i, string.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + float32.length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, float32.length * 2, true);
  let offset = 44;
  for (let i = 0; i < float32.length; i += 1, offset += 2) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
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

function stopTracks() {
  if (mediaStream) mediaStream.getTracks().forEach((track) => track.stop());
  mediaStream = null;
}

function abortCapture() {
  captureGen += 1;
  cancelled = true;
  pendingStop = false;
  stopClock();
  stopMeters();
  try {
    if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
  } catch {
    /* already stopped */
  }
  mediaRecorder = null;
  stopTracks();
  chunks = [];
  recState = "idle";
  setBars(0.2);
}

async function startCapture(deviceId) {
  const gen = (captureGen += 1);
  cancelled = false;
  chunks = [];
  const audio = deviceId
    ? { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true }
    : { echoCancellation: true, noiseSuppression: true };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio });
  } catch (error) {
    if (gen !== captureGen || cancelled) return;
    const denied = /denied|not allowed|permission/i.test(error.message || "");
    window.voxa.fail(denied ? "Microphone permission needed" : "Microphone unavailable.");
    return;
  }
  if (gen !== captureGen || cancelled || recState !== "listening") {
    stream.getTracks().forEach((track) => track.stop());
    return;
  }
  mediaStream = stream;
  watchLevels(stream);
  startClock();
  mediaRecorder = new MediaRecorder(stream);
  mediaRecorder.ondataavailable = (event) => {
    if (event.data && event.data.size) chunks.push(event.data);
  };
  mediaRecorder.start(80);
  if (pendingStop || recState !== "listening") stopCapture();
}

async function stopCapture() {
  if (cancelled || recState === "stopping") return;
  recState = "stopping";
  pendingStop = false;
  const elapsed = Date.now() - startedAt;
  const thisTurn = turnId;
  const gen = captureGen;
  stopClock();
  stopMeters();
  const recorder = mediaRecorder;
  mediaRecorder = null;
  if (!recorder) {
    captureGen += 1;
    cancelled = true;
    stopTracks();
    window.voxa.fail("No speech detected.");
    return;
  }
  await new Promise((resolve) => {
    if (recorder.state === "inactive") return resolve();
    recorder.onstop = resolve;
    try {
      recorder.stop();
    } catch {
      resolve();
    }
  });
  stopTracks();
  if (cancelled || gen !== captureGen || thisTurn !== turnId) return;
  const blob = new Blob(chunks, { type: chunks[0]?.type || "audio/webm" });
  chunks = [];
  if (blob.size < 200) {
    window.voxa.fail("No speech detected.");
    return;
  }
  try {
    const ctx = new AudioContext();
    const audioBuf = await ctx.decodeAudioData(await blob.arrayBuffer());
    await ctx.close();
    const pcm = downsample(audioBuf.getChannelData(0), audioBuf.sampleRate, 16000);
    const wav = encodeWav(pcm, 16000);
    if (cancelled || thisTurn !== turnId) return;
    await window.voxa.completeAudio({
      mime: "audio/wav",
      base64: toBase64(wav),
      turnId: thisTurn,
      durationMs: elapsed,
    });
  } catch (error) {
    if (cancelled || thisTurn !== turnId) return;
    window.voxa.fail(error.message || "Could not process the recording.");
  }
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

  if (payload.turnId && payload.turnId !== turnId) {
    if (next === "listening") abortCapture();
    turnId = payload.turnId;
  } else if (payload.turnId) {
    turnId = payload.turnId;
  }

  paint(next, payload);
  if (next === "hidden" || next === "arming") return;

  if (next === "listening") {
    pendingStop = false;
    if (recState !== "listening") {
      recState = "listening";
      startCapture(payload.microphoneId);
    }
    return;
  }

  if (next === "stopping" || next === "transcribing") {
    if (recState === "listening") stopCapture();
    else if (recState === "idle") pendingStop = true;
    else recState = next === "stopping" ? "stopping" : "transcribing";
    return;
  }

  if (next === "idle" || next === "done" || next === "error") {
    if (recState === "listening" || recState === "stopping") {
      if (next === "done") {
        stopClock();
        stopMeters();
        stopTracks();
      } else abortCapture();
    }
    recState = next === "error" ? "idle" : next;
    cancelled = recState === "idle";
    setBars(0.2);
  }
}

window.voxa.onState(applyState);
window.voxa.getState().then(applyState);
setBars(0.2);
