#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const HARFRUST_DIR = path.join(ROOT, "vendor/harfrust/harfrust");
const SHAPING_DIR = path.join(HARFRUST_DIR, "tests/shaping");
const OUT_DIR = path.join(ROOT, ".cache");
const OUT_PATH = path.join(OUT_DIR, "corpus.jsonl");

const SUITES = [
  "aots",
  "in_house",
  "text_rendering_tests",
  "custom",
  "regressions",
];

/**
 * Parse a Rust normal string literal starting at `start` (pointing at opening `"`).
 * Returns `{ value, end }` where `end` is index right after closing `"`.
 */
function parseRustString(src, start) {
  if (src[start] !== '"') {
    throw new Error(`Expected '"' at offset ${start}, got ${JSON.stringify(src.slice(start, start + 10))}`);
  }
  let i = start + 1;
  let out = "";
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      return { value: out, end: i + 1 };
    }
    if (ch === "\\") {
      i += 1;
      const esc = src[i];
      if (esc === "\n" || esc === "\r") {
        // Line continuation: skip newline + leading whitespace
        while (i < src.length && (src[i] === "\r" || src[i] === "\n" || src[i] === " " || src[i] === "\t")) {
          i += 1;
        }
        continue;
      }
      if (esc === "\\") { out += "\\"; i += 1; continue; }
      if (esc === '"') { out += '"'; i += 1; continue; }
      if (esc === "'") { out += "'"; i += 1; continue; }
      if (esc === "n") { out += "\n"; i += 1; continue; }
      if (esc === "r") { out += "\r"; i += 1; continue; }
      if (esc === "t") { out += "\t"; i += 1; continue; }
      if (esc === "0") { out += "\0"; i += 1; continue; }
      if (esc === "x") {
        const hex = src.slice(i + 1, i + 3);
        out += String.fromCodePoint(parseInt(hex, 16));
        i += 3;
        continue;
      }
      if (esc === "u" && src[i + 1] === "{") {
        const close = src.indexOf("}", i + 2);
        if (close === -1) throw new Error(`Unterminated \\u{ escape at ${i}`);
        const hex = src.slice(i + 2, close).replace(/_/g, "");
        out += String.fromCodePoint(parseInt(hex, 16));
        i = close + 1;
        continue;
      }
      throw new Error(`Unsupported Rust escape \\${esc} at ${i}`);
    }
    out += ch;
    i += 1;
  }
  throw new Error(`Unterminated string literal starting at ${start}`);
}

function skipWsAndComments(src, i) {
  while (i < src.length) {
    if (/\s/.test(src[i])) {
      i += 1;
      continue;
    }
    if (src[i] === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      i = nl === -1 ? src.length : nl + 1;
      continue;
    }
    break;
  }
  return i;
}

/**
 * Extract all `assert_eq!(shape("font", "text", "opts"), "expected")` calls inside a test body.
 */
function extractAssertions(body) {
  const results = [];
  let idx = 0;
  while (true) {
    const pos = body.indexOf("assert_eq!", idx);
    if (pos === -1) break;
    let i = skipWsAndComments(body, pos + "assert_eq!".length);
    if (body[i] !== "(") { idx = pos + 1; continue; }
    i = skipWsAndComments(body, i + 1);
    if (!body.startsWith("shape", i)) { idx = pos + 1; continue; }
    i = skipWsAndComments(body, i + "shape".length);
    if (body[i] !== "(") { idx = pos + 1; continue; }
    i = skipWsAndComments(body, i + 1);
    if (body[i] !== '"') { idx = pos + 1; continue; }

    const fontLit = parseRustString(body, i);
    i = skipWsAndComments(body, fontLit.end);
    if (body[i] !== ",") { idx = pos + 1; continue; }
    i = skipWsAndComments(body, i + 1);
    if (body[i] !== '"') { idx = pos + 1; continue; }

    const textLit = parseRustString(body, i);
    i = skipWsAndComments(body, textLit.end);
    if (body[i] !== ",") { idx = pos + 1; continue; }
    i = skipWsAndComments(body, i + 1);
    if (body[i] !== '"') { idx = pos + 1; continue; }

    const optsLit = parseRustString(body, i);
    i = skipWsAndComments(body, optsLit.end);
    if (body[i] === ",") i = skipWsAndComments(body, i + 1);
    if (body[i] !== ")") { idx = pos + 1; continue; }
    i = skipWsAndComments(body, i + 1);
    if (body[i] !== ",") { idx = pos + 1; continue; }
    i = skipWsAndComments(body, i + 1);
    if (body[i] !== '"') { idx = pos + 1; continue; }

    const expectedLit = parseRustString(body, i);
    results.push({
      font: fontLit.value,
      text: textLit.value,
      options: optsLit.value.replace(/\s+/g, " ").trim(),
      expected: expectedLit.value,
    });
    idx = expectedLit.end;
  }
  return results;
}

/**
 * Classify a test into a hill-climb tier (T0..T5) and group name.
 */
function classify(suite, name, options) {
  const n = name.toLowerCase();

  // T5: Apple Advanced Typography (AAT: morx, kerx, trak, aat_*)
  if (
    n.startsWith("aat_") ||
    n.startsWith("morx_") ||
    n.startsWith("kerx_") ||
    n.startsWith("trak_") ||
    n.includes("_morx") ||
    n.includes("_kerx")
  ) {
    const group = n.startsWith("morx") ? "aat_morx"
      : n.startsWith("kerx") ? "aat_kerx"
      : n.startsWith("trak") ? "aat_trak"
      : n.startsWith("aat_kern") ? "aat_kern"
      : n.startsWith("aat_morx") ? "aat_morx"
      : n.startsWith("aat_kerx") ? "aat_kerx"
      : n.startsWith("aat_trak") ? "aat_trak"
      : "aat_other";
    return { tier: "T5", group };
  }

  // T4: Emoji & ZWJ cluster tests (3,800+ cases in in_house)
  if (n.startsWith("emoji")) {
    return { tier: "T4", group: "emoji" };
  }

  // T2: Variable fonts
  if (
    n.startsWith("variations") ||
    n.includes("variation") && !n.includes("variation_selector") ||
    n.startsWith("avar_") ||
    n.startsWith("gvar_") ||
    n.startsWith("hvar_") ||
    n.startsWith("cvar_") ||
    n.startsWith("cff2_") ||
    options.includes("--variations")
  ) {
    return { tier: "T2", group: "variations" };
  }

  // T0: Primitives (cmap, classdef, simple/spaces/default_ignorables)
  if (
    n.startsWith("cmap") ||
    n.startsWith("classdef") ||
    n.startsWith("simple_") ||
    n === "simple" ||
    n.startsWith("spaces_") ||
    n.startsWith("default_ignorables")
  ) {
    const group = n.startsWith("cmap") ? "cmap"
      : n.startsWith("classdef") ? "classdef"
      : "basic";
    return { tier: "T0", group };
  }

  // T3: Complex script shapers
  const scriptMatchers = [
    ["arabic", /^(arabic|sharan)/],
    ["hebrew", /^hebrew/],
    ["hangul", /^hangul/],
    ["indic", /^(indic|shknda)/],
    ["khmer", /^khmer/],
    ["myanmar", /^myanmar/],
    ["thai_lao", /^(thai|lao|sara_am)/],
    ["tibetan", /^tibetan/],
    ["mongolian", /^mongolian/],
    ["use", /^(use_|use$|shlana|shbali|vowel_constraint)/],
    ["sinhala", /^sinhala/],
    ["syriac", /^syriac/],
  ];
  for (const [group, re] of scriptMatchers) {
    if (re.test(n)) {
      return { tier: "T3", group };
    }
  }

  // T1: Core OpenType (GSUB, GPOS, GDEF, lookupflags, kerning, marks, clusters, vertical)
  let group = "ot_misc";
  if (n.startsWith("gsub")) group = "gsub";
  else if (n.startsWith("gpos")) group = "gpos";
  else if (n.startsWith("lookupflag")) group = "lookupflag";
  else if (n.startsWith("kern")) group = "kern";
  else if (n.startsWith("mark") || n.startsWith("zero_width_marks") || n.startsWith("cursive")) group = "marks_cursive";
  else if (n.startsWith("ligature")) group = "ligature";
  else if (n.startsWith("cluster") || n.startsWith("unsafe_to_concat")) group = "clusters";
  else if (n.startsWith("vertical") || n.startsWith("rotation")) group = "vertical";
  else if (n.startsWith("cff_")) group = "cff";
  else if (n.startsWith("context") || n.startsWith("feature") || n.startsWith("language")) group = "ot_layout";
  else if (suite === "regressions") group = "regressions";
  else if (suite === "custom") group = "custom";
  return { tier: "T1", group };
}

const TIER_ORDER = { T0: 0, T1: 1, T2: 2, T3: 3, T4: 4, T5: 5 };

function computeComplexity(tier, suite, codepoints, options, expected) {
  const tierWeight = (TIER_ORDER[tier] ?? 9) * 1_000_000;
  const suiteBonus = suite === "aots" ? 0 : suite === "text_rendering_tests" ? 50_000 : 100_000;
  const flagCount = options ? options.split(/\s+/).filter(Boolean).length : 0;
  const glyphCount = expected.length > 2 ? expected.split("|").length : 0;
  return tierWeight + suiteBonus + codepoints.length * 100 + flagCount * 50 + glyphCount * 10;
}

function main() {
  if (!fs.existsSync(SHAPING_DIR)) {
    console.error(`Missing ${SHAPING_DIR}. Run ./scripts/setup-vendor.sh first.`);
    process.exit(1);
  }

  const allTests = [];
  const skipped = [];

  for (const suite of SUITES) {
    const filePath = path.join(SHAPING_DIR, `${suite}.rs`);
    const src = fs.readFileSync(filePath, "utf8");

    // Split on #[test] blocks (skip #[ignore...] tests)
    const fnRe = /#\[test\]\s*((?:#\[[^\]]*\]\s*)*)fn\s+(\w+)\s*\(\s*\)\s*\{/g;
    const matches = [...src.matchAll(fnRe)];

    for (let mIdx = 0; mIdx < matches.length; mIdx++) {
      const m = matches[mIdx];
      const attrs = m[1] || "";
      const name = m[2];
      if (attrs.includes("#[ignore")) {
        skipped.push(`${suite}::${name} (#[ignore])`);
        continue;
      }
      const bodyStart = m.index + m[0].length;
      const bodyEnd = mIdx + 1 < matches.length ? matches[mIdx + 1].index : src.length;
      const body = src.slice(bodyStart, bodyEnd);

      const assertions = extractAssertions(body);
      if (assertions.length === 0) {
        skipped.push(`${suite}::${name}`);
        continue;
      }

      assertions.forEach((a, idx) => {
        const id = assertions.length === 1 ? `${suite}::${name}` : `${suite}::${name}#${idx + 1}`;
        const absFont = path.join(HARFRUST_DIR, a.font);
        if (!fs.existsSync(absFont)) {
          skipped.push(`${id} (missing font ${a.font})`);
          return;
        }
        const codepoints = Array.from(a.text, (c) => c.codePointAt(0));
        const { tier, group } = classify(suite, name, a.options);
        const complexity = computeComplexity(tier, suite, codepoints, a.options, a.expected);

        allTests.push({
          id,
          suite,
          tier,
          group,
          font: a.font,
          text: a.text,
          codepoints,
          options: a.options,
          expected: a.expected,
          complexity,
        });
      });
    }
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const lines = allTests.map((t) => JSON.stringify(t)).join("\n") + "\n";
  fs.writeFileSync(OUT_PATH, lines, "utf8");

  // Print concise summary
  const byTier = new Map();
  for (const t of allTests) {
    byTier.set(t.tier, (byTier.get(t.tier) || 0) + 1);
  }
  console.log(`Extracted ${allTests.length} shaping tests -> ${path.relative(ROOT, OUT_PATH)}`);
  for (const tier of ["T0", "T1", "T2", "T3", "T4", "T5"]) {
    console.log(`  ${tier}: ${byTier.get(tier) || 0}`);
  }
  if (skipped.length > 0) {
    console.log(`Skipped ${skipped.length} non-standard test(s): ${skipped.join(", ")}`);
  }
}

main();
