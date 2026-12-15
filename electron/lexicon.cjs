const fs = require("fs");

const MAX_CONTEXT_TERMS = 100;
const WORD_LIST = "/usr/share/dict/words";
// The system list is a 1934 dictionary; these are everyday modern words it lacks, so they
// are never mistaken for misheard dictionary terms.
const MODERN_WORDS = [
  "email", "emails", "online", "offline", "website", "websites", "app", "apps", "login", "logout",
  "okay", "ok", "internet", "smartphone", "laptop", "laptops", "username", "password", "passwords",
  "wifi", "blog", "podcast", "video", "videos", "chatbot", "startup", "startups", "dashboard",
  "dashboards", "workflow", "workflows", "upload", "download", "uploads", "downloads", "inbox",
  "deadline", "deadlines", "weekend", "weekends", "feedback", "onboarding", "signup", "checkout",
  "teammate", "teammates", "screenshot", "screenshots", "texting", "texted", "googled", "zoom",
];

let englishWords = null;
function isEnglishWord(word) {
  if (englishWords === null) {
    englishWords = new Set(MODERN_WORDS);
    try {
      for (const line of fs.readFileSync(WORD_LIST, "utf8").split("\n")) {
        if (line && line === line.toLowerCase()) englishWords.add(line);
      }
    } catch {
      englishWords = null;
      return true;
    }
  }
  const w = word.toLowerCase();
  if (englishWords.has(w)) return true;
  // Inflected forms of listed words (plurals, past tense, -ing) are English too.
  return [/s$/, /es$/, /ed$/, /d$/, /ing$/, /'s$/].some((suffix) => suffix.test(w) && englishWords.has(w.replace(suffix, "")));
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compact(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Rough sound-alike key: spelling differences that sound the same should not count as edits.
function soundKey(text) {
  return compact(text)
    .replace(/ph/g, "f")
    .replace(/ck/g, "k")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    .replace(/q/g, "k")
    .replace(/z/g, "s")
    .replace(/x/g, "ks")
    .replace(/(.)\1+/g, "$1");
}

function editDistance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const up = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length];
}

function entries(dictionary) {
  return Array.isArray(dictionary) ? dictionary.filter((item) => item && typeof item === "object") : [];
}

function userTerms(dictionary) {
  return [...new Set(entries(dictionary).map((item) => String(item.term || "").trim()).filter(Boolean))];
}

// Only the user's own Dictionary is sent to the recognizer as hints.
function contextTerms(dictionary = []) {
  return userTerms(dictionary).slice(0, MAX_CONTEXT_TERMS);
}

function replaceAliases(text, dictionary) {
  let next = text;
  for (const item of entries(dictionary)) {
    if (!item.term) continue;
    const aliases = String(item.hint || "")
      .split(/[,/]/)
      .map((part) => part.trim())
      .filter(Boolean);
    for (const alias of aliases) {
      next = next.replace(new RegExp(`\\b${escapeRegExp(alias)}\\b`, "gi"), item.term);
    }
  }
  return next;
}

// "Sales Force", "Post-greSQL" or "FIGMA" are the dictionary term written differently: same
// letters, different spacing, hyphens or case. A lone lowercase English word (e.g. "glean",
// "cursor") is left alone because it is just as likely to be the ordinary word.
function fixSpelling(text, terms) {
  let next = text;
  for (const term of terms) {
    const key = compact(term);
    if (key.length < 3) continue;
    const letters = key.split("").map(escapeRegExp).join("[\\s\\-.]*");
    next = next.replace(new RegExp(`\\b${letters}\\b`, "gi"), (heard) => {
      if (heard === term) return heard;
      const singleWord = !/[\s\-.]/.test(heard);
      if (singleWord && heard === heard.toLowerCase() && isEnglishWord(heard)) return heard;
      return term;
    });
  }
  return next;
}

// A word the recognizer produced that is not English but sounds almost exactly like a
// dictionary term ("Cubernates", "redisk") is corrected to that term. Real English words are
// never replaced, so a term cannot appear where the speaker said something else.
function fixNearMisses(text, terms) {
  const candidates = terms
    .filter((term) => !/\s/.test(term) && compact(term).length >= 4)
    .map((term) => ({ term, key: soundKey(term) }));
  if (!candidates.length) return text;
  return text.replace(/[A-Za-z][A-Za-z'-]*[A-Za-z]/g, (heard) => {
    if (compact(heard).length < 4 || isEnglishWord(heard)) return heard;
    const key = soundKey(heard);
    let best = null;
    for (const c of candidates) {
      if (c.key[0] !== key[0] || Math.abs(c.key.length - key.length) > 2) continue;
      const distance = editDistance(key, c.key);
      const allowed = c.key.length >= 8 ? 2 : 1;
      if (distance <= allowed && (!best || distance < best.distance)) best = { term: c.term, distance };
    }
    return best ? best.term : heard;
  });
}

function applyLexicon(text, dictionary = []) {
  const terms = userTerms(dictionary);
  let next = replaceAliases(String(text || ""), dictionary);
  next = fixSpelling(next, terms);
  next = fixNearMisses(next, terms);
  return next;
}

module.exports = { contextTerms, applyLexicon, isEnglishWord };
