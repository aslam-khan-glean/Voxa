#!/usr/bin/env node
// Generates the evaluation audio from eval/corpus.json with the built-in macOS US voices.
// Output: eval/audio/<id>.wav (16 kHz mono 16-bit) plus quiet / noise / babble variants.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { parseWav, encodeWav } = require("./wav.cjs");

const root = __dirname;
const corpus = JSON.parse(fs.readFileSync(path.join(root, "corpus.json"), "utf8"));
const outDir = path.join(root, "audio");
fs.mkdirSync(outDir, { recursive: true });

const RATE = 16000;
const LEAD_S = 0.3;
const TAIL_S = 0.4;

function synth(clip, voice) {
  const tmp = path.join(outDir, `${clip.id}.raw.wav`);
  const args = ["-v", voice, "-o", tmp, "--file-format=WAVE", `--data-format=LEI16@${RATE}`];
  if (clip.rate) args.push("-r", String(clip.rate));
  args.push(clip.say);
  execFileSync("say", args);
  const { samples } = parseWav(fs.readFileSync(tmp));
  fs.unlinkSync(tmp);
  const padded = new Int16Array(Math.round((LEAD_S + TAIL_S) * RATE) + samples.length);
  padded.set(samples, Math.round(LEAD_S * RATE));
  return padded;
}

function rms(samples) {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / Math.max(1, samples.length));
}

// Deterministic pseudo-random so the corpus is identical on every run.
function rng(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) / 4294967296) * 2 - 1;
  };
}

function pinkNoise(length, seed) {
  const rand = rng(seed);
  const out = new Float64Array(length);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < length; i += 1) {
    const w = rand();
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  return out;
}

function babbleNoise(length, exclude, clean) {
  const out = new Float64Array(length);
  const others = Object.entries(clean).filter(([id]) => id !== exclude).slice(0, 4);
  others.forEach(([, samples], k) => {
    const offset = Math.round((k * 0.37 + 0.1) * RATE);
    for (let i = 0; i < length; i += 1) out[i] += samples[(i + offset) % samples.length];
  });
  return out;
}

function mixAtSnr(signal, noise, snrDb) {
  const speechRms = rms(signal);
  let noiseSum = 0;
  for (const n of noise) noiseSum += n * n;
  const noiseRms = Math.sqrt(noiseSum / noise.length) || 1;
  const scale = speechRms / (noiseRms * Math.pow(10, snrDb / 20));
  const out = new Int16Array(signal.length);
  for (let i = 0; i < signal.length; i += 1) {
    out[i] = Math.max(-32768, Math.min(32767, Math.round(signal[i] + noise[i] * scale)));
  }
  return out;
}

const clean = {};
for (const clip of corpus.clips) {
  clean[clip.id] = synth(clip, corpus.voice);
  fs.writeFileSync(path.join(outDir, `${clip.id}.wav`), encodeWav(clean[clip.id], RATE));
  process.stdout.write(`${clip.id} `);
  if (clip.altVoice && clip.altVoice !== corpus.voice) {
    fs.writeFileSync(path.join(outDir, `${clip.id}.alt.wav`), encodeWav(synth(clip, clip.altVoice), RATE));
    process.stdout.write(`${clip.id}.alt `);
  }
}
for (const variant of corpus.variants) {
  variant.clips.forEach((id, k) => {
    const signal = clean[id];
    let out;
    if (variant.gainDb !== undefined) {
      const g = Math.pow(10, variant.gainDb / 20);
      out = Int16Array.from(signal, (s) => Math.round(s * g));
    } else {
      const noise = variant.noise === "babble" ? babbleNoise(signal.length, id, clean) : pinkNoise(signal.length, 1000 + k);
      out = mixAtSnr(signal, noise, variant.snrDb);
    }
    fs.writeFileSync(path.join(outDir, `${id}.${variant.suffix}.wav`), encodeWav(out, RATE));
    process.stdout.write(`${id}.${variant.suffix} `);
  });
}
console.log(`\n${fs.readdirSync(outDir).length} files in ${outDir}`);
