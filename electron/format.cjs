function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mostlyEnglish(text) {
  const letters = String(text || "").match(/\p{L}/gu) || [];
  if (!letters.length) return true;
  const latin = letters.filter((ch) => /\p{Script=Latin}/u.test(ch));
  return latin.length / letters.length >= 0.85;
}

// Only phrases nobody says in ordinary prose are treated as punctuation commands anywhere.
// Single words like "period", "comma" or "quote" are real words ("the trial period", "get a
// quote"), so they become punctuation only when they are the very last thing dictated.
function applySpokenPunctuation(text) {
  return text
    .replace(/\bnew paragraph\b[,.]?/gi, "\n\n")
    .replace(/\bnew line\b[,.]?/gi, "\n")
    .replace(/\bquestion mark\b/gi, "?")
    .replace(/\bexclamation (mark|point)\b/gi, "!")
    .replace(/\bfull stop\b/gi, ".")
    .replace(/\bsemi[- ]?colon\b/gi, ";")
    .replace(/\b(open quote)\b\s*/gi, '"')
    .replace(/\s*\b(close quote|end quote|unquote)\b/gi, '"')
    .replace(/\s*\b(period|comma)[.,!?]?\s*$/i, (match, word) => (word.toLowerCase() === "comma" ? "," : "."))
    .replace(/([,.!?;:])[.,]+(?=\s|$)/g, "$1")
    .replace(/[ \t]+([,.!?;:])/g, "$1")
    // No space inside abbreviations such as "p.m." or "e.g." (a dot after a single letter).
    .replace(/(?<!(?:^|[^A-Za-z])[A-Za-z])([,.!?;])(?=[A-Za-z])/g, "$1 ");
}

function stripFillers(text, level) {
  if (level === "none") return text;
  let next = text.replace(/(^|[\s,])(um+|uh+|uhm+|erm+|hmm+)\b[,.]?(?=\s|$)/gi, "$1");
  if (level === "medium") {
    // "you know" / "I mean" are only fillers when set off as an aside ("so, you know, it…");
    // "I mean it" and "kind of plan" carry meaning and are kept.
    next = next.replace(/(^|[.!?]\s+|,\s*)(you know|i mean),\s*/gi, "$1");
  }
  return next.replace(/\s+([,.!?])/g, "$1").replace(/(^|[.!?]\s+),\s*/g, "$1");
}

function fixSpeechSlips(text, style) {
  let next = text;
  const casual = style === "casual" || style === "very-casual" || style === "excited";
  const pairs = [
    [/\b(dont)\b/gi, "don't"],
    [/\b(cant)\b/gi, "can't"],
    [/\b(wont)\b/gi, "won't"],
    [/\b(isnt)\b/gi, "isn't"],
    [/\b(arent)\b/gi, "aren't"],
    [/\b(wasnt)\b/gi, "wasn't"],
    [/\b(werent)\b/gi, "weren't"],
    [/\b(doesnt)\b/gi, "doesn't"],
    [/\b(didnt)\b/gi, "didn't"],
    [/\b(hasnt)\b/gi, "hasn't"],
    [/\b(havent)\b/gi, "haven't"],
    [/\b(hadnt)\b/gi, "hadn't"],
    [/\b(couldnt)\b/gi, "couldn't"],
    [/\b(wouldnt)\b/gi, "wouldn't"],
    [/\b(shouldnt)\b/gi, "shouldn't"],
    [/\b(thats)\b/gi, "that's"],
    [/\b(whats)\b/gi, "what's"],
    [/\b(wheres)\b/gi, "where's"],
    [/\b(theres)\b/gi, "there's"],
    [/\b(heres)\b/gi, "here's"],
    [/\b(hes)\b/gi, "he's"],
    [/\b(shes)\b/gi, "she's"],
    [/\b(theyre)\b/gi, "they're"],
    [/\b(youre)\b/gi, "you're"],
    [/\b(weve)\b/gi, "we've"],
    [/\b(theyve)\b/gi, "they've"],
    [/\b(ive)\b/gi, "I've"],
    [/\b(im)\b/gi, "I'm"],
    [/\b(gonna)\b/gi, casual ? "gonna" : "going to"],
    [/\b(wanna)\b/gi, casual ? "wanna" : "want to"],
    [/\b(gotta)\b/gi, casual ? "gotta" : "have to"],
    [/\b(kinda)\b/gi, "kind of"],
    [/\b(sorta)\b/gi, "sort of"],
    [/\b(could of)\b/gi, "could have"],
    [/\b(would of)\b/gi, "would have"],
    [/\b(should of)\b/gi, "should have"],
    [/\b(can not)\b/gi, "cannot"],
  ];
  for (const [pattern, replacement] of pairs) {
    if (replacement === "gonna" || replacement === "wanna" || replacement === "gotta") continue;
    next = next.replace(pattern, replacement);
  }
  next = next.replace(/\bi\b/g, "I");
  next = next.replace(/\bI m\b/g, "I'm");
  return next;
}

// The recognizer already decides sentence punctuation from the audio; it is only filled in
// here when a sentence has none, and a recognizer's "." is never turned into "?".
function punctuateSentences(text, style) {
  const end = style === "excited" ? "!" : ".";
  return text
    .split(/(\n+)/)
    .map((para) => (para.startsWith("\n") ? (para.length > 1 ? "\n\n" : "\n") : para.trim()))
    .map((para) =>
      para.startsWith("\n")
        ? para
        : para
        .split(/(?<!(?:^|\s)(?:[A-Za-z]\.)+|\b(?:Mr|Mrs|Ms|Dr|vs|etc|St|Jr|Sr)\.)(?<=[.!?])\s+/)
        .map((sentence) => sentence.trim())
        .filter(Boolean)
        .map((sentence) => {
          let next = sentence.replace(/\s+/g, " ").trim();
          if (!next) return "";
          if (!/[.!?,;:]["”]?$/.test(next)) {
            const question =
              /^(who|what|when|where|why|how|is|are|do|does|did|can|could|would|should|isn't|aren't|don't|doesn't|didn't|won't|can't)\s+(?!if\b|that\b)\S/i.test(next) ||
              /^(hey|so|and|ok|okay)\b[, ]+(can|could|would|will|do|did|is|are) (you|we|i|they|it)\b/i.test(next);
            next += question ? "?" : end;
          }
          if (style === "very-casual") return next.charAt(0).toLowerCase() + next.slice(1);
          return next.charAt(0).toUpperCase() + next.slice(1);
        })
        .join(" ")
    )
    .join("")
    .replace(/^\n+|\n+$/g, "");
}

function expandSnippets(text, snippets) {
  let next = text;
  for (const snippet of snippets || []) {
    if (!snippet.trigger || snippet.enabled === false) continue;
    next = next.replace(new RegExp(`\\b${escapeRegExp(snippet.trigger)}\\b`, "gi"), snippet.expansion || "");
  }
  return next;
}

function formatDictation(raw, options = {}) {
  const level = options.cleanup || "medium";
  const style = options.writingStyle || "casual";
  const applyLexicon = options.applyLexicon || ((value) => value);
  let text = String(raw || "").replace(/\s+/g, " ").trim();
  if (!mostlyEnglish(text)) {
    const err = new Error("Keep the keyboard in English (ABC), then dictate again.");
    err.code = "not-english";
    err.raw = text;
    throw err;
  }
  text = applySpokenPunctuation(text);
  text = stripFillers(text, level);
  text = text.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
  text = applyLexicon(text, options.dictionary);
  text = expandSnippets(text, options.snippets);
  text = fixSpeechSlips(text, style);
  text = punctuateSentences(text, style);
  return text.replace(/[ \t]+\n/g, "\n").trim();
}

module.exports = { formatDictation, mostlyEnglish };
