import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, "../..");
export const HARFRUST_DIR = path.join(ROOT, "vendor/harfrust/harfrust");
export const CORPUS_PATH = path.join(ROOT, ".cache/corpus.jsonl");
export const BASELINES_DIR = path.join(ROOT, ".cache/baselines");

export const TIER_META = {
  T0: { label: "Primitives (cmap, classdef, basic)", order: 0 },
  T1: { label: "Core OpenType (GSUB, GPOS, GDEF, kern)", order: 1 },
  T2: { label: "Variable Fonts (fvar, avar, HVAR, VarStore)", order: 2 },
  T3: { label: "Complex Scripts (Arabic, Indic, USE, Hangul, ...)", order: 3 },
  T4: { label: "Emoji & ZWJ Clusters", order: 4 },
  T5: { label: "AAT (morx, kerx, trak)", order: 5 },
};

export const TIERS = Object.keys(TIER_META);

export function ensureCorpus() {
  if (!fs.existsSync(CORPUS_PATH)) {
    const extractor = path.join(ROOT, "scripts/extract-corpus.mjs");
    execFileSync(process.execPath, [extractor], { stdio: "inherit" });
  }
}

export function loadCorpus(filters = {}) {
  ensureCorpus();
  const raw = fs.readFileSync(CORPUS_PATH, "utf8");
  const tests = [];

  const tiers = filters.tiers?.length ? new Set(filters.tiers.map((t) => t.toUpperCase())) : null;
  const suites = filters.suites?.length ? new Set(filters.suites) : null;
  const groups = filters.groups?.length ? new Set(filters.groups) : null;
  const query = filters.filter ? filters.filter.toLowerCase() : null;

  for (const line of raw.split("\n")) {
    if (!line) continue;
    const t = JSON.parse(line);
    if (tiers && !tiers.has(t.tier)) continue;
    if (suites && !suites.has(t.suite)) continue;
    if (groups && !groups.has(t.group)) continue;
    if (query && !t.id.toLowerCase().includes(query) && !t.group.toLowerCase().includes(query)) {
      continue;
    }
    t.absFont = path.join(HARFRUST_DIR, t.font);
    tests.push(t);
  }

  if (filters.limit && filters.limit > 0) {
    return tests.slice(0, filters.limit);
  }
  return tests;
}
