// Drives the real renderer/overlay.html with the state messages main.cjs sends, while a clip
// plays through the speakers, and checks what the overlay delivers.
//
//   npx electron eval/capture/overlay-test.cjs
const { app, BrowserWindow, ipcMain, session } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn, execFileSync } = require("child_process");
const { wer } = require("../metrics.cjs");

const root = path.join(__dirname, "..", "..");
const corpus = JSON.parse(fs.readFileSync(path.join(root, "eval", "corpus.json"), "utf8"));
const helper = path.join(root, "native", "VoxaTranscribe.app", "Contents", "MacOS", "voxa-transcribe");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let deliveries = [];
let failures = [];
ipcMain.handle("test:audio", (_e, payload) => {
  deliveries.push(payload);
  return true;
});
ipcMain.handle("test:fail", (_e, message) => {
  failures.push(message);
  return false;
});

function transcribe(base64) {
  const wav = path.join(os.tmpdir(), "voxa-overlay-test.wav");
  const out = `${wav}.txt`;
  fs.writeFileSync(wav, Buffer.from(base64, "base64"));
  fs.rmSync(out, { force: true });
  try {
    execFileSync(helper, [wav, "en-US", out, "/dev/null"], { timeout: 60000, stdio: "ignore" });
  } catch {
    /* error text is in the output file */
  }
  return fs.existsSync(out) ? fs.readFileSync(out, "utf8").trim() : "";
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(true));
  session.defaultSession.setPermissionCheckHandler(() => true);
  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(__dirname, "overlay-preload.cjs"), contextIsolation: true, backgroundThrottling: false },
  });
  await win.loadFile(path.join(root, "renderer", "overlay.html"));
  const send = (payload) => win.webContents.send("test:state", { microphoneId: "", ...payload });
  const peek = (expr) => win.webContents.executeJavaScript(expr, true);
  let turn = 1000;

  async function pushToTalk(clipId, { speakAtMs = 150 } = {}) {
    const file = path.join(root, "eval", "audio", `${clipId}.wav`);
    const clipMs = Number(execFileSync("afinfo", [file]).toString().match(/estimated duration: ([\d.]+)/)[1]) * 1000;
    deliveries = [];
    failures = [];
    turn += 1;
    const t0 = Date.now();
    send({ state: "arming", holdMs: 500, turnId: turn - 1 });
    // Playback starts so that speech (300 ms into the file) begins `speakAtMs` after key down.
    await sleep(Math.max(0, speakAtMs - 300));
    const player = spawn("afplay", [file]);
    const playedAt = Date.now() - t0;
    await sleep(Math.max(0, 500 - (Date.now() - t0)));
    send({ state: "listening", turnId: turn });
    await sleep(Math.max(0, playedAt + clipMs - 400 + 40 - (Date.now() - t0)));
    send({ state: "transcribing", turnId: turn });
    await new Promise((resolve) => player.on("exit", resolve));
    for (let i = 0; i < 40 && !deliveries.length && !failures.length; i += 1) await sleep(100);
    return deliveries[0];
  }

  // 1. Normal push-to-talk with speech starting before the hold threshold.
  {
    const clip = "short-1";
    const got = await pushToTalk(clip);
    const hyp = got ? transcribe(got.base64) : "";
    const ref = corpus.clips.find((c) => c.id === clip).reference;
    const w = wer(ref, hyp);
    check("push-to-talk delivers one take", deliveries.length === 1 && failures.length === 0, `deliveries ${deliveries.length}, failures ${failures.length}`);
    check("pre-roll captured before listening", got && got.capture.preRollMs >= 200, got ? `pre-roll ${got.capture.preRollMs} ms, tail ${got.capture.tailMs} ms, rate ${got.capture.inputRate}` : "");
    check("first and last word present", w.firstWordOk && w.lastWordOk, `"${hyp}" (WER ${(w.wer * 100).toFixed(1)}%)`);
    check("microphone released after take", (await peek("capture === null && recState")) === "idle");
  }

  // 2. Hold released before the threshold: nothing delivered, microphone closed.
  {
    deliveries = [];
    failures = [];
    send({ state: "arming", holdMs: 500, turnId: turn });
    await sleep(300);
    const openedDuringHold = await peek("recState");
    send({ state: "hidden" });
    await sleep(600);
    check("cancelled hold opened pre-roll", openedDuringHold === "prerolling", `state during hold: ${openedDuringHold}`);
    check("cancelled hold delivers nothing", deliveries.length === 0 && failures.length === 0);
    check("cancelled hold closes microphone", (await peek("capture === null && recState")) === "idle");
  }

  // 3. ⌥ tap shorter than the pre-roll delay never opens the microphone.
  {
    send({ state: "arming", holdMs: 500, turnId: turn });
    await sleep(60);
    send({ state: "hidden" });
    await sleep(300);
    check("quick tap never opens microphone", (await peek("capture === null && recState")) === "idle");
  }

  // 4. Hands-free: listening without an arming phase.
  {
    const clip = "short-3";
    const file = path.join(root, "eval", "audio", `${clip}.wav`);
    deliveries = [];
    failures = [];
    turn += 1;
    send({ state: "listening", turnId: turn });
    await sleep(400);
    const player = spawn("afplay", [file]);
    await new Promise((resolve) => player.on("exit", resolve));
    send({ state: "transcribing", turnId: turn });
    for (let i = 0; i < 40 && !deliveries.length; i += 1) await sleep(100);
    const hyp = deliveries[0] ? transcribe(deliveries[0].base64) : "";
    const w = wer(corpus.clips.find((c) => c.id === clip).reference, hyp);
    check("hands-free delivers full sentence", deliveries.length === 1 && w.errors === 0, `"${hyp}"`);
  }

  // 5. Too-short take cancelled by main (MIN_LISTEN_MS): listening then hidden.
  {
    deliveries = [];
    failures = [];
    turn += 1;
    send({ state: "arming", holdMs: 500, turnId: turn - 1 });
    await sleep(500);
    send({ state: "listening", turnId: turn });
    await sleep(100);
    send({ state: "hidden" });
    await sleep(700);
    check("cancelled short take delivers nothing", deliveries.length === 0 && failures.length === 0);
    check("cancelled short take closes microphone", (await peek("capture === null && recState")) === "idle");
  }

  // 6. A second take right after the first works and is independent.
  {
    const got = await pushToTalk("short-2");
    const hyp = got ? transcribe(got.base64) : "";
    const w = wer(corpus.clips.find((c) => c.id === "short-2").reference, hyp);
    check("back-to-back take is complete", deliveries.length === 1 && w.firstWordOk && w.lastWordOk, `"${hyp}"`);
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  app.exit(failed ? 1 : 0);
});
