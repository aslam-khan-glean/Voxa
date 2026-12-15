// Personalisation: corrections, vocabulary suggestions and recognizer hints.
//   node --test eval/
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  createPersonalisation,
  applyCorrections,
  diffCorrections,
  upsertCorrection,
  suggestVocabulary,
  contextTerms,
} = require("../electron/personalisation.cjs");

const rule = (from, to, extra = {}) => ({ id: `${from}->${to}`, from, to, count: 1, ...extra });

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (key) => data[key], set: (key, value) => (data[key] = value), data };
}

test("a saved correction is applied with word boundaries and punctuation kept", () => {
  const rules = [rule("Jira asset", "Jira Assets")];
  assert.equal(applyCorrections("Let's discuss Jira asset tomorrow.", rules).text, "Let's discuss Jira Assets tomorrow.");
  assert.equal(applyCorrections("Is the jira asset ready?", rules).text, "Is the Jira Assets ready?");
  assert.equal(applyCorrections("Check (Jira asset), then reply.", rules).text, "Check (Jira Assets), then reply.");
  assert.equal(applyCorrections("Jira  asset is live.", rules).text, "Jira Assets is live.");
});

test("corrections never touch other words or parts of words", () => {
  const rules = [rule("Jira asset", "Jira Assets"), rule("cubernetes", "Kubernetes")];
  assert.equal(applyCorrections("The Jira assetmanager and the Jira assetsync job.", rules).text, "The Jira assetmanager and the Jira assetsync job.");
  assert.equal(applyCorrections("Cubernetesish is not a word.", rules).text, "Cubernetesish is not a word.");
  assert.equal(applyCorrections("We already use Jira Assets daily.", rules).text, "We already use Jira Assets daily.");
});

test("a confirmed name is also fixed when the recognizer only gets its case or spacing wrong", () => {
  const rules = [rule("Jared assets", "Jira Assets")];
  assert.equal(applyCorrections("Let's discuss Jira assets tomorrow.", rules).text, "Let's discuss Jira Assets tomorrow.");
  assert.equal(applyCorrections("Let's discuss jira-assets tomorrow.", rules).text, "Let's discuss Jira Assets tomorrow.");
  assert.equal(applyCorrections("Let's discuss Jira Assets tomorrow.", rules).applied.length, 0);
});

test("an expansion is not applied again to text that is already correct", () => {
  const rules = [rule("Jira", "Jira Assets")];
  assert.equal(applyCorrections("Open Jira Assets now.", rules).text, "Open Jira Assets now.");
  assert.equal(applyCorrections("Open Jira now.", rules).text, "Open Jira Assets now.");
});

test("capitalisation follows the sentence without breaking deliberate casing", () => {
  assert.equal(applyCorrections("Kubectl get pods. Then kubectl logs.", [rule("kubectl", "kube control")]).text, "Kube control get pods. Then kube control logs.");
  assert.equal(applyCorrections("I phone works. Buy an I phone.", [rule("I phone", "iPhone")]).text, "iPhone works. Buy an iPhone.");
});

test("conflicting or too-common rules are not applied", () => {
  const conflicting = [rule("glean", "Glean"), rule("glean", "GLEAN")];
  assert.equal(applyCorrections("We use glean.", conflicting).text, "We use glean.");
  assert.equal(applyCorrections("Send it to me.", [rule("to", "two")]).text, "Send it to me.");
  assert.match(upsertCorrection([], "the", "a").error, /too common/);
});

test("the raw text is not modified and applied rules are reported", () => {
  const raw = "Let's discuss Jira asset tomorrow.";
  const result = applyCorrections(raw, [rule("Jira asset", "Jira Assets")]);
  assert.equal(raw, "Let's discuss Jira asset tomorrow.");
  assert.deepEqual(result.applied, [{ id: "Jira asset->Jira Assets", from: "Jira asset", to: "Jira Assets" }]);
  assert.deepEqual(applyCorrections(raw, []).applied, []);
});

test("saving the same correction again counts it instead of duplicating it", () => {
  let { corrections } = upsertCorrection([], "Jira asset", "Jira Assets", 1);
  ({ corrections } = upsertCorrection(corrections, "jira asset", "Jira Assets", 2));
  assert.equal(corrections.length, 1);
  assert.equal(corrections[0].count, 2);
  assert.equal(corrections[0].updatedAt, 2);
  ({ corrections } = upsertCorrection(corrections, "Jira asset", "JIRA Assets", 3));
  assert.equal(corrections.length, 1);
  assert.equal(corrections[0].to, "JIRA Assets");
});

test("an edit becomes a heard -> corrected phrase, with context for everyday words", () => {
  assert.deepEqual(
    diffCorrections("Let's discuss Jira asset tomorrow.", "Let's discuss Jira Assets tomorrow.").map(({ from, to }) => ({ from, to })),
    [{ from: "Jira asset", to: "Jira Assets" }]
  );
  assert.deepEqual(
    diffCorrections("Deploy it on cubernetes today.", "Deploy it on Kubernetes today.").map(({ from, to }) => ({ from, to })),
    [{ from: "cubernetes", to: "Kubernetes" }]
  );
  assert.deepEqual(diffCorrections("Hello there.", "Hello there!"), []);
  assert.deepEqual(diffCorrections("Hello there.", "Hello there. Extra words added."), []);
});

test("recurring uncommon words are suggested, not saved, and common words are ignored", () => {
  const history = [
    { id: 1, text: "Please file it in Jira Assets and ping Priya on Slack." },
    { id: 2, text: "The Jira Assets import failed, so I asked Priya about the API." },
    { id: 3, text: "Our kubectl script calls the API again. Call me on 555 0100." },
    { id: 4, text: "Run kubectl again on Monday. My email is a@b.com." },
  ];
  const terms = suggestVocabulary(history, { dictionary: [{ term: "Slack" }] }).map((s) => s.term);
  assert.ok(terms.includes("Jira Assets"));
  assert.ok(terms.includes("Priya"));
  assert.ok(terms.includes("API"));
  assert.ok(terms.includes("kubectl"));
  for (const word of ["Slack", "Monday", "Please", "The", "555", "a@b.com", "again", "Jira", "Assets"]) {
    assert.ok(!terms.includes(word), `${word} should not be suggested`);
  }
  assert.ok(!suggestVocabulary(history, { dismissed: ["priya"] }).some((s) => s.term === "Priya"));
  const misheard = [{ id: 1, text: "Ask Jared about it." }, { id: 2, text: "Then Jared replied." }];
  assert.ok(suggestVocabulary(misheard).some((s) => s.term === "Jared"));
  assert.ok(!suggestVocabulary(misheard, { corrections: [rule("Jared assets", "Jira Assets")] }).some((s) => s.term === "Jared"));
});

test("recognizer hints put Dictionary words first, skip duplicates and stay within 100", () => {
  const dictionary = [{ term: "Confluence", uses: 1 }, { term: "Kubernetes", uses: 5 }];
  const corrections = [rule("Jira asset", "Jira Assets", { count: 3 }), rule("cubernetes", "Kubernetes")];
  assert.deepEqual(contextTerms(dictionary, corrections), ["Kubernetes", "Confluence", "Jira Assets"]);
  const many = Array.from({ length: 150 }, (_, i) => ({ term: `Term${i}` }));
  assert.equal(contextTerms(many, corrections).length, 100);
});

test("deleting a word or correction removes it from hints and from correcting", () => {
  const store = memoryStore({ dictionary: [{ id: "d1", term: "Atlassian" }], corrections: [] });
  const personal = createPersonalisation({ store, readHistory: () => [] });
  personal.saveCorrections([{ from: "Jira asset", to: "Jira Assets" }]);
  assert.deepEqual(personal.contextTerms(), ["Atlassian", "Jira Assets"]);
  const id = personal.corrections()[0].id;
  personal.removeCorrection(id);
  store.set("dictionary", []);
  assert.deepEqual(personal.contextTerms(), []);
  assert.equal(personal.apply("Let's discuss Jira asset.").text, "Let's discuss Jira asset.");
});

test("learning data persists in the settings file across restarts", () => {
  const Store = require("electron-store");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "voxa-personal-"));
  try {
    const first = createPersonalisation({ store: new Store({ cwd, name: "settings" }), readHistory: () => [] });
    first.saveCorrections([{ from: "Jira asset", to: "Jira Assets" }]);
    first.approve("Atlassian");
    const second = createPersonalisation({ store: new Store({ cwd, name: "settings" }), readHistory: () => [] });
    assert.equal(second.corrections()[0].to, "Jira Assets");
    assert.deepEqual(second.contextTerms(), ["Atlassian", "Jira Assets"]);
    assert.equal(second.apply("Discuss Jira asset.").text, "Discuss Jira Assets.");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("broken learning data never stops dictation", () => {
  const errors = [];
  const broken = { get: () => { throw new Error("disk error"); }, set: () => { throw new Error("disk error"); } };
  const personal = createPersonalisation({ store: broken, readHistory: () => { throw new Error("no history"); }, onError: (e) => errors.push(e) });
  assert.deepEqual(personal.apply("Hello there."), { text: "Hello there.", applied: [] });
  assert.deepEqual(personal.contextTerms(), []);
  assert.deepEqual(personal.suggestions(), []);
  personal.recordUsage("Hello there.", []);
  const garbled = createPersonalisation({ store: memoryStore({ corrections: "garbage", dictionary: [null, 7, { term: 5 }] }), readHistory: () => [] });
  assert.equal(garbled.apply("Hello there.").text, "Hello there.");
  assert.ok(Array.isArray(garbled.contextTerms()));
  assert.ok(errors.length > 0);
});

test("usage counts update only for words that were actually dictated", () => {
  const store = memoryStore({ dictionary: [{ id: "d1", term: "Confluence" }, { id: "d2", term: "Atlassian" }], corrections: [rule("Jira asset", "Jira Assets")] });
  const personal = createPersonalisation({ store, readHistory: () => [] });
  personal.recordUsage("Open Confluence and Jira Assets.", ["Jira asset->Jira Assets"]);
  assert.equal(store.data.dictionary[0].uses, 1);
  assert.equal(store.data.dictionary[1].uses, undefined);
  assert.equal(store.data.corrections[0].applied, 1);
});
