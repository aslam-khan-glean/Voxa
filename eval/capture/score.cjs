#!/usr/bin/env node
// Transcribes the recordings made by eval/capture/main.cjs and scores each capture config.
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");
const { wer } = require("../metrics.cjs");
const { parseWav } = require("../wav.cjs");
const { applyLexicon, contextTerms } = require("../../electron/lexicon.cjs");
const { formatDictation } = require("../../electron/format.cjs");

const root = path.join(__dirname, "..");
const corpus = JSON.parse(fs.readFileSync(path.join(root, "corpus.json"), "utf8"));
const helper = path.join(root, "..", "native", "VoxaTranscribe.app", "Contents", "MacOS", "voxa-transcribe");
const dir = path.join(root, "results", process.argv[3] || "capture");
const engine = process.argv[2] || "speech";
const dictionary = corpus.dictionary.map((term) => ({ term }));
const ctx = path.join(os.tmpdir(), "voxa-capture.ctx");
fs.writeFileSync(ctx, contextTerms(dictionary).join("\n"));
const refs = Object.fromEntries(corpus.clips.map((c) => [c.id, c.reference]));

const out = {};
for (const config of fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory())) {
  const tot = { ref: 0, sub: 0, del: 0, ins: 0, first: 0, last: 0, n: 0, ms: 0 };
  const rows = [];
  for (const file of fs.readdirSync(path.join(dir, config)).filter((f) => f.endsWith(".wav"))) {
    const id = file.replace(/\.wav$/, "");
    const refId = id.split(".")[0];
    const wavPath = path.join(dir, config, file);
    const txt = path.join(os.tmpdir(), "voxa-capture.txt");
    fs.rmSync(txt, { force: true });
    try {
      execFileSync(helper, [wavPath, "en-US", txt, ctx], { env: { ...process.env, VOXA_ENGINE: engine }, timeout: 60000, stdio: "ignore" });
    } catch {
      /* error text is in the output file */
    }
    let hyp = fs.existsSync(txt) ? fs.readFileSync(txt, "utf8").trim() : "";
    if (hyp.startsWith("ERROR")) hyp = "";
    const formatted = hyp ? formatDictation(hyp, { cleanup: "medium", writingStyle: "casual", dictionary, snippets: [], applyLexicon }) : "";
    const w = wer(refs[refId], formatted);
    const { samples, sampleRate } = parseWav(fs.readFileSync(wavPath));
    tot.ref += w.refWords;
    tot.sub += w.sub;
    tot.del += w.del;
    tot.ins += w.ins;
    tot.first += w.firstWordOk ? 1 : 0;
    tot.last += w.lastWordOk ? 1 : 0;
    tot.ms += (samples.length / sampleRate) * 1000;
    tot.n += 1;
    rows.push({ id, wer: w.wer, diff: w.diff.join(" "), hyp: formatted });
  }
  out[config] = { tot, rows };
  console.log(
    `${config.padEnd(10)} WER ${((100 * (tot.sub + tot.del + tot.ins)) / tot.ref).toFixed(1).padStart(5)}%  sub ${tot.sub}  missing ${tot.del}  extra ${tot.ins}  first-word ${tot.first}/${tot.n}  last-word ${tot.last}/${tot.n}  avg audio ${Math.round(tot.ms / tot.n)} ms`
  );
  for (const r of rows) if (r.diff) console.log(`    ${r.id.padEnd(10)} ${r.diff}`);
}
fs.writeFileSync(path.join(dir, `scores-${engine}.json`), JSON.stringify(out, null, 2));
