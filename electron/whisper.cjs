const path = require("path");
const fs = require("fs");
const os = require("os");
const { execFile } = require("child_process");
const { promisify } = require("util");

const electron = require("electron");

const execFileAsync = promisify(execFile);
// Outside Electron (plain `node` test scripts) require("electron") is just a path string.
const isPackaged = Boolean(electron && electron.app && electron.app.isPackaged);
const nativeDir = isPackaged ? path.join(process.resourcesPath, "native") : path.join(__dirname, "..", "native");
const appBundle = path.join(nativeDir, "VoxaTranscribe.app");
const bin = path.join(appBundle, "Contents", "MacOS", "voxa-transcribe");

let status = "ready";
let statusError = "";
// "speech" (macOS 26+ SpeechTranscriber) or "legacy" (SFSpeechRecognizer), as reported by
// `voxa-transcribe --prepare`, which also installs the on-device model if it is missing.
let preparedEngine = "";

function getStatus() {
  return { status, error: statusError, engine: preparedEngine };
}

function expectedEngine() {
  if (preparedEngine) return preparedEngine;
  return Number(os.release().split(".")[0]) >= 25 ? "speech" : "legacy";
}

function warmup() {
  status = fs.existsSync(bin) ? "ready" : "error";
  if (status === "error") {
    statusError = "Missing Voxa Transcribe helper.";
    return Promise.resolve();
  }
  execFileAsync(bin, ["--prepare"], { timeout: 10 * 60 * 1000 })
    .then(({ stdout }) => {
      preparedEngine = stdout.trim() === "speech" ? "speech" : "legacy";
    })
    .catch(() => {
      preparedEngine = "legacy";
    });
  return Promise.resolve();
}

function friendlySpawnError(error) {
  const details = String(error.stderr || error.message || error).trim();
  if (
    error.code === 134 ||
    error.signal === "SIGABRT" ||
    /privacy-sensitive|usage description|NSSpeechRecognition/i.test(details)
  ) {
    return "Enable Speech Recognition for Voxa Transcribe in System Settings → Privacy & Security → Speech Recognition.";
  }
  if (/dictation/i.test(details) || /siri/i.test(details)) {
    return "Turn on Dictation in System Settings → Keyboard → Dictation and set the language to English (US).";
  }
  if (/speech recognition/i.test(details) || /not authorized/i.test(details) || /denied/i.test(details)) {
    return "Click Allow on Speech Recognition, or enable Voxa Transcribe in System Settings → Privacy & Security → Speech Recognition.";
  }
  if (/-10825|LSOpenURLsWithCompletionHandler/i.test(details)) {
    return "Speech helper could not start. Restart Voxa from the voxa folder.";
  }
  return details || "Transcription failed.";
}

function readResult(outPath) {
  if (!fs.existsSync(outPath)) {
    throw new Error("I didn't catch that. Speak a little longer, then pause.");
  }
  const text = fs.readFileSync(outPath, "utf8").trim();
  if (text.startsWith("ERROR:")) {
    const message = text.replace(/^ERROR:\s*/, "");
    if (/no speech/i.test(message)) {
      throw new Error("I didn't catch that. Speak a little longer, then pause.");
    }
    throw new Error(message);
  }
  if (!text) {
    throw new Error("I didn't catch that. Speak a little longer, then pause.");
  }
  return text;
}

// The legacy recognizer slows down more than linearly on long audio (measured: 90 s of
// speech in 8 s, 265 s in 68 s), so for it long takes are cut at pauses into ~40 s pieces.
// SpeechTranscriber does not need this (149 s of speech in 1.6 s) and gets the whole take.
const SEGMENT_TARGET_S = 40;
const SEGMENT_MAX_S = 50;
const SEARCH_BACK_S = 10;
const SEARCH_AHEAD_S = 4;

function helperTimeoutMs(seconds) {
  return Math.max(45000, Math.round(20000 + seconds * 1500));
}

async function runHelper(args, env, timeout) {
  try {
    await execFileAsync(bin, args, { timeout, env });
    return;
  } catch (error) {
    if (fs.existsSync(args[2])) return;
    throw error;
  }
}

function parseWav(buffer) {
  if (buffer.length < 44 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }
  let offset = 12;
  let format = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      format = {
        audioFormat: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        bits: buffer.readUInt16LE(body + 14),
      };
    } else if (id === "data" && format) {
      if (format.audioFormat !== 1 || format.channels !== 1 || format.bits !== 16) return null;
      const end = Math.min(buffer.length, body + size);
      const samples = new Int16Array(buffer.buffer.slice(buffer.byteOffset + body, buffer.byteOffset + end - ((end - body) % 2)));
      return { sampleRate: format.sampleRate, samples };
    }
    offset = body + size + (size % 2);
  }
  return null;
}

function encodeWav(samples, sampleRate) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + samples.length * 2, 4);
  out.write("WAVE", 8, "ascii");
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(samples.length * 2, 40);
  Buffer.from(samples.buffer, samples.byteOffset, samples.length * 2).copy(out, 44);
  return out;
}

// Cut points sit in the quietest 300 ms near each ~40 s mark, so words are not split.
function splitAtPauses(samples, sampleRate) {
  const total = samples.length;
  if (total <= SEGMENT_MAX_S * sampleRate) return [[0, total]];
  const frame = Math.round(sampleRate * 0.02);
  const energy = new Float64Array(Math.ceil(total / frame));
  for (let f = 0; f < energy.length; f += 1) {
    let sum = 0;
    const end = Math.min(total, (f + 1) * frame);
    for (let i = f * frame; i < end; i += 1) sum += samples[i] * samples[i];
    energy[f] = sum;
  }
  const win = 15;
  const segments = [];
  let start = 0;
  while (total - start > SEGMENT_MAX_S * sampleRate) {
    const target = start + SEGMENT_TARGET_S * sampleRate;
    const fromF = Math.floor((target - SEARCH_BACK_S * sampleRate) / frame);
    const toF = Math.min(energy.length - win, Math.floor((target + SEARCH_AHEAD_S * sampleRate) / frame));
    let best = Math.floor(target / frame);
    let bestSum = Infinity;
    for (let f = fromF; f <= toF; f += 1) {
      let sum = 0;
      for (let k = 0; k < win; k += 1) sum += energy[f + k];
      if (sum < bestSum) {
        bestSum = sum;
        best = f + Math.floor(win / 2);
      }
    }
    const cut = Math.min(total, best * frame);
    segments.push([start, cut]);
    start = cut;
  }
  segments.push([start, total]);
  return segments;
}

function isNoSpeech(error) {
  return /didn't catch that|no speech/i.test(String(error && error.message));
}

function readMeta(outPath) {
  try {
    return JSON.parse(fs.readFileSync(`${outPath}.meta`, "utf8"));
  } catch {
    return {};
  }
}

async function transcribeFile(buffer, seconds, ctxPath, env, tag, diag) {
  const wavPath = path.join(os.tmpdir(), `voxa-${process.pid}-${Date.now()}-${tag}.wav`);
  const outPath = `${wavPath}.txt`;
  fs.writeFileSync(wavPath, buffer, { mode: 0o600 });
  const started = Date.now();
  try {
    await runHelper([wavPath, "en-US", outPath, ctxPath], env, helperTimeoutMs(seconds));
    return readResult(outPath);
  } catch (error) {
    if (isNoSpeech(error)) throw error;
    const wrapped = new Error(friendlySpawnError(error));
    wrapped.timedOut = Boolean(error.killed || error.signal === "SIGTERM");
    throw wrapped;
  } finally {
    const meta = readMeta(outPath);
    diag.helperMs += Date.now() - started;
    diag.engine = meta.engine || diag.engine;
    if (meta.fallback) diag.fallback = meta.fallback;
    if (meta.error) diag.helperError = meta.error;
    fs.unlink(wavPath, () => {});
    fs.unlink(outPath, () => {});
    fs.unlink(`${outPath}.meta`, () => {});
  }
}

// Returns the transcript and diagnostics; `diag` never contains audio or transcript text.
async function transcribeWav(buffer, context = []) {
  const diag = { engine: "", fallback: "", helperError: "", helperMs: 0, segments: 1 };
  const text = await transcribeWavInner(buffer, context, diag).catch((error) => {
    error.diag = diag;
    throw error;
  });
  return { text, diag };
}

async function transcribeWavInner(buffer, context, diag) {
  if (!fs.existsSync(bin)) {
    throw new Error("Speech helper is missing. Restart Voxa from the voxa folder.");
  }
  const ctxPath = path.join(os.tmpdir(), `voxa-${process.pid}-${Date.now()}.ctx`);
  fs.writeFileSync(ctxPath, (context || []).join("\n"));
  const env = {
    ...process.env,
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    AppleLanguages: "(en-US)",
    AppleLocale: "en_US",
  };
  try {
    const wav = parseWav(buffer);
    if (!wav) return await transcribeFile(buffer, buffer.length / 32000, ctxPath, env, "all", diag);
    const segments = expectedEngine() === "speech" ? [[0, wav.samples.length]] : splitAtPauses(wav.samples, wav.sampleRate);
    diag.segments = segments.length;
    if (segments.length === 1) {
      return await transcribeFile(buffer, wav.samples.length / wav.sampleRate, ctxPath, env, "all", diag);
    }
    const parts = [];
    for (let i = 0; i < segments.length; i += 1) {
      const [from, to] = segments[i];
      const piece = wav.samples.subarray(from, to);
      try {
        parts.push(await transcribeFile(encodeWav(piece, wav.sampleRate), piece.length / wav.sampleRate, ctxPath, env, `p${i}`, diag));
      } catch (error) {
        if (!isNoSpeech(error)) throw error;
      }
    }
    if (!parts.length) throw new Error("I didn't catch that. Speak a little longer, then pause.");
    return parts.join(" ");
  } finally {
    fs.unlink(ctxPath, () => {});
  }
}

// Speech Recognition permission belongs to the helper (it disclaims Voxa as its
// responsible process), so only the helper can report or request it.
let speechAuthorized = false;

async function speechAuth(request) {
  if (speechAuthorized) return "authorized";
  if (!fs.existsSync(bin)) return "missing";
  try {
    const { stdout } = await execFileAsync(bin, [request ? "--request-auth" : "--auth-status"], {
      timeout: request ? 120000 : 10000,
    });
    const status = stdout.trim() || "unknown";
    speechAuthorized = status === "authorized";
    return status;
  } catch {
    return "unknown";
  }
}

module.exports = { transcribeWav, warmup, getStatus, splitAtPauses, parseWav, speechAuth };
