#!/usr/bin/env node
// End-to-end personalisation check with the real speech engine (no microphone needed):
// macOS "say" speaks a sentence, the Voxa speech helper transcribes it with the hint list,
// and the same cleanup + saved corrections as the app run on the result. Learning data
// lives in a throwaway settings file, so your own Dictionary is not touched.
//   node eval/personal-e2e.cjs
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const Store = require("electron-store");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "voxa-personal-e2e-"));
const hintsSent = [];
const writeFileSync = fs.writeFileSync;
fs.writeFileSync = (file, data, ...rest) => {
  if (String(file).endsWith(".ctx")) hintsSent.push(String(data).split("\n").filter(Boolean));
  return writeFileSync(file, data, ...rest);
};
const whisper = require("../electron/whisper.cjs");
const { formatDictation } = require("../electron/format.cjs");
const { applyLexicon } = require("../electron/lexicon.cjs");
const { createPersonalisation } = require("../electron/personalisation.cjs");

const open = () => new Store({ cwd: work, name: "voxa-settings" });
let store = open();
let history = [];
let personal = createPersonalisation({ store, readHistory: () => history });
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `\n      ${detail}` : ""}`);
};

let clip = 0;
async function dictate(sentence, voice = "Samantha") {
  const file = path.join(work, `clip${(clip += 1)}.wav`);
  execFileSync("say", ["-v", voice, "-o", file, "--file-format=WAVE", "--data-format=LEI16@16000", sentence]);
  const before = hintsSent.length;
  const { text: raw } = await whisper.transcribeWav(fs.readFileSync(file), personal.contextTerms());
  const hints = hintsSent[before] || [];
  const cleaned = formatDictation(raw, { cleanup: "medium", writingStyle: "casual", dictionary: store.get("dictionary") || [], snippets: [], applyLexicon });
  const corrected = personal.apply(cleaned);
  const record = { id: `${clip}`, at: Date.now(), raw, text: corrected.text, uncorrected: corrected.applied.length ? cleaned : "" };
  history.unshift(record);
  personal.recordUsage(corrected.text, corrected.applied.map((item) => item.id));
  return { raw, cleaned, text: corrected.text, applied: corrected.applied, hints, record };
}

(async () => {
  // Test 1: a Dictionary word is sent to the recognizer with the next dictation.
  store.set("dictionary", [{ id: "d1", term: "Atlassian", hint: "", source: "manual", addedAt: Date.now() }]);
  const t1 = await dictate("Ask Priyanka about the Atlassian renewal.");
  check("1 Dictionary word is in the recognizer hints", t1.hints.includes("Atlassian"), `hints=${JSON.stringify(t1.hints)} raw=${JSON.stringify(t1.raw)} final=${JSON.stringify(t1.text)}`);

  // Test 2: the user fixes a misheard phrase and saves it as a correction.
  const first = await dictate("Let's discuss Jira Assets tomorrow.");
  const edited = first.text.replace(/Jared assets|Jira assets|Jared Assets/i, "Jira Assets");
  const pairs = personal.diff(first.text, edited);
  const saved = personal.saveCorrections(pairs.filter((pair) => !pair.error));
  store = open();
  personal = createPersonalisation({ store, readHistory: () => history });
  const rule = personal.corrections()[0];
  check(
    "2 Correction is saved and persists",
    Boolean(rule) && rule.to === "Jira Assets" && saved.errors.length === 0,
    `heard=${JSON.stringify(first.text)} edit=${JSON.stringify(edited)} saved=${JSON.stringify(rule && { from: rule.from, to: rule.to, count: rule.count })}`
  );

  // Test 3: the same phrase dictated again (another voice) comes out corrected.
  const again = await dictate("Let's discuss Jira Assets tomorrow.", "Allison");
  check(
    "3 Next dictation of the phrase is correct",
    /Jira Assets/.test(again.text),
    `raw=${JSON.stringify(again.raw)} final=${JSON.stringify(again.text)} correctionApplied=${again.applied.length > 0} hintIncluded=${again.hints.includes("Jira Assets")}`
  );

  // Test 4: the raw recognizer text is kept alongside the corrected text.
  check("4 Raw transcript is kept unchanged", again.record.raw === again.raw && again.raw.length > 0, `raw=${JSON.stringify(again.record.raw)}`);

  // Test 5: a recurring uncommon word is suggested, but not saved.
  await dictate("Priyanka approved the budget.");
  await dictate("Send the notes to Priyanka today.");
  const suggested = personal.suggestions().map((item) => item.term);
  const dictTerms = (store.get("dictionary") || []).map((item) => item.term);
  check("5 Recurring word is suggested, not saved", suggested.includes("Priyanka") && !dictTerms.includes("Priyanka"), `suggestions=${JSON.stringify(suggested)} dictionary=${JSON.stringify(dictTerms)}`);

  // Test 6: deleting the word and the correction removes them from hints and correcting.
  store.set("dictionary", []);
  personal.removeCorrection(rule.id);
  const after = await dictate("Let's discuss Jira Assets tomorrow.");
  check(
    "6 Deleted entries are no longer used",
    !after.hints.includes("Atlassian") && !after.hints.includes("Jira Assets") && after.applied.length === 0,
    `hints=${JSON.stringify(after.hints)} final=${JSON.stringify(after.text)}`
  );

  // Test 9: broken learning data (garbled entries, failing reads and writes) never stops dictation.
  store.set("corrections", "garbage");
  store.set("dictionary", [null, 7, { term: 5 }]);
  let survived = "";
  const errors = [];
  try {
    const broken = { get: () => { throw new Error("disk error"); }, set: () => { throw new Error("disk error"); } };
    personal = createPersonalisation({ store: broken, readHistory: () => { throw new Error("no history"); }, onError: (e) => errors.push(e.message) });
    survived = (await dictate("Open the dashboard.")).text;
    personal = createPersonalisation({ store, readHistory: () => history, onError: (e) => errors.push(e.message) });
    survived += " | " + (await dictate("Open the dashboard.")).text;
  } catch (error) {
    survived = `threw: ${error.message}`;
  }
  check("9 Broken learning data does not stop dictation", /^Open the dashboard\. \| Open the dashboard\.$/.test(survived), `results=${JSON.stringify(survived)} errorsReported=${errors.length}`);

  fs.rmSync(work, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  fs.rmSync(work, { recursive: true, force: true });
  console.error("ERROR", error.message);
  process.exit(1);
});
