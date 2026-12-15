// Keeps the installed Voxa up to date with the newest GitHub release.
//
// The repository is public, so releases are read from GitHub's public API without any
// account or token. Downloaded copies install the release's .zip; copies built by
// scripts/install.sh rebuild their own checkout instead. Either way the new app is only
// installed if it is newer, signed by the same certificate as the running app, and Voxa is
// not dictating. The app is then swapped in place and relaunched in the background.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, spawn } = require("child_process");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const { promisify } = require("util");

const run = promisify(execFile);
const REPO = "aslam-khan-glean/Voxa";
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const DEFAULT_TIME = "09:00";
const BUSY_RETRY_MS = 60 * 1000;
// How often Voxa looks for a newer release to offer in the sidebar (no download).
const AVAILABLE_CHECK_MS = 3 * 60 * 60 * 1000;
const UPDATED_FLAG = "--voxa-updated";

function parseVersion(value) {
  return String(value || "")
    .replace(/^v/i, "")
    .split(".")
    .map((part) => parseInt(part, 10) || 0);
}

function isNewer(candidate, current) {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

function stamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function dayKey(date = new Date()) {
  return stamp(date).slice(0, 10);
}

function validTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || "")) ? value : DEFAULT_TIME;
}

class FriendlyError extends Error {}
class BusyError extends Error {}

async function latestRelease() {
  let response;
  try {
    response = await fetch(LATEST_URL, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Voxa-updater" },
      signal: AbortSignal.timeout(30 * 1000),
    });
  } catch {
    throw new FriendlyError("GitHub could not be reached. Check the internet connection.");
  }
  if (response.status === 403 || response.status === 429) {
    throw new FriendlyError("GitHub is limiting requests from this network right now. Try again in an hour.");
  }
  if (response.status === 404) throw new FriendlyError(`No public release of ${REPO} was found.`);
  if (!response.ok) throw new FriendlyError(`GitHub answered with an error (${response.status}).`);
  const release = await response.json();
  const zip = (release.assets || []).find((asset) => asset.name.endsWith(".zip"));
  return { tag: release.tag_name, zipUrl: zip ? zip.browser_download_url : "", zipName: zip ? zip.name : "" };
}

async function download(url, file) {
  const response = await fetch(url, { headers: { "User-Agent": "Voxa-updater" }, signal: AbortSignal.timeout(15 * 60 * 1000) });
  if (!response.ok || !response.body) throw new Error(`the download failed (${response.status})`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(file, { mode: 0o600 }));
}

function createUpdater({ app, store, isBusy, onStatus }) {
  let running = null;
  let busyTimer = null;

  const settings = () => ({
    enabled: store.get("updateDaily") !== false,
    time: validTime(store.get("updateTime")),
  });

  function setStatus(ok, title, detail) {
    const status = { ok, title, detail, at: Date.now() };
    store.set("updateStatus", status);
    onStatus(publicState());
    return status;
  }

  function nextRun() {
    const { enabled, time } = settings();
    if (!enabled) return "";
    const [h, m] = time.split(":").map(Number);
    const today = new Date();
    today.setHours(h, m, 0, 0);
    const label = `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
    if (store.get("updateLastDay") === dayKey()) return `tomorrow at ${label}`;
    return Date.now() >= today.getTime() ? "in a minute" : `today at ${label}`;
  }

  function available() {
    const tag = store.get("updateAvailable");
    return tag && isNewer(tag, app.getVersion()) ? String(tag).replace(/^v/, "") : "";
  }

  async function checkAvailable() {
    if (!app.isPackaged || running) return;
    try {
      const { tag } = await latestRelease();
      const before = available();
      store.set("updateAvailable", isNewer(tag, app.getVersion()) ? tag : "");
      if (available() !== before) onStatus(publicState());
    } catch {}
  }

  function publicState() {
    return {
      ...settings(),
      version: app.getVersion(),
      available: available(),
      status: store.get("updateStatus") || null,
      next: nextRun(),
      running: Boolean(running),
    };
  }

  const appBundle = () => path.resolve(path.dirname(process.execPath), "..", "..");

  async function designatedRequirement(bundle) {
    const { stdout, stderr } = await run("/usr/bin/codesign", ["-d", "-r-", bundle]);
    const line = `${stdout}\n${stderr}`.split("\n").find((l) => l.startsWith("designated => "));
    if (!line) throw new Error("could not read Voxa's code signature");
    return line.slice("designated => ".length).trim();
  }

  // Copies installed by scripts/install.sh carry the folder they were built from, and update
  // by rebuilding it; downloaded copies update from the release's .zip.
  function sourceInstall() {
    try {
      const info = JSON.parse(fs.readFileSync(path.join(process.resourcesPath, "source.json"), "utf8"));
      return info && info.dir ? info : null;
    } catch {
      return null;
    }
  }

  async function buildFromSource(source) {
    const script = path.join(source.dir, "scripts", "install.sh");
    if (!fs.existsSync(script)) throw new Error(`the Voxa folder ${source.dir} is missing, so Voxa can't rebuild itself. Run the install command again`);
    try {
      await run("/bin/bash", [script, "--build-only"], {
        cwd: source.dir,
        env: { ...process.env, PATH: source.path || "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" },
        timeout: 20 * 60 * 1000,
        maxBuffer: 8 * 1024 * 1024,
      });
    } catch (error) {
      const lines = `${error.stderr || ""}`.replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").filter(Boolean);
      const reason = (lines.pop() || error.message || "the build failed").replace(/^Voxa was not installed\.\s*/, "");
      throw new Error(`Voxa could not be rebuilt from ${source.dir}: ${reason.replace(/\.$/, "")}`);
    }
    return path.join(source.dir, "dist", "Voxa.app");
  }

  async function install({ tag, zipUrl }) {
    const source = sourceInstall();
    if (!source && !zipUrl) throw new Error(`release ${tag} has no .zip download`);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "voxa-update-"));
    const current = appBundle();
    const staged = path.join(path.dirname(current), ".Voxa-update.app");
    try {
      let fresh;
      if (source) {
        fresh = await buildFromSource(source);
      } else {
        const zip = path.join(work, "Voxa.zip");
        await download(zipUrl, zip);
        await run("/usr/bin/ditto", ["-x", "-k", zip, path.join(work, "unzipped")]);
        fresh = path.join(work, "unzipped", "Voxa.app");
      }
      if (!fs.existsSync(fresh)) throw new Error(`release ${tag} does not contain Voxa.app`);
      if (isBusy()) throw new BusyError();

      const freshVersion = (await run("/usr/bin/defaults", ["read", path.join(fresh, "Contents", "Info.plist"), "CFBundleShortVersionString"])).stdout.trim();
      if (!isNewer(freshVersion, app.getVersion())) throw new Error(`release ${tag} contains Voxa ${freshVersion}, which is not newer`);
      // Same certificate as the running app, so the download is genuine and macOS keeps
      // Voxa's permissions after the swap.
      const requirement = await designatedRequirement(current);
      await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", `-R=${requirement}`, fresh]).catch(() => {
        throw new Error(`release ${tag} is not signed with the same certificate as this Voxa`);
      });

      fs.accessSync(path.dirname(current), fs.constants.W_OK);
      fs.rmSync(staged, { recursive: true, force: true });
      await run("/usr/bin/ditto", [fresh, staged]);
      await run("/usr/bin/xattr", ["-dr", "com.apple.quarantine", staged]).catch(() => {});

      const script = path.join(os.tmpdir(), `voxa-swap-${Date.now()}.sh`);
      fs.writeFileSync(
        script,
        [
          "#!/bin/bash",
          'APP="$1"; STAGED="$2"; PID="$3"; WORK="$4"',
          'for _ in $(seq 1 150); do kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done',
          'OLD="$(dirname "$APP")/.Voxa-previous.app"',
          'rm -rf "$OLD"',
          'if mv "$APP" "$OLD"; then',
          '  if mv "$STAGED" "$APP"; then rm -rf "$OLD"; else mv "$OLD" "$APP"; fi',
          "fi",
          'rm -rf "$STAGED" "$WORK" "$0"',
          `open -g "$APP" --args ${UPDATED_FLAG}`,
          "",
        ].join("\n"),
        { mode: 0o700 }
      );
      store.set("updatePending", { from: app.getVersion(), to: freshVersion, at: Date.now() });
      setStatus(true, `Installing Voxa ${freshVersion}`, `${stamp()}: Voxa will restart in a moment.`);
      spawn("/bin/bash", [script, current, staged, String(process.pid), work], { detached: true, stdio: "ignore" }).unref();
      setTimeout(() => app.quit(), 300);
    } catch (error) {
      fs.rmSync(work, { recursive: true, force: true });
      fs.rmSync(staged, { recursive: true, force: true });
      throw error;
    }
  }

  async function check({ manual = false } = {}) {
    if (!app.isPackaged) {
      return setStatus(false, "Voxa was not updated", `${stamp()}: Voxa is running from source, so there is no installed app to update. Use git pull instead.`);
    }
    let release;
    try {
      release = await latestRelease();
    } catch (error) {
      const detail = error instanceof FriendlyError ? error.message : `Could not read the latest release of ${REPO}.`;
      return setStatus(false, "Voxa was not updated", `${stamp()}: ${detail}`);
    }
    const { tag } = release;
    store.set("updateAvailable", isNewer(tag, app.getVersion()) ? tag : "");
    if (!isNewer(tag, app.getVersion())) {
      const current = app.getVersion();
      const detail = isNewer(`v${current}`, tag)
        ? `You have Voxa ${current}, which is newer than the latest release (${tag.replace(/^v/, "")}).`
        : `Voxa ${current} is the newest release.`;
      return setStatus(true, "Voxa is up to date", `${stamp()}: ${detail}`);
    }
    if (isBusy()) {
      setStatus(true, `Voxa ${tag.replace(/^v/, "")} is ready to install`, `${stamp()}: Waiting until the current dictation finishes.`);
      clearTimeout(busyTimer);
      busyTimer = setTimeout(() => runNow({ manual }), BUSY_RETRY_MS);
      return store.get("updateStatus");
    }
    try {
      await install(release);
      return store.get("updateStatus");
    } catch (error) {
      if (error instanceof BusyError) {
        setStatus(true, `Voxa ${tag.replace(/^v/, "")} is ready to install`, `${stamp()}: Waiting until the current dictation finishes.`);
        clearTimeout(busyTimer);
        busyTimer = setTimeout(() => runNow({ manual }), BUSY_RETRY_MS);
        return store.get("updateStatus");
      }
      return setStatus(false, "Voxa was not updated", `${stamp()}: ${error.message || error}. The current version was kept.`);
    }
  }

  function runNow(options = {}) {
    if (!running) {
      // A check after today's scheduled time counts as today's update.
      if (dueToday()) store.set("updateLastDay", dayKey());
      running = check(options).finally(() => {
        running = null;
        onStatus(publicState());
      });
      onStatus(publicState());
    }
    return running.then(() => publicState());
  }

  // Runs once a day at the chosen time; if the Mac was asleep or Voxa was closed then, it
  // runs the next time Voxa notices it is past that time.
  function dueToday() {
    const [h, m] = settings().time.split(":").map(Number);
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes() >= h * 60 + m;
  }

  function tick() {
    if (!settings().enabled || running || store.get("updateLastDay") === dayKey() || !dueToday()) return;
    runNow();
  }

  function finishPending() {
    const pending = store.get("updatePending");
    if (!pending) return;
    store.delete("updatePending");
    if (app.getVersion() === pending.to) {
      setStatus(true, `Updated to Voxa ${pending.to}`, `${stamp(new Date(pending.at))}: Updated from ${pending.from}.`);
    } else {
      setStatus(false, "Voxa was not updated", `${stamp(new Date(pending.at))}: Voxa ${pending.to} was downloaded but could not replace the installed app. The current version was kept.`);
    }
  }

  function start() {
    finishPending();
    setTimeout(tick, 30 * 1000);
    setInterval(tick, 60 * 1000);
    setTimeout(checkAvailable, 15 * 1000);
    setInterval(checkAvailable, AVAILABLE_CHECK_MS);
  }

  function configure({ enabled, time } = {}) {
    if (typeof enabled === "boolean") store.set("updateDaily", enabled);
    if (time !== undefined) store.set("updateTime", validTime(time));
    onStatus(publicState());
    return publicState();
  }

  return { start, runNow: () => runNow({ manual: true }), configure, state: publicState };
}

module.exports = { createUpdater, isNewer, UPDATED_FLAG };
