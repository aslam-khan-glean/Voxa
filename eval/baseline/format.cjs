function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mostlyEnglish(text) {
  const letters = String(text || "").match(/\p{L}/gu) || [];
  if (!letters.length) return true;
  const latin = letters.filter((ch) => /\p{Script=Latin}/u.test(ch));
  return latin.length / letters.length >= 0.85;
}

function applySpokenPunctuation(text) {
  return text
    .replace(/\bnew paragraph\b/gi, "\n\n")
    .replace(/\b(new line|next line)\b/gi, "\n")
    .replace(/\bquestion mark\b/gi, "?")
    .replace(/\bexclamation (mark|point)\b/gi, "!")
    .replace(/\b(full stop|period)\b/gi, ".")
    .replace(/\bcomma\b/gi, ",")
    .replace(/\bcolon\b/gi, ":")
    .replace(/\bsemi[- ]?colon\b/gi, ";")
    .replace(/\b(hyphen|dash)\b/gi, " — ")
    .replace(/\b(open quote|quote)\b/gi, '"')
    .replace(/\b(close quote|end quote|unquote)\b/gi, '"')
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/([,.!?;:])(?=\S)/g, "$1 ");
}

function stripFillers(text, level) {
  if (level === "none") return text;
  let next = text.replace(/\b(um+|uh+|er+|ah+|hmm+|huh)\b[,.]?/gi, "");
  if (level === "medium") {
    next = next.replace(/\b(you know|i mean|kind of|sort of)\b[,.]?/gi, "");
  }
  return next;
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
    [/\b(lets)\b/gi, "let's"],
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
  next = next.replace(/\b([A-Za-z]{4,})\s+\1\b/gi, "$1, $1");
  return next;
}

function addCommas(text) {
  return text
    .replace(/\b(\S+\s+\S+\s+\S+\s+\S+)\s+\b(but|so|yet)\b/gi, "$1, $2")
    .replace(/\b(yes|no|okay|ok|well|however|actually)\b\s+(?=[A-Za-z])/gi, (match) => `${match.trim()}, `)
    .replace(/,\s*,/g, ",");
}

function punctuateSentences(text, style) {
  const end = style === "excited" ? "!" : ".";
  const chunks = text
    .split(/\n{2,}/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para) =>
      para
        .split(/(?<=[.!?])\s+/)
        .map((sentence) => sentence.trim())
        .filter(Boolean)
        .map((sentence) => {
          let next = sentence.replace(/\s+/g, " ").trim();
          if (!next) return "";
          const question =
            /^(who|what|when|where|why|how|is|are|am|do|does|did|can|could|would|will|should|may|might|isn't|aren't|don't|doesn't|didn't|can you|could you|would you)\b/i.test(
              next
            ) || /\b((why|how|what|where|when) (is|are|do|does|did|can|would|should)|can you|could you)\b/i.test(next);
          if (question) next = next.replace(/[.!]+$/, "") + "?";
          else if (!/[.!?]$/.test(next)) next += end;
          if (style === "very-casual") return next.charAt(0).toLowerCase() + next.slice(1);
          return next.charAt(0).toUpperCase() + next.slice(1);
        })
        .join(" ")
    );
  return chunks.join("\n\n");
}

function expandSnippets(text, snippets) {
  let next = text;
  for (const snippet of snippets || []) {
    if (!snippet.trigger || snippet.enabled === false) continue;
    next = next.replace(new RegExp(`\\b${escapeRegExp(snippet.trigger)}\\b`, "gi"), snippet.expansion || "");
  }
  return next;
}

function applyDictionary(text, dictionary) {
  let next = text;
  for (const item of dictionary || []) {
    if (!item.term) continue;
    next = next.replace(new RegExp(`\\b${escapeRegExp(item.term)}\\b`, "gi"), item.term);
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
  text = text.replace(/\s+/g, " ").trim();
  text = applyLexicon(text, options.dictionary);
  text = expandSnippets(text, options.snippets);
  text = applyDictionary(text, options.dictionary);
  text = fixSpeechSlips(text, style);
  text = addCommas(text);
  text = punctuateSentences(text, style);
  return text.replace(/[ \t]+\n/g, "\n").trim();
}

module.exports = { formatDictation, mostlyEnglish };
