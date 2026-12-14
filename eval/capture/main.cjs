// Acoustic end-to-end capture test: plays eval clips through the speakers and records them
// through the microphone with the old and new capture code, timed like a real push-to-talk.
//
//   npx electron eval/capture/main.cjs [--clips short-1,conv-1] [--configs old,new-raw]
//
// Timeline per trial (ms after playback starts; speech starts ~300 ms in):
//   key down 100 · pre-roll mic opens 220 (new only) · listening 600 · release at end of
//   speech + 80 · capture stops at release + 40 (old) or release + 40 + tail (new)
const { app, BrowserWindow, systemPreferences, session } = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const { parseWav } = require("../wav.cjs");

const root = path.join(__dirname, "..");
const corpus = JSON.parse(fs.readFileSync(path.join(root, "corpus.json"), "utf8"));
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const DEFAULT_CLIPS = "short-1,short-2,short-3,conv-1,conv-2,fast-1,slow-1,pause-2,tech-2,num-1";
const clips = opt("--clips", DEFAULT_CLIPS).split(",");
const configs = opt("--configs", "old,new-raw,new-proc").split(",");
const outDir = path.join(root, "results", opt("--out", "capture"));

// --keydown 100: key pressed 200 ms before speech (eager speaker).
// --keydown -500: key pressed 800 ms before speech, so speech starts after "listening".
const KEY_DOWN = Number(opt("--keydown", 100));
const PREROLL_DELAY = 120;
const HOLD = 500;
// Negative values release the key before the final word has finished.
const RELEASE_AFTER_SPEECH = Number(opt("--release", 80));
const PTT_RELEASE = 40;
const TAIL = 350;

const sleepUntil = (t0, at) => new Promise((resolve) => setTimeout(resolve, Math.max(0, t0 + at - Date.now())));

async function trial(win, clipId, config) {
  const file = path.join(root, "audio", `${clipId}.wav`);
  const { samples, sampleRate } = parseWav(fs.readFileSync(file));
  const clipMs = (samples.length / sampleRate) * 1000;
  const release = clipMs - 400 + RELEASE_AFTER_SPEECH;
  const js = (code) => win.webContents.executeJavaScript(code, true);

  // A negative key-down time means the key goes down before playback starts.
  const lead = Math.max(0, -KEY_DOWN);
  const t0 = Date.now() + lead;
  await sleepUntil(t0, Math.min(0, KEY_DOWN));
  const startPlayback = sleepUntil(t0, 0).then(() => spawn("afplay", [file]));
  const player = { on: (event, cb) => startPlayback.then((p) => p.on(event, cb)) };
  const played = new Promise((resolve) => player.on("exit", resolve));
  let result;
  if (config === "old") {
    await sleepUntil(t0, KEY_DOWN + HOLD);
    await js("h.legacyStart()");
    await sleepUntil(t0, release + PTT_RELEASE);
    result = await js("h.legacyStop()");
  } else {
    const processing =
      config === "new-proc"
        ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        : { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    await sleepUntil(t0, KEY_DOWN + PREROLL_DELAY);
    const opened = js(`h.newOpen(${JSON.stringify(processing)})`);
    await sleepUntil(t0, KEY_DOWN + HOLD);
    await opened;
    await js("h.newMark()");
    await sleepUntil(t0, release + PTT_RELEASE);
    result = await js(`h.newFinish(${TAIL})`);
  }
  await played;
  if (!result) return null;
  const dir = path.join(outDir, config);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${clipId}.wav`), Buffer.from(result.base64, "base64"));
  return result.stats || {};
}

app.whenReady().then(async () => {
  console.log("microphone permission:", systemPreferences.getMediaAccessStatus("microphone"));
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(true));
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await win.loadFile(path.join(__dirname, "page.html"));
  const stats = {};
  for (const clipId of clips) {
    for (const config of configs) {
      const s = await trial(win, clipId, config);
      stats[`${config}/${clipId}`] = s;
      console.log(config.padEnd(9), clipId.padEnd(10), s ? JSON.stringify({ pre: s.preRollMs, total: s.totalMs, peak: s.peakDb, rms: s.rmsDb }) : "no audio");
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  fs.writeFileSync(path.join(outDir, "stats.json"), JSON.stringify(stats, null, 2));
  app.quit();
});
