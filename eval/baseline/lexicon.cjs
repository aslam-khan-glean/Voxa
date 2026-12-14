const TERMS = [
  "ngrok",
  "Cursor",
  "Glean",
  "Slack",
  "Wispr",
  "Voxa",
  "GitHub",
  "GitLab",
  "OAuth",
  "Postgres",
  "PostgreSQL",
  "Kubernetes",
  "kubectl",
  "TypeScript",
  "JavaScript",
  "Next.js",
  "Node.js",
  "Tauri",
  "Electron",
  "macOS",
  "iTerm",
  "VS Code",
  "GraphQL",
  "Redis",
  "Docker",
  "Kubernetes",
  "AWS",
  "GCP",
  "S3",
  "SSH",
  "API",
  "LLM",
  "OpenAI",
  "Anthropic",
];

const PHONETIC = [
  ["ngrok", ["enbra", "enbro", "enbrock", "enbrok", "engrok", "in grok", "en grok", "and grok", "n grok", "end rock"]],
  ["Cursor", ["curser", "cursor"]],
  ["Glean", ["gleen", "gline"]],
  ["GitHub", ["git hub", "github"]],
  ["OAuth", ["oauth", "o auth"]],
  ["TypeScript", ["type script", "typescript"]],
  ["JavaScript", ["java script", "javascript"]],
  ["Postgres", ["post gres", "postgres", "postgress"]],
  ["Kubernetes", ["koober netes", "kuber netes", "cooper netes"]],
];

function contextTerms(dictionary = []) {
  const fromUser = (dictionary || []).map((item) => item.term).filter(Boolean);
  return [...new Set([...fromUser, ...TERMS])].slice(0, 80);
}

function applyLexicon(text, dictionary = []) {
  let next = String(text || "");
  for (const [canonical, aliases] of PHONETIC) {
    for (const alias of aliases) {
      next = next.replace(new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), canonical);
    }
  }
  for (const item of dictionary || []) {
    if (!item.term) continue;
    const aliases = String(item.hint || "")
      .split(/[,/]/)
      .map((part) => part.trim())
      .filter(Boolean);
    for (const alias of aliases) {
      next = next.replace(new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), item.term);
    }
    next = next.replace(new RegExp(`\\b${item.term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), item.term);
  }
  return next;
}

module.exports = { TERMS, PHONETIC, contextTerms, applyLexicon };
