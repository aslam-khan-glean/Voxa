#!/usr/bin/env node
// Runs every clip in eval/audio through the speech helper for each engine and vocabulary
// setting, applies each formatter, and scores the result against the reference transcript.
//
//   node eval/run.cjs                       transcribe (cached) and score
//   node eval/run.cjs --fresh               ignore the transcript cache
//   node eval/run.cjs --engines dictation   limit engines (comma-separated)
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { wer, punctuation } = require("./metrics.cjs");

const run = promisify(execFile);
const root = path.join(__dirname, "..");
const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, "corpus.json"), "utf8"));
const audioDir = path.join(__dirname, "audio");
const cachePath = path.join(__dirname, "results", "transcripts.json");
const helper = process.env.VOXA_HELPER || path.join(root, "native", "VoxaTranscribe.app", "Contents", "MacOS", "voxa-transcribe");

const args = process.argv.slice(2);
const fresh = args.includes("--fresh");
const engineArg = args.includes("--engines") ? args[args.indexOf("--engines") + 1] : "legacy,dictation,speech";
const ENGINES = engineArg.split(",");

const baselineLexicon = require("./baseline/lexicon.cjs");
const baselineFormat = require("./baseline/format.cjs");
const currentLexicon = require("../electron/lexicon.cjs");
const currentFormat = require("../electron/format.cjs");
const dictionary = corpus.dictionary.map((term) => ({ term }));

const CONTEXTS = {
  none: [],
  old: baselineLexicon.contextTerms(dictionary),
  dict: (currentLexicon.contextTerms || baselineLexicon.contextTerms)(dictionary),
};

const FORMATTERS = {
  raw: (text) => text,
  baseline: (text) =>
    baselineFormat.formatDictation(text, { cleanup: "medium", writingStyle: "casual", dictionary, snippets: [], applyLexicon: baselineLexicon.applyLexicon }),
  current: (text) =>
    currentFormat.formatDictation(text, { cleanup: "medium", writingStyle: "casual", dictionary, snippets: [], applyLexicon: currentLexicon.applyLexicon }),
};

function clipsToRun() {
  const byId = Object.fromEntries(corpus.clips.map((c) => [c.id, c]));
  const list = corpus.clips.map((c) => ({ file: `${c.id}.wav`, id: c.id, category: c.category, reference: c.reference }));
  for (const c of corpus.clips) {
    if (c.altVoice && c.altVoice !== corpus.voice) list.push({ file: `${c.id}.alt.wav`, id: `${c.id}.alt`, category: "alt-voice", reference: c.reference });
  }
  for (const v of corpus.variants) {
    for (const id of v.clips) list.push({ file: `${id}.${v.suffix}.wav`, id: `${id}.${v.suffix}`, category: v.suffix, reference: byId[id].reference });
  }
  return list;
}

async function transcribe(file, engine, contextName) {
  const ctxPath = path.join(os.tmpdir(), `voxa-eval-${process.pid}.ctx`);
  const outPath = path.join(os.tmpdir(), `voxa-eval-${process.pid}.txt`);
  fs.writeFileSync(ctxPath, CONTEXTS[contextName].join("\n"));
  fs.rmSync(outPath, { force: true });
  const started = process.hrtime.bigint();
  try {
    await run(helper, [path.join(audioDir, file), "en-US", outPath, ctxPath], {
      timeout: 120000,
      env: { ...process.env, VOXA_ENGINE: engine },
    });
  } catch {
    /* the helper writes its error into outPath */
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  const text = fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8").trim() : "ERROR: no output";
  return { text, ms };
}

const GROUPS = { alt: ["alt-voice"], noisy: ["quiet", "noise", "babble"] };
function groupWer(perCat) {
  const out = { main: { refWords: 0, errors: 0 }, alt: { refWords: 0, errors: 0 }, noisy: { refWords: 0, errors: 0 } };
  for (const [cat, v] of Object.entries(perCat)) {
    const g = Object.keys(GROUPS).find((name) => GROUPS[name].includes(cat)) || "main";
    out[g].refWords += v.refWords;
    out[g].errors += v.errors;
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.refWords ? v.errors / v.refWords : 0]));
}

function pct(x) {
  return `${(x * 100).toFixed(1)}%`;
}

async function main() {
  const cache = !fresh && fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, "utf8")) : {};
  const clips = clipsToRun();
  for (const engine of ENGINES) {
    for (const contextName of Object.keys(CONTEXTS)) {
      const key = `${engine}|${contextName}`;
      cache[key] = cache[key] || {};
      for (const clip of clips) {
        if (cache[key][clip.id]) continue;
        cache[key][clip.id] = await transcribe(clip.file, engine, contextName);
        process.stdout.write(".");
      }
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2));
    }
  }
  console.log();

  const rows = [];
  const detail = {};
  for (const key of Object.keys(cache)) {
    const [engine] = key.split("|");
    if (!ENGINES.includes(engine)) continue;
    for (const [fname, format] of Object.entries(FORMATTERS)) {
      const label = `${key}|${fname}`;
      const tot = { refWords: 0, sub: 0, del: 0, ins: 0, tp: 0, fp: 0, fn: 0, first: 0, last: 0, ms: 0, n: 0, failed: 0 };
      const perCat = {};
      detail[label] = {};
      for (const clip of clips) {
        const entry = cache[key][clip.id];
        if (!entry) continue;
        let hyp = entry.text.startsWith("ERROR") ? "" : entry.text;
        if (!hyp) tot.failed += 1;
        try {
          hyp = format(hyp);
        } catch (error) {
          hyp = error.raw || hyp;
        }
        const w = wer(clip.reference, hyp);
        const p = punctuation(clip.reference, hyp);
        tot.refWords += w.refWords;
        tot.sub += w.sub;
        tot.del += w.del;
        tot.ins += w.ins;
        tot.tp += p.tp;
        tot.fp += p.fp;
        tot.fn += p.fn;
        tot.first += w.firstWordOk ? 1 : 0;
        tot.last += w.lastWordOk ? 1 : 0;
        tot.ms += entry.ms;
        tot.n += 1;
        const cat = (perCat[clip.category] = perCat[clip.category] || { refWords: 0, errors: 0 });
        cat.refWords += w.refWords;
        cat.errors += w.errors;
        detail[label][clip.id] = { hyp, wer: Number(w.wer.toFixed(3)), diff: w.diff };
      }
      const precision = tot.tp + tot.fp ? tot.tp / (tot.tp + tot.fp) : 1;
      const recall = tot.tp + tot.fn ? tot.tp / (tot.tp + tot.fn) : 1;
      rows.push({
        label,
        wer: (tot.sub + tot.del + tot.ins) / tot.refWords,
        sub: tot.sub,
        del: tot.del,
        ins: tot.ins,
        punctF1: (2 * precision * recall) / (precision + recall || 1),
        firstOk: tot.first / tot.n,
        lastOk: tot.last / tot.n,
        meanMs: tot.ms / tot.n,
        failed: tot.failed,
        perCat: Object.fromEntries(Object.entries(perCat).map(([k, v]) => [k, v.errors / v.refWords])),
        group: groupWer(perCat),
      });
    }
  }
  rows.sort((a, b) => a.wer - b.wer);
  console.log(`${clips.length} clips, ${clips.reduce((s, c) => s + require("./metrics.cjs").words(c.reference).length, 0)} reference words\n`);
  console.log("config".padEnd(30), "WER".padStart(7), "main".padStart(7), "alt".padStart(7), "noisy".padStart(7), "sub".padStart(5), "miss".padStart(5), "extra".padStart(6), "punctF1".padStart(8), "1stOK".padStart(7), "lastOK".padStart(7), "ms".padStart(6), "fail".padStart(5));
  for (const r of rows) {
    console.log(r.label.padEnd(30), pct(r.wer).padStart(7), pct(r.group.main).padStart(7), pct(r.group.alt).padStart(7), pct(r.group.noisy).padStart(7), String(r.sub).padStart(5), String(r.del).padStart(5), String(r.ins).padStart(6), r.punctF1.toFixed(3).padStart(8), pct(r.firstOk).padStart(7), pct(r.lastOk).padStart(7), Math.round(r.meanMs).toString().padStart(6), String(r.failed).padStart(5));
  }
  fs.writeFileSync(path.join(__dirname, "results", "scores.json"), JSON.stringify({ rows, detail }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
