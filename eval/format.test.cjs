// Formatting and dictionary rules that must never change what the speaker said.
//   node --test eval/
const test = require("node:test");
const assert = require("node:assert/strict");
const { formatDictation } = require("../electron/format.cjs");
const { applyLexicon, contextTerms } = require("../electron/lexicon.cjs");

const DICT = ["Voxa", "Glean", "Priya", "Figma", "Kubernetes", "PostgreSQL", "Redis", "OAuth", "Salesforce", "Copilot", "Cursor", "Slack", "Notion", "Linear"].map(
  (term) => ({ term })
);
const fmt = (text, extra = {}) =>
  formatDictation(text, { cleanup: "medium", writingStyle: "casual", dictionary: DICT, snippets: [], applyLexicon, ...extra });

test("ordinary words are never turned into punctuation", () => {
  assert.equal(fmt("The trial period ends next week, so get a quote from them."), "The trial period ends next week, so get a quote from them.");
  assert.equal(fmt("Put a comma there and a dash here"), "Put a comma there and a dash here.");
});

test("meaningful phrases are kept", () => {
  assert.equal(fmt("I mean it. Let me know what kind of plan they offer."), "I mean it. Let me know what kind of plan they offer.");
  assert.equal(fmt("It lets you see what is right."), "It lets you see what is right.");
  assert.equal(fmt("I know that that is true."), "I know that that is true.");
});

test("no commas or question marks are invented", () => {
  assert.equal(fmt("It went well today. There is no time to waste."), "It went well today. There is no time to waste.");
  assert.equal(fmt("Will is coming at noon."), "Will is coming at noon.");
});

test("numbers, times and abbreviations keep their form", () => {
  assert.equal(fmt("Call me at 3:30 PM. The invoice for $1,250 is due."), "Call me at 3:30 PM. The invoice for $1,250 is due.");
  assert.equal(fmt("Call me at 3 p.m. we can talk"), "Call me at 3 p.m. we can talk.");
  assert.equal(fmt("See e.g. the U.S. office"), "See e.g. the U.S. office.");
});

test("explicit dictation commands still work", () => {
  assert.equal(fmt("first item new line second item question mark"), "First item.\nSecond item?");
  assert.equal(fmt("send it now period"), "Send it now.");
});

test("filler removal only drops fillers", () => {
  assert.equal(fmt("um so, you know, the file is uh ready"), "So, the file is ready.");
  assert.equal(fmt("um so, you know, the file is uh ready", { cleanup: "none" }), "Um so, you know, the file is uh ready.");
});

test("unpunctuated questions get a question mark", () => {
  assert.equal(fmt("what time is it"), "What time is it?");
  assert.equal(fmt("hey can you help me prepare a customer update"), "Hey can you help me prepare a customer update?");
});

test("dictionary fixes spelling of terms that were heard", () => {
  assert.equal(applyLexicon("before the Sales Force review in FIGMA", DICT), "before the Salesforce review in Figma");
  assert.equal(applyLexicon("restart the Cubernates pod and the redisk cache", DICT), "restart the Kubernetes pod and the Redis cache");
});

test("dictionary never replaces real English words", () => {
  const guard = "I need to clean this up, move the cursor, and not slack off on linear notions";
  assert.equal(applyLexicon(guard, DICT), guard);
  assert.equal(applyLexicon("we picked the copilot seat", DICT), "we picked the copilot seat");
});

test("user-provided aliases are applied", () => {
  assert.equal(applyLexicon("ping and grok later", [{ term: "ngrok", hint: "and grok" }]), "ping ngrok later");
});

test("recognizer hints come only from the user's dictionary", () => {
  assert.deepEqual(contextTerms([{ term: "Voxa" }, { term: "Voxa" }, { term: "" }]), ["Voxa"]);
  assert.deepEqual(contextTerms([]), []);
});
