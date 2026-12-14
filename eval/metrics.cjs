// Word error rate with substitution / deletion / insertion counts, plus a punctuation score.
const SMALL = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
};
const CONTRACTION = {
  "i'll": "i will", "we're": "we are", "you're": "you are", "they're": "they are", "it's": "it is",
  "that's": "that is", "i'm": "i am", "we'll": "we will", "you'll": "you will", "don't": "do not",
  "can't": "cannot", "won't": "will not", "isn't": "is not", "didn't": "did not", "i've": "i have",
  "we've": "we have", "let's": "let us", "what's": "what is", "there's": "there is", "we'd": "we would",
};
const ORDINAL = { first: "1st", second: "2nd", third: "3rd", fourth: "4th", fifth: "5th", fifteenth: "15th" };

// Formatting differences such as "twelve" vs "12" or "follow-up" vs "follow up" are not
// recognition errors, so both sides are normalized the same way before comparing words.
function words(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/(\d),(\d)/g, "$1$2")
    .replace(/\bp\.?\s?m\.?(?=\s|$)/g, "pm")
    .replace(/\ba\.?\s?m\.?(?=\s|$)/g, "am")
    .replace(/(\d)(am|pm)\b/g, "$1 $2")
    .replace(/%/g, " percent")
    .replace(/\$\s?(\d+)/g, "$1 dollars")
    .replace(/[-–—/]/g, " ")
    .replace(/[^a-z0-9':\s]/g, " ")
    .replace(/(^|\s)'|'(\s|$)/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w) => (CONTRACTION[w] || w).split(" "))
    .map((w) => (w in SMALL ? String(SMALL[w]) : ORDINAL[w] || w))
    .map((w) => w.replace(/:$/, "").replace(/^(\d+)(st|nd|rd|th)$/, "$1"));
}

function align(ref, hyp) {
  const n = ref.length;
  const m = hyp.length;
  const d = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = 0; i <= n; i += 1) d[i][0] = i;
  for (let j = 0; j <= m; j += 1) d[0][j] = j;
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const sub = d[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1);
      d[i][j] = Math.min(sub, d[i - 1][j] + 1, d[i][j - 1] + 1);
    }
  }
  const ops = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1)) {
      ops.push(ref[i - 1] === hyp[j - 1] ? ["ok", ref[i - 1], hyp[j - 1]] : ["sub", ref[i - 1], hyp[j - 1]]);
      i -= 1;
      j -= 1;
    } else if (i > 0 && d[i][j] === d[i - 1][j] + 1) {
      ops.push(["del", ref[i - 1], null]);
      i -= 1;
    } else {
      ops.push(["ins", null, hyp[j - 1]]);
      j -= 1;
    }
  }
  return ops.reverse();
}

function wer(reference, hypothesis) {
  const ref = words(reference);
  const hyp = words(hypothesis);
  const ops = align(ref, hyp);
  const count = (kind) => ops.filter((op) => op[0] === kind).length;
  const sub = count("sub");
  const del = count("del");
  const ins = count("ins");
  return {
    refWords: ref.length,
    sub,
    del,
    ins,
    errors: sub + del + ins,
    wer: ref.length ? (sub + del + ins) / ref.length : 0,
    firstWordOk: ops.length > 0 && ops[0][0] === "ok",
    lastWordOk: ops.length > 0 && ops[ops.length - 1][0] === "ok",
    diff: ops.filter((op) => op[0] !== "ok").map(([k, r, h]) => (k === "sub" ? `${r}→${h}` : k === "del" ? `-${r}` : `+${h}`)),
  };
}

// Punctuation marks attached to each word, compared on aligned words only.
function punctTokens(text) {
  return String(text || "")
    .replace(/[’‘]/g, "'")
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => {
      const mark = /[?]$/.test(tok) ? "?" : /[.!]$/.test(tok) ? "." : /[,;:]$/.test(tok) ? "," : "";
      return { word: words(tok).join(" "), mark };
    })
    .filter((t) => t.word);
}

function punctuation(reference, hypothesis) {
  const ref = punctTokens(reference);
  const hyp = punctTokens(hypothesis);
  const ops = align(ref.map((t) => t.word), hyp.map((t) => t.word));
  let ri = 0;
  let hi = 0;
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const [kind] of ops) {
    if (kind === "ok" || kind === "sub") {
      const r = ref[ri].mark;
      const h = hyp[hi].mark;
      if (r && h && r === h) tp += 1;
      else {
        if (h) fp += 1;
        if (r) fn += 1;
      }
      ri += 1;
      hi += 1;
    } else if (kind === "del") {
      if (ref[ri].mark) fn += 1;
      ri += 1;
    } else {
      if (hyp[hi].mark) fp += 1;
      hi += 1;
    }
  }
  const precision = tp + fp ? tp / (tp + fp) : 1;
  const recall = tp + fn ? tp / (tp + fn) : 1;
  return { tp, fp, fn, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
}

module.exports = { words, wer, punctuation };
