// Local personalisation: user-approved corrections, vocabulary suggestions drawn from
// Home history, and the hint list given to the speech recognizer. Nothing is learned
// without the user approving it, and everything stays in Voxa's local settings file.
const { isEnglishWord, applyLexicon } = require("./lexicon.cjs");

// Apple recommends at most 100 contextual strings per recognition request.
const MAX_CONTEXT_TERMS = 100;
const MAX_TERM_LENGTH = 60;
const MAX_CORRECTION_WORDS = 4;
const SUGGESTION_MIN_DICTATIONS = 2;
const SUGGESTION_LIMIT = 8;

// Words so frequent that a rule rewriting them on their own would change ordinary sentences.
const TOO_COMMON = new Set(
  (
    "a an the and or but if so to of in on at by for with from as is are was were be been am do does did " +
    "i you he she it we they me him her us them my your his its our their this that these those there here " +
    "what which who when where why how not no yes ok okay can could will would should shall may might must " +
    "have has had just also then than too very all any some one two up down out over into about"
  ).split(" ")
);

// Capitalised words that are not product or people names.
const NOT_NAMES = new Set(
  (
    "I I'm I've I'll I'd OK Okay Hey Hi Hello Yes No Thanks Please Sorry Mr Mrs Ms Dr " +
    "Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June " +
    "July August September October November December AM PM US UK EU TV ID"
  ).split(" ")
);

const WORD_EDGE = "[\\p{L}\\p{N}]";

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cleanPhrase(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s"'“”‘’(\[{.,!?;:]+|[\s"'“”‘’)\]}.,!?;:]+$/g, "");
}

function phraseKey(value) {
  return cleanPhrase(value).toLowerCase();
}

function newId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const list = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []);

/* ---------- Corrections ---------- */

function validateCorrection(from, to) {
  const a = cleanPhrase(from);
  const b = cleanPhrase(to);
  if (!a || !b) return "Both the heard and the corrected words are needed.";
  if (a === b) return "The correction is the same as the original.";
  if (a.split(" ").length > MAX_CORRECTION_WORDS || b.split(" ").length > MAX_CORRECTION_WORDS) {
    return `Corrections can be up to ${MAX_CORRECTION_WORDS} words. Pick the words that were misheard.`;
  }
  if (!a.includes(" ") && TOO_COMMON.has(a.toLowerCase())) {
    return `"${a}" is too common to change in every dictation. Include the word next to it.`;
  }
  if (a.length > MAX_TERM_LENGTH || b.length > MAX_TERM_LENGTH) return "That correction is too long.";
  return "";
}

// One rule per heard phrase. Rules that disagree about the same phrase are ambiguous and
// are never applied, so a later save replaces the earlier rule instead of adding a second.
function activeRules(corrections) {
  const byKey = new Map();
  const conflicted = new Set();
  for (const rule of list(corrections)) {
    const from = cleanPhrase(rule.from);
    const to = cleanPhrase(rule.to);
    if (validateCorrection(from, to)) continue;
    const key = from.toLowerCase();
    const seen = byKey.get(key);
    if (seen && seen.to !== to) conflicted.add(key);
    else if (!seen) byKey.set(key, { ...rule, from, to, key });
  }
  return [...byKey.values()].filter((rule) => !conflicted.has(rule.key)).sort((a, b) => b.from.length - a.from.length);
}

function atSentenceStart(text, offset) {
  return /(^|[.!?]["”’)]*\s+|\n\s*)$/.test(text.slice(0, offset));
}

function matchCase(to, heard, sentenceStart) {
  const first = to.charAt(0);
  const second = to.charAt(1);
  const camel = second && second === second.toUpperCase() && second !== second.toLowerCase();
  if (sentenceStart && first === first.toLowerCase() && !camel && heard.charAt(0) !== heard.charAt(0).toLowerCase()) {
    return first.toUpperCase() + to.slice(1);
  }
  return to;
}

// Once a spelling is confirmed ("Jira Assets"), the recognizer's other versions of it
// ("Jira assets", "jira-assets") are written the confirmed way too, as Dictionary words are.
// Only capitalised spellings (names, products) are used, so sentence capitals are never undone.
function applyConfirmedSpellings(text, rules, applied) {
  const named = rules.filter((rule) => /^[A-Z0-9]/.test(rule.to));
  if (!named.length) return text;
  const next = applyLexicon(text, named.map((rule) => ({ term: rule.to })));
  if (next === text) return text;
  for (const rule of named) {
    const count = (value) => value.split(rule.to).length - 1;
    if (count(next) > count(text) && !applied.some((item) => item.id === rule.id)) {
      applied.push({ id: rule.id, from: rule.from, to: rule.to });
    }
  }
  return next;
}

function applyCorrections(text, corrections) {
  const source = String(text || "");
  const rules = activeRules(corrections);
  if (!source || !rules.length) return { text: source, applied: [] };
  const byKey = new Map(rules.map((rule) => [rule.key, rule]));
  const alternatives = rules.map((rule) => rule.from.split(" ").map(escapeRegExp).join("\\s+"));
  const pattern = new RegExp(`(?<!${WORD_EDGE})(?:${alternatives.join("|")})(?!${WORD_EDGE})`, "giu");
  const applied = [];
  const next = source.replace(pattern, (heard, offset, whole) => {
    const rule = byKey.get(heard.replace(/\s+/g, " ").toLowerCase());
    if (!rule) return heard;
    // "Jira" -> "Jira Assets" must not turn an existing "Jira Assets" into "Jira Assets Assets".
    if (rule.to.toLowerCase().startsWith(rule.from.toLowerCase()) && whole.slice(offset).toLowerCase().startsWith(rule.to.toLowerCase())) {
      return heard;
    }
    const replacement = matchCase(rule.to, heard, atSentenceStart(whole, offset));
    if (replacement === heard) return heard;
    if (!applied.some((item) => item.id === rule.id)) applied.push({ id: rule.id, from: rule.from, to: rule.to });
    return replacement;
  });
  return { text: applyConfirmedSpellings(next, rules, applied), applied };
}

function upsertCorrection(corrections, from, to, now = Date.now()) {
  const a = cleanPhrase(from);
  const b = cleanPhrase(to);
  const error = validateCorrection(a, b);
  if (error) return { corrections: list(corrections), error };
  const key = a.toLowerCase();
  const next = list(corrections).filter((rule) => phraseKey(rule.from) !== key || cleanPhrase(rule.to) === b);
  const existing = next.find((rule) => phraseKey(rule.from) === key);
  if (existing) {
    existing.count = (Number(existing.count) || 0) + 1;
    existing.updatedAt = now;
  } else {
    next.unshift({ id: newId(), from: a, to: b, count: 1, applied: 0, createdAt: now, updatedAt: now });
  }
  return { corrections: next, error: "" };
}

// Word-level changes between a transcript and the user's edit, as heard -> corrected
// phrases. A single changed everyday word keeps its neighbour so the rule only fires in
// that context ("asset" alone is too broad; "Jira asset" is not).
function diffCorrections(before, after) {
  const a = String(before || "").split(/\s+/).filter(Boolean);
  const b = String(after || "").split(/\s+/).filter(Boolean);
  if (!a.length || !b.length || a.length * b.length > 250000) return [];
  const norm = (token) => cleanPhrase(token);
  const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i][j] = norm(a[i]) === norm(b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const runs = [];
  let i = 0;
  let j = 0;
  let run = null;
  const flush = () => {
    if (run) runs.push(run);
    run = null;
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && norm(a[i]) === norm(b[j])) {
      flush();
      i += 1;
      j += 1;
    } else {
      run = run || { ai: i, aj: i, bi: j, bj: j };
      if (j < b.length && (i >= a.length || dp[i][j + 1] >= dp[i + 1][j])) {
        j += 1;
        run.bj = j;
      } else {
        i += 1;
        run.aj = i;
      }
    }
  }
  flush();
  const out = [];
  for (const r of runs) {
    let { ai, aj, bi, bj } = r;
    if (aj === ai || bj === bi) continue;
    const single = aj - ai === 1 && isEnglishWord(norm(a[ai]));
    if (single && ai > 0 && bi > 0) {
      ai -= 1;
      bi -= 1;
    } else if (single && aj < a.length && bj < b.length) {
      aj += 1;
      bj += 1;
    }
    const from = cleanPhrase(a.slice(ai, aj).join(" "));
    const to = cleanPhrase(b.slice(bi, bj).join(" "));
    if (!from || !to || from === to) continue;
    if (out.some((item) => item.from.toLowerCase() === from.toLowerCase())) continue;
    out.push({ from, to, error: validateCorrection(from, to) });
  }
  return out;
}

/* ---------- Vocabulary ---------- */

function looksSensitive(token) {
  return /\d|@|:\/\/|www\.|\.(com|org|net|io)\b/i.test(token);
}

function candidateKind(token, sentenceStart) {
  if (token.length < 2 || looksSensitive(token) || NOT_NAMES.has(token)) return "";
  if (/^[A-Z]{2,6}s?$/.test(token)) return "acronym";
  if (/^[A-Za-z]+(?:[A-Z][a-z]+)+$/.test(token) && /[a-z][A-Z]/.test(token)) return "name";
  if (/^[A-Z][a-z]+(?:[-'][A-Za-z]+)?$/.test(token)) {
    if (!sentenceStart) return "name";
    return isEnglishWord(token) ? "" : "name";
  }
  if (/^[a-z]{5,}$/.test(token) && !isEnglishWord(token)) return "term";
  return "";
}

function suggestVocabulary(history, { dictionary = [], corrections = [], dismissed = [], limit = SUGGESTION_LIMIT } = {}) {
  const known = new Set([
    ...list(dictionary).map((item) => phraseKey(item.term)),
    ...list(corrections).map((rule) => phraseKey(rule.to)),
    // Misheard words from saved corrections are known mistakes, not vocabulary.
    ...list(corrections).flatMap((rule) => [phraseKey(rule.from), ...phraseKey(rule.from).split(" ")]),
    ...(Array.isArray(dismissed) ? dismissed.map(phraseKey) : []),
  ]);
  const stats = new Map();
  const note = (phrase, kind, dictationId, partOfPhrase) => {
    const key = phrase.toLowerCase();
    const entry = stats.get(key) || { term: phrase, kind, dictations: new Set(), count: 0, alone: 0 };
    entry.dictations.add(dictationId);
    entry.count += 1;
    if (!partOfPhrase) entry.alone += 1;
    stats.set(key, entry);
  };
  for (const item of list(history)) {
    const text = String(item.text || "");
    const id = String(item.id || item.at || Math.random());
    for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
      const tokens = sentence.split(/\s+/).map(cleanPhrase).filter(Boolean);
      let runWords = [];
      const endRun = () => {
        if (runWords.length >= 2 && runWords.length <= 3) note(runWords.map((word) => word.token).join(" "), "name", id, false);
        for (const word of runWords) note(word.token, word.kind, id, runWords.length >= 2 && runWords.length <= 3);
        runWords = [];
      };
      tokens.forEach((token, index) => {
        const kind = candidateKind(token, index === 0);
        if (kind === "name" || kind === "acronym") {
          runWords.push({ token, kind });
          return;
        }
        endRun();
        if (kind) note(token, kind, id, false);
      });
      endRun();
    }
  }
  return [...stats.values()]
    .filter((entry) => entry.dictations.size >= SUGGESTION_MIN_DICTATIONS && !known.has(entry.term.toLowerCase()))
    .filter((entry) => entry.term.includes(" ") || entry.alone > 0)
    .sort((x, y) => y.dictations.size - x.dictations.size || y.count - x.count || x.term.localeCompare(y.term))
    .slice(0, limit)
    .map((entry) => ({ term: entry.term, kind: entry.kind, dictations: entry.dictations.size, count: entry.count }));
}

// Dictionary words first (most used, then newest), then the corrected spellings.
function contextTerms(dictionary = [], corrections = []) {
  const terms = [];
  const seen = new Set();
  const add = (value) => {
    const term = cleanPhrase(value);
    const key = term.toLowerCase();
    if (!term || term.length > MAX_TERM_LENGTH || seen.has(key)) return;
    seen.add(key);
    terms.push(term);
  };
  list(dictionary)
    .slice()
    .sort((a, b) => (Number(b.uses) || 0) - (Number(a.uses) || 0) || (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0))
    .forEach((item) => add(item.term));
  activeRules(corrections)
    .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
    .forEach((rule) => add(rule.to));
  return terms.slice(0, MAX_CONTEXT_TERMS);
}

function containsPhrase(text, phrase) {
  const term = cleanPhrase(phrase);
  if (!term) return false;
  return new RegExp(`(?<!${WORD_EDGE})${term.split(" ").map(escapeRegExp).join("\\s+")}(?!${WORD_EDGE})`, "iu").test(text);
}

function recordUsage(dictionary, corrections, text, appliedIds = [], now = Date.now()) {
  let changed = false;
  const nextDictionary = list(dictionary).map((item) => {
    if (!containsPhrase(text, item.term)) return item;
    changed = true;
    return { ...item, uses: (Number(item.uses) || 0) + 1, lastUsedAt: now };
  });
  const nextCorrections = list(corrections).map((rule) => {
    if (!appliedIds.includes(rule.id)) return rule;
    changed = true;
    return { ...rule, applied: (Number(rule.applied) || 0) + 1, lastAppliedAt: now };
  });
  return { dictionary: nextDictionary, corrections: nextCorrections, changed };
}

/* ---------- Service ---------- */

// Every method fails safe: personalisation problems are reported through `onError` and
// dictation carries on with the unpersonalised text.
function createPersonalisation({ store, readHistory, onError = () => {} }) {
  const get = (key) => {
    try {
      return list(store.get(key));
    } catch {
      return [];
    }
  };
  const safe = (fallback, fn) => {
    try {
      return fn();
    } catch (error) {
      onError(error);
      return typeof fallback === "function" ? fallback() : fallback;
    }
  };

  return {
    contextTerms: () => safe(() => [], () => contextTerms(get("dictionary"), get("corrections"))),
    apply: (text) => safe(() => ({ text, applied: [] }), () => applyCorrections(text, get("corrections"))),
    recordUsage: (text, appliedIds) =>
      safe(null, () => {
        const result = recordUsage(get("dictionary"), get("corrections"), text, appliedIds);
        if (!result.changed) return;
        store.set("dictionary", result.dictionary);
        store.set("corrections", result.corrections);
      }),
    corrections: () => get("corrections"),
    diff: (before, after) => safe(() => [], () => diffCorrections(before, after)),
    saveCorrections: (pairs) =>
      safe(() => ({ corrections: get("corrections"), errors: ["Could not save the correction."] }), () => {
        let corrections = get("corrections");
        const errors = [];
        for (const pair of Array.isArray(pairs) ? pairs : []) {
          const result = upsertCorrection(corrections, pair && pair.from, pair && pair.to);
          if (result.error) errors.push(result.error);
          corrections = result.corrections;
        }
        store.set("corrections", corrections);
        return { corrections, errors };
      }),
    updateCorrection: (patch) =>
      safe(() => ({ corrections: get("corrections"), error: "Could not update the correction." }), () => {
        const corrections = get("corrections");
        const rule = corrections.find((item) => item.id === (patch && patch.id));
        if (!rule) return { corrections, error: "That correction no longer exists." };
        const from = cleanPhrase(patch.from ?? rule.from);
        const to = cleanPhrase(patch.to ?? rule.to);
        const error =
          validateCorrection(from, to) ||
          (corrections.some((item) => item.id !== rule.id && phraseKey(item.from) === from.toLowerCase())
            ? `There is already a correction for "${from}".`
            : "");
        if (error) return { corrections, error };
        Object.assign(rule, { from, to, updatedAt: Date.now() });
        store.set("corrections", corrections);
        return { corrections, error: "" };
      }),
    removeCorrection: (id) =>
      safe(() => get("corrections"), () => {
        const corrections = get("corrections").filter((item) => item.id !== id);
        store.set("corrections", corrections);
        return corrections;
      }),
    suggestions: () =>
      safe(() => [], () =>
        suggestVocabulary(readHistory(), {
          dictionary: get("dictionary"),
          corrections: get("corrections"),
          dismissed: store.get("vocabDismissed") || [],
        })
      ),
    approve: (term) =>
      safe(() => get("dictionary"), () => {
        const clean = cleanPhrase(term);
        const dictionary = get("dictionary");
        if (!clean || dictionary.some((item) => phraseKey(item.term) === clean.toLowerCase())) return dictionary;
        dictionary.unshift({ id: newId(), term: clean, hint: "", source: "learned", addedAt: Date.now(), uses: 0 });
        store.set("dictionary", dictionary);
        return dictionary;
      }),
    dismiss: (term) =>
      safe(null, () => {
        const dismissed = Array.isArray(store.get("vocabDismissed")) ? store.get("vocabDismissed") : [];
        if (!dismissed.some((item) => phraseKey(item) === phraseKey(term))) dismissed.push(cleanPhrase(term));
        store.set("vocabDismissed", dismissed.slice(-500));
      }),
    // Keeps the words the user typed into the Dictionary; removes everything Voxa learned.
    clear: () =>
      safe(() => get("dictionary"), () => {
        const dictionary = get("dictionary")
          .filter((item) => item.source !== "learned")
          .map(({ uses, lastUsedAt, ...item }) => item);
        store.set("dictionary", dictionary);
        store.set("corrections", []);
        store.set("vocabDismissed", []);
        return dictionary;
      }),
  };
}

module.exports = {
  createPersonalisation,
  applyCorrections,
  diffCorrections,
  validateCorrection,
  upsertCorrection,
  suggestVocabulary,
  contextTerms,
  recordUsage,
  MAX_CONTEXT_TERMS,
};
