#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { HARFRUST_DIR, ROOT } from "./lib/corpus.mjs";
import { StdioPool, WasmRunner, splitCommand } from "./lib/client.mjs";

const BENCH_DIR = path.join(HARFRUST_DIR, "benches");

const BENCHMARKS = [
  {
    name: "latin-prince",
    description: "Roboto Regular + The Little Prince (English)",
    font: path.join(BENCH_DIR, "fonts/Roboto-Regular.ttf"),
    textFile: path.join(BENCH_DIR, "texts/en-thelittleprince.txt"),
    options: "--no-glyph-names",
    maxLines: 400,
  },
  {
    name: "arabic-prince",
    description: "Amiri Regular + The Little Prince (Persian/Arabic)",
    font: path.join(BENCH_DIR, "fonts/Amiri-Regular.ttf"),
    textFile: path.join(BENCH_DIR, "texts/fa-thelittleprince.txt"),
    options: "--no-glyph-names --direction=rtl",
    maxLines: 400,
  },
  {
    name: "hindi-words",
    description: "Noto Sans Devanagari + Hindi word list",
    font: path.join(BENCH_DIR, "fonts/NotoSansDevanagari-Regular.ttf"),
    textFile: path.join(BENCH_DIR, "texts/hi-words.txt"),
    options: "--no-glyph-names",
    maxLines: 1000,
  },
  {
    name: "urdu-nastaliq",
    description: "Noto Nastaliq Urdu + Persian/Urdu words",
    font: path.join(BENCH_DIR, "fonts/NotoNastaliqUrdu-Regular.ttf"),
    textFile: path.join(BENCH_DIR, "texts/fa-words.txt"),
    options: "--no-glyph-names --direction=rtl",
    maxLines: 500,
  },
  {
    name: "var-serif",
    description: "Source Serif Variable (wght=600) + English words",
    font: path.join(BENCH_DIR, "fonts/SourceSerifVariable-Roman.ttf"),
    textFile: path.join(BENCH_DIR, "texts/en-words.txt"),
    options: "--no-glyph-names --variations=wght=600",
    maxLines: 1000,
  },
];

function parseArgs(argv) {
  const opts = { adapter: null, cmd: null, wasm: null, filter: null, iters: 3, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = () => argv[++i];
    if (a === "--adapter") opts.adapter = take();
    else if (a === "--cmd") opts.cmd = take();
    else if (a === "--wasm") opts.wasm = take();
    else if (a === "--filter") opts.filter = take();
    else if (a === "--iters") opts.iters = Number(take());
    else if (a === "--json") opts.json = true;
  }
  return opts;
}

function makeRunner(opts) {
  if (opts.wasm) {
    const abs = path.resolve(opts.wasm);
    const sizeBytes = fs.statSync(abs).size;
    return { label: `wasm:${path.relative(ROOT, abs)}`, sizeBytes, runner: new WasmRunner(abs) };
  }
  let cmd = opts.cmd;
  let label = opts.cmd;
  if (!cmd) {
    const adapter = opts.adapter ?? "harfrust";
    if (adapter === "harfrust") {
      cmd = path.join(ROOT, "adapters/harfrust/target/release/bloodbuzz-harfrust");
      label = "adapter:harfrust";
    } else if (adapter === "blood") {
      cmd = path.join(ROOT, "dist/bloodbuzz");
      label = "adapter:blood";
    } else if (adapter === "noop") {
      cmd = `${process.execPath} ${path.join(ROOT, "adapters/noop.mjs")}`;
      label = "adapter:noop";
    } else {
      throw new Error(`Unknown adapter: ${adapter}`);
    }
  }
  return {
    label,
    sizeBytes: null,
    runner: new StdioPool(splitCommand(cmd), { jobs: 1, timeoutMs: 30_000 }),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selected = BENCHMARKS.filter((b) => !opts.filter || b.name.includes(opts.filter));
  const { label, sizeBytes, runner } = makeRunner(opts);
  const results = [];

  try {
    for (const b of selected) {
      const lines = fs
        .readFileSync(b.textFile, "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, b.maxLines);

      const items = lines.map((text, i) => ({
        id: `${b.name}#${i}`,
        absFont: b.font,
        text,
        codepoints: Array.from(text, (c) => c.codePointAt(0)),
        options: b.options,
      }));
      const totalCodepoints = items.reduce((s, it) => s + it.codepoints.length, 0);

      // Warmup
      let errors = 0;
      await runner.runAll(items.slice(0, Math.min(20, items.length)), (_it, res) => {
        if (!res?.ok) errors += 1;
      });

      const times = [];
      let totalGlyphs = 0;
      for (let iter = 0; iter < opts.iters; iter++) {
        let glyphs = 0;
        const t0 = performance.now();
        await runner.runAll(items, (_it, res) => {
          if (!res?.ok) {
            errors += 1;
          } else if (res.output && res.output.length > 2) {
            glyphs += res.output.split("|").length;
          }
        });
        times.push(performance.now() - t0);
        totalGlyphs = glyphs;
      }

      times.sort((a, b) => a - b);
      const medianMs = times[Math.floor(times.length / 2)];
      const cpPerSec = Math.round(totalCodepoints / (medianMs / 1000));
      const glyphsPerSec = Math.round(totalGlyphs / (medianMs / 1000));

      results.push({
        name: b.name,
        lines: items.length,
        codepoints: totalCodepoints,
        glyphs: totalGlyphs,
        medianMs: Number(medianMs.toFixed(1)),
        cpPerSec,
        glyphsPerSec,
        errors,
      });
    }
  } finally {
    await runner.close();
  }

  if (opts.json) {
    console.log(JSON.stringify({ target: label, wasmBytes: sizeBytes, results }, null, 2));
    return;
  }

  console.log(`\nbloodbuzz bench  [${label}]${sizeBytes ? `  (${(sizeBytes / 1024).toFixed(1)} KiB wasm)` : ""}`);
  console.log(
    `${"benchmark".padEnd(16)} ${"lines".padStart(6)} ${"codepts".padStart(8)} ${"median".padStart(9)} ${"glyphs/s".padStart(11)} ${"errors".padStart(7)}`
  );
  console.log("-".repeat(62));
  for (const r of results) {
    console.log(
      `${r.name.padEnd(16)} ${String(r.lines).padStart(6)} ${String(r.codepoints).padStart(8)} ${(r.medianMs.toFixed(1) + " ms").padStart(9)} ${r.glyphsPerSec.toLocaleString("en-US").padStart(11)} ${String(r.errors).padStart(7)}`
    );
  }
  console.log("");
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
