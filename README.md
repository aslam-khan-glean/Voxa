# Voxa

**[Download Voxa for Mac](https://aslam-khan-glean.github.io/Voxa/)**

**Talk instead of type, on your Mac.** Hold the **⌥ Option** key, say what you want to write, let go, and Voxa types it into whatever app you're using: Slack, Gmail, Google Docs, Notes, your code editor, anything with a text box.

Everything happens on your Mac. Your voice is never uploaded, there's no account to create, and it works without the internet.

> Voxa is an independent project inspired by Wispr Flow. It is not affiliated with Wispr.

---

## Contents

1. [What Voxa does](#what-voxa-does)
2. [What you need](#what-you-need)
3. [Install Voxa](#install-voxa)
4. [Give Voxa its permissions](#give-voxa-its-permissions)
5. [How to use it](#how-to-use-it)
6. [The Voxa window](#the-voxa-window)
7. [Your privacy](#your-privacy)
8. [Something not working?](#something-not-working)
9. [Uninstall](#uninstall)
10. [For developers](#for-developers)

---

## What Voxa does

- **Dictation into any app.** Click into a text box anywhere, hold ⌥, speak, release. Your words appear where your cursor is.
- **Long dictations.** Speak for up to 5 minutes in one go.
- **Tidies up your words.** Removes filler like "um" and "uh", and adds capital letters and punctuation.
- **Dictionary.** Teach Voxa names and words it gets wrong (for example, your company's product names).
- **Snippets.** Say a short phrase like "my address" and Voxa types the full text you saved for it.
- **History.** Every dictation is saved on your Mac so you can copy or reuse it later.
- **Small floating widget.** A small bar appears at the bottom of your screen only while you're dictating, so you know Voxa is listening.

Voxa understands **English** only.

## What you need

- A Mac with **Apple Silicon** (M1, M2, M3, M4 or newer). To check, open the Apple menu → **About This Mac** and look for "Chip: Apple M…".
- **macOS 13 Ventura** or newer. **macOS 26 Tahoe** or newer is recommended: Voxa then uses Apple's newest speech engine, which is more accurate and much faster. On older versions, turn on Dictation in System Settings → Keyboard → Dictation, with the language set to English (US).
- A microphone. The one built into your Mac is fine.

## Install Voxa

Voxa is built on your Mac in about a minute, so it works on company-managed Macs too. The [download page](https://aslam-khan-glean.github.io/Voxa/) shows the same two options with Copy buttons.

**Before you start:** install [Node.js](https://nodejs.org) (the LTS version), if you don't have it.

**Option 1: Glean Tau.** Paste this message into Glean Tau and it runs the install for you:

> Install Voxa on my Mac. In Terminal, run: `git clone https://github.com/aslam-khan-glean/Voxa.git ~/Voxa && ~/Voxa/scripts/install.sh` (if the ~/Voxa folder already exists, run `cd ~/Voxa && git pull && ./scripts/install.sh` instead). If it says Node.js or the Command Line Tools are missing, help me install them, then run it again.

**Option 2: Terminal.** Open **Terminal** (⌘ Space, type "Terminal"), paste this and press Return:

```bash
git clone https://github.com/aslam-khan-glean/Voxa.git ~/Voxa && ~/Voxa/scripts/install.sh
```

If macOS asks to install the **Command Line Tools**, click **Install**, wait for it to finish, then run the command again. Voxa opens when it's done; then allow its permissions as described below.

This copy updates itself by fetching the newest code into the `~/Voxa` folder and rebuilding, so keep that folder. To update by hand, run `~/Voxa/scripts/install.sh`.

If your Mac's npm security firewall skips Electron's download step, the install runs that step itself (Electron's official downloader, checked against the package's checksums). If it says Electron could not be downloaded, check your internet connection and run the command again.

### Or install the disk image (personal Macs)

Each [release](https://github.com/aslam-khan-glean/Voxa/releases/latest) also has a `Voxa.dmg`. Because Voxa isn't signed by Apple yet, macOS blocks it the first time: open it once, click **Done**, then go to **System Settings → Privacy & Security** and click **Open Anyway**. On company-managed Macs that button is usually disabled, so use the command above instead.

## Give Voxa its permissions

The first time Voxa opens, it shows a **Set up Voxa** screen with four permissions. Each row turns to **● Allowed** on its own once you've switched it on.

![The Set up Voxa screen with all four permissions allowed](docs/images/setup.png)

| Permission | Why Voxa needs it | How to allow it |
| --- | --- | --- |
| **Microphone** | To hear you while you hold the shortcut. It records nothing at any other time. | Click **Allow**, then **OK** in the box that pops up. |
| **Speech Recognition** | To turn your voice into text using Apple's speech engine, on your Mac. | Click **Allow**, then **OK**. |
| **Accessibility** | To type the text into the app you're using. | Click **Open Settings**, then switch **Voxa** on in the list. |
| **Input Monitoring** | To notice when you hold ⌥ while you're in other apps. | Click **Open Settings**, then switch **Voxa** on in the list. |

On newer macOS versions, the Accessibility list may be called **Device Control and Data Access**. It's the same thing.

When all four say **Allowed**, click in the **Try it** box, hold ⌥, say a sentence and let go. If your words appear, you're done. Click **Start using Voxa**.

You can open this screen again any time from **Settings → Privacy and permissions → Open setup**.

## How to use it

### Push to talk (the main way)

1. Click into any text box, in any app.
2. **Press and hold ⌥ Option** (left or right). After half a second, the widget at the bottom of the screen shows **Listening**.
3. **Speak** normally.
4. **Let go of ⌥.** Voxa shows **Transcribing**, then types your words where your cursor is.

A single quick tap on ⌥ does nothing, so you won't start dictating by accident. Using ⌥ in a normal shortcut (like ⌥ + an arrow key) also won't start a recording.

### Hands-free (for longer talks)

**Double-tap ⌥** (two quick taps) to start. Talk as long as you like (up to 5 minutes), then double-tap ⌥ again to stop. You can pick a key combination instead in Settings → Keyboard shortcuts → Hands-free.

### Cancel

Press **Esc** while recording to throw it away. Nothing is typed.

### Change the shortcuts

Open **Settings → Keyboard shortcuts** and click **Change**. Push to talk has to be keys you can hold, like ⌥ or ⌃ ⌥. The **Fn / 🌐 Globe** key can't be used, because macOS doesn't let apps detect it.

### Tips

- Voxa keeps running in the **menu bar** (top-right of your screen) even if you close its window. Click the menu bar icon to open it again or quit.
- Speak in full sentences. Voxa adds punctuation for you.
- Voxa never leaves your dictation on the clipboard. Whatever you copied before is put back right after Voxa types, so **⌘ V** still pastes your own copy. To copy a dictation, open **Home** and click the copy icon next to it.

## The Voxa window

The Voxa window has four sections:

- **Home** greets you by name, shows your dictation stats, and lists past dictations by day. Search them, copy one, insert it again, edit it, or delete it.
- **Dictionary**: words Voxa should always spell your way, like names or product terms, plus the corrections and words Voxa has learned with your approval (see below).
- **Snippets**: save text you type often, and give it a short phrase to say. Say the phrase while dictating to insert the full text.
- **Settings** has these sections:
  - **Profile**: the name shown on Home.
  - **Keyboard shortcuts**: change push to talk, hands-free and cancel.
  - **Recording**: choose a microphone, or pause Voxa.
  - **Transcription**: writing style and how much cleanup to apply.
  - **Behaviour**: whether text is inserted automatically, whether the widget shows when idle, how long the confirmation stays, and launch at login.
  - **Appearance**: Light, Dark or System theme.
  - **Privacy and permissions**: permission status and the setup screen.
  - **Voxa updates**: keeps Voxa up to date on its own (see below).

### Teaching Voxa your words

Voxa gets better at your vocabulary over time, but it only remembers what you approve.

- **Correct a dictation.** On **Home**, open a dictation and click **Edit**. Fix the words Voxa got wrong, tick **Remember** next to the change (for example "Jared assets → Jira Assets"), and click **Save**. From then on Voxa writes it your way, including when the speech engine only gets the capital letters or spacing wrong. If a correction was applied to a dictation, its details show **Undo**.
- **Suggested words.** When an uncommon word, name, product or acronym comes up in several dictations, the **Dictionary** suggests it. Click **+** to add it, or the bin to stop suggesting it. Nothing is added until you click. Words with numbers, email addresses and links are never suggested.
- **Everything in one place.** The Dictionary lists your own words, learned words (marked **Learned**) and corrections (marked **Correction**). Filter, search, edit or delete any of them. **Clear learning data** removes learned words and corrections and keeps the words you added yourself.

Your Dictionary words, then your corrected spellings, are given to Apple's speech engine as hints (up to 100) with each dictation. Hints make the right word more likely but do not guarantee it, so saved corrections are also applied to the text afterwards. The original recognition is always kept and shown in the dictation's details.

### Updates

Voxa can update itself every morning. Open **Settings → Voxa updates**:

- **Update Voxa every morning** is on by default. Pick the time in the **At** menu (9:00 AM unless you change it).
- **Update now** checks straight away.
- The line at the top tells you what happened last time, for example "Voxa is up to date", and when the next check is.

Voxa installs a new version only if it is newer than yours and signed with the same certificate as your copy, so your permissions, settings, history and dictionary stay as they are. It never updates while you're dictating; it restarts quietly afterwards. If your Mac is asleep or Voxa is closed at that time, it updates the next time Voxa is open.

Voxa checks this repository's public Releases page for a new version. No GitHub account is needed. A downloaded copy installs the new release; a copy installed with Terminal fetches the newest code into `~/Voxa` and rebuilds itself. You can also update by hand at any time: download the newest version from the [download page](https://aslam-khan-glean.github.io/Voxa/), or run `~/Voxa/scripts/install.sh` if you installed with Terminal.

## Your privacy

- **Your voice never leaves your Mac.** Speech is turned into text by Apple's speech engine on your Mac. Voxa has no servers, no accounts and no tracking. The first time Voxa starts, macOS may download Apple's English speech model; your voice is never sent anywhere.
- **The only thing Voxa looks up online is updates.** It asks GitHub for the newest Voxa version number when it starts and every few hours (to show the update notice), and downloads an update once a day or when you click **Update**. Nothing about you or your dictations is sent.
- **Learning stays on your Mac.** Corrections, learned words and suggestions are worked out and stored locally. Nothing is learned without your approval.
- **Audio is deleted** right after each dictation is transcribed.
- **A small diagnostics log** (`voxa-diagnostics.log`) records timings, audio levels and which speech engine ran for each dictation. It never contains your words or your audio.
- **Your history, dictionary, snippets and settings** are saved only on your Mac, in `~/Library/Application Support/Voxa`.
- The microphone is used **only while you hold the shortcut** (or during hands-free mode).

## Something not working?

**Nothing happens when I hold ⌥.**
Open Voxa and check that all four permissions say **Allowed** (Settings → Privacy and permissions → Open setup). Make sure you hold ⌥ for at least half a second.

**A permission is switched on in System Settings, but Voxa still says "Needed".**
In System Settings, select Voxa in that list, click the **−** button to remove it, then click the button in Voxa's setup screen again and switch it back on. This can happen after installing a new version.

**The widget says "Not inserted".**
Voxa couldn't type into that app, usually because Accessibility isn't allowed or the app blocks typing from other apps. Your dictation is still saved: open **Home** and click the copy icon next to it.

**Some words come out wrong.**
Add them to the **Dictionary**, with the correct spelling. Voxa then fixes close misspellings of that word (for example "Sales Force" becomes "Salesforce"). If a word is still heard as something else, add what you see to the entry's "sounds like" field.

**macOS says Voxa can't be opened.**
See step 5 of [Install Voxa](#install-voxa).

## Uninstall

1. Quit Voxa from its menu bar icon.
2. Drag **Voxa** from Applications to the Trash.
3. To also delete your history and settings, delete the folder `~/Library/Application Support/Voxa`. In Finder, choose Go → Go to Folder and paste that path.

---

## For developers

### Run from source

You need [Node.js](https://nodejs.org) 20 or newer and Xcode Command Line Tools (`xcode-select --install`).

```bash
git clone https://github.com/aslam-khan-glean/Voxa.git
cd Voxa
npm install
npm start
```

On first run, `npm start` compiles the two small Swift helpers into `native/`. When running from source, macOS asks for permissions for **Electron** instead of Voxa.

### Build the installer

```bash
npm run dist
```

This creates three files in `dist/`:

- `Voxa.app`, the app itself
- `Voxa-<version>-arm64.dmg`, the installer to share
- `Voxa-<version>-arm64.zip`, the same app as a zip

It uses only built-in macOS tools (`ditto`, `codesign`, `hdiutil`), not electron-builder. `SKIP_NATIVE=1 npm run dist` reuses the Swift helpers already built.

### Code signing

- **Default:** builds are signed with a self-signed **Voxa Local Signing** certificate. `scripts/make-signing-cert.sh` creates it on your first build, in its own keychain at `~/.voxa-signing/`, outside this repo. Since every build carries the same certificate, macOS keeps Voxa's permissions when you rebuild. Keep that folder safe: if it's lost, a new certificate is made and permissions must be granted again.
- **Apple Developer ID:** removes the "right-click → Open" step for everyone and is recommended for a company-wide rollout. Run `SIGN_IDENTITY="Developer ID Application: …" npm run dist`, then notarize the DMG.
- **Ad hoc:** `SIGN_IDENTITY=- npm run dist`.

### Project layout

```text
electron/      Main process: shortcuts, recording, paste, settings (main.cjs),
               speech helper bridge (whisper.cjs), text cleanup (format.cjs, lexicon.cjs),
               corrections and learned vocabulary (personalisation.cjs)
renderer/      The Voxa window (hub.*), the floating widget (overlay.*) and
               microphone capture (capture.js, pcm-worklet.js)
native/        Swift helpers: KeyMonitor.swift (detects the held key),
               Transcribe.swift (Apple on-device speech recognition)
eval/          Accuracy tests: reference sentences, scoring, capture tests
scripts/       Build helpers, icon generator, signing certificate, packager
build/         App icon
docs/images/   Screenshots for this README
```

### Testing accuracy

See [eval/README.md](eval/README.md). In short: `npm test` checks the text cleanup and personalisation rules, `node eval/personal-e2e.cjs` runs the learning workflow through the real speech engine, `npm run eval:corpus && npm run eval` measures word error rate for each speech engine on the same recordings.

### Debugging

- `~/Library/Application Support/Voxa/voxa-diagnostics.log`: one JSON line per dictation (engine, fallback reason, audio length, pre-roll, levels, timings, outcome). No text or audio.
- `voxa-trace.log` in the same folder: step-by-step events. Written when running from source; for an installed copy, run `open -a /Applications/Voxa.app --env VOXA_TRACE=1`.
- To keep recordings for debugging, start Voxa with `open -a /Applications/Voxa.app --env VOXA_KEEP_AUDIO=1`. The last 20 takes are then saved to `debug-audio/` in the same folder. This is off unless you start Voxa that way; delete the folder when you are done.
- `VOXA_ENGINE=legacy|dictation|speech` forces a speech engine for the helper (default `auto`).

## License

[MIT](LICENSE)
