#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BASELINES_DIR, ROOT, TIER_META, TIERS, loadCorpus } from "./lib/corpus.mjs";
import { StdioPool, WasmRunner, splitCommand } from "./lib/client.mjs";

function parseArgs(argv) {
  const opts = {
    adapter: null,
    cmd: null,
    wasm: null,
    tiers: [],
    suites: [],
    groups: [],
    filter: null,
    limit: 0,
    next: 5,
    jobs: Math.max(1, os.availableParallelism()),
    timeoutMs: 15_000,
    showGroups: false,
    save: null,
    baseline: null,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      return argv[++i];
    };
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--adapter") opts.adapter = take();
    else if (a === "--cmd") opts.cmd = take();
    else if (a === "--wasm") opts.wasm = take();
    else if (a === "--tier") opts.tiers.push(...take().split(",").filter(Boolean));
    else if (a === "--suite") opts.suites.push(...take().split(",").filter(Boolean));
    else if (a === "--group") opts.groups.push(...take().split(",").filter(Boolean));
    else if (a === "--filter") opts.filter = take();
    else if (a === "--limit") opts.limit = Number(take());
    else if (a === "--next") opts.next = Number(take());
    else if (a === "--jobs" || a === "-j") opts.jobs = Number(take());
    else if (a === "--timeout") opts.timeoutMs = Number(take());
    else if (a === "--groups") opts.showGroups = true;
    else if (a === "--save") opts.save = take();
    else if (a === "--baseline") opts.baseline = take();
    else if (a === "--json") opts.json = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return opts;
}

function usage() {
  console.log(`Usage: node harness/score.mjs [options]

Target (pick one):
  --adapter <name>     Built-in adapter: harfrust | noop | blood
  --cmd "<command>"    Custom NDJSON stdio worker command (see PROTOCOL.md)
  --wasm <file.wasm>   WebAssembly module implementing bb_shape ABI

Filtering:
  --tier T0,T1         Filter by tier (T0..T5)
  --suite <name>       Filter by suite (aots, in_house, text_rendering_tests, custom, regressions)
  --group <name>       Filter by group (cmap, gsub, gpos, arabic, indic, use, emoji, ...)
  --filter <substr>    Case-insensitive substring match on test id or group
  --limit <n>          Cap number of tests run

Hill-climb workflow:
  --next <n>           Show N simplest failing tests (default: 5; 0 to hide)
  --groups             Print per-group pass breakdown
  --save <name>        Save pass/fail snapshot to .cache/baselines/<name>.json
  --baseline <name>    Compare against a saved snapshot (flags regressions!)
  --jobs, -j <n>       Worker concurrency (default: CPU count)
  --json               Emit machine-readable JSON report
`);
}

function resolveRunner(opts) {
  if (opts.wasm) {
    const abs = path.resolve(opts.wasm);
    if (!fs.existsSync(abs)) throw new Error(`WASM file not found: ${abs}`);
    return { label: `wasm:${path.relative(ROOT, abs)}`, runner: new WasmRunner(abs) };
  }

  let cmdStr = opts.cmd;
  let label = opts.cmd;
  if (!cmdStr) {
    const adapter = opts.adapter ?? "noop";
    if (adapter === "noop") {
      cmdStr = `${process.execPath} ${path.join(ROOT, "adapters/noop.mjs")}`;
      label = "adapter:noop";
    } else if (adapter === "harfrust") {
      const bin = path.join(ROOT, "adapters/harfrust/target/release/bloodbuzz-harfrust");
      if (!fs.existsSync(bin)) {
        throw new Error(
          `HarfRust oracle binary not built yet. Run: pnpm build:oracle`
        );
      }
      cmdStr = bin;
      label = "adapter:harfrust";
    } else if (adapter === "blood") {
      const bin = path.join(ROOT, "dist/bloodbuzz");
      if (!fs.existsSync(bin)) {
        throw new Error(`Blood binary not found at ${bin}. Build it or pass --cmd "<command>".`);
      }
      cmdStr = bin;
      label = "adapter:blood";
    } else {
      throw new Error(`Unknown adapter "${adapter}". Use harfrust | noop | blood or --cmd.`);
    }
  }

  return {
    label,
    runner: new StdioPool(splitCommand(cmdStr), {
      jobs: opts.jobs,
      timeoutMs: opts.timeoutMs,
    }),
  };
}

function bar(passed, total, width = 22) {
  if (total === 0) return " ".repeat(width);
  const filled = Math.round((passed / total) * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

function pct(passed, total) {
  if (total === 0) return "  0.00%";
  return `${((passed / total) * 100).toFixed(2).padStart(6)}%`;
}

function firstDiffToken(expected, actual) {
  if (!actual) return null;
  const strip = (s) => (s.startsWith("[") && s.endsWith("]") ? s.slice(1, -1) : s);
  const a = strip(expected).split("|");
  const b = strip(actual).split("|");
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) {
      return { index: i, expected: a[i] ?? "<missing>", actual: b[i] ?? "<missing>" };
    }
  }
  return null;
}

function formatCodepoints(cps) {
  const shown = cps.slice(0, 16).map((c) => `U+${c.toString(16).toUpperCase().padStart(4, "0")}`);
  return cps.length > 16 ? `${shown.join(" ")} ... (+${cps.length - 16})` : shown.join(" ");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    usage();
    process.exit(0);
  }

  const tests = loadCorpus({
    tiers: opts.tiers,
    suites: opts.suites,
    groups: opts.groups,
    filter: opts.filter,
    limit: opts.limit,
  });

  if (tests.length === 0) {
    console.error("No tests matched the given filters.");
    process.exit(1);
  }

  const { label, runner } = resolveRunner(opts);

  let baseline = null;
  if (opts.baseline) {
    const bPath = path.join(BASELINES_DIR, `${opts.baseline}.json`);
    if (!fs.existsSync(bPath)) throw new Error(`Baseline not found: ${bPath}`);
    baseline = JSON.parse(fs.readFileSync(bPath, "utf8"));
  }

  const t0 = performance.now();
  const passedIds = [];
  const failures = [];
  const byTier = Object.fromEntries(TIERS.map((t) => [t, { passed: 0, total: 0 }]));
  const byGroup = new Map();

  try {
    await runner.runAll(tests, (test, res) => {
      byTier[test.tier].total += 1;
      let g = byGroup.get(test.group);
      if (!g) {
        g = { tier: test.tier, passed: 0, total: 0 };
        byGroup.set(test.group, g);
      }
      g.total += 1;

      const actual = res && res.ok ? String(res.output ?? "").trim() : null;
      if (actual !== null && actual === test.expected) {
        passedIds.push(test.id);
        byTier[test.tier].passed += 1;
        g.passed += 1;
      } else {
        failures.push({
          test,
          actual,
          error: res && !res.ok ? (res.error ?? "unknown error") : null,
        });
      }
    });
  } finally {
    await runner.close();
  }

  const elapsedMs = performance.now() - t0;
  const total = tests.length;
  const passed = passedIds.length;

  let regressions = [];
  let fixed = [];
  if (baseline) {
    const prevSet = new Set(baseline.passedIds ?? []);
    const currSet = new Set(passedIds);
    const ranSet = new Set(tests.map((t) => t.id));
    for (const id of prevSet) {
      if (ranSet.has(id) && !currSet.has(id)) regressions.push(id);
    }
    for (const id of currSet) {
      if (!prevSet.has(id)) fixed.push(id);
    }
  }

  if (opts.save) {
    fs.mkdirSync(BASELINES_DIR, { recursive: true });
    const snap = {
      savedAt: new Date().toISOString(),
      target: label,
      total,
      passed,
      byTier,
      passedIds,
    };
    fs.writeFileSync(path.join(BASELINES_DIR, `${opts.save}.json`), JSON.stringify(snap, null, 2));
  }

  failures.sort((a, b) => a.test.complexity - b.test.complexity || a.test.id.localeCompare(b.test.id));

  if (opts.json) {
    console.log(JSON.stringify({
      target: label,
      elapsedMs: Math.round(elapsedMs),
      passed,
      total,
      passRate: total ? passed / total : 0,
      byTier,
      byGroup: Object.fromEntries(byGroup),
      regressions,
      fixedCount: fixed.length,
      nextFailures: failures.slice(0, opts.next).map((f) => ({
        id: f.test.id,
        tier: f.test.tier,
        group: f.test.group,
        font: f.test.font,
        options: f.test.options,
        codepoints: f.test.codepoints,
        expected: f.test.expected,
        actual: f.actual,
        error: f.error,
        firstDiff: firstDiffToken(f.test.expected, f.actual),
      })),
    }, null, 2));
    process.exit(regressions.length > 0 ? 2 : 0);
  }

  const rate = ((total / (elapsedMs / 1000)) || 0).toFixed(0);
  console.log(`\nbloodbuzz score  [${label}]`);
  console.log(`Total: ${passed} / ${total} (${pct(passed, total).trim()}) in ${(elapsedMs / 1000).toFixed(2)}s (${rate} tests/s)`);

  if (baseline) {
    const delta = fixed.length - regressions.length;
    const sign = delta >= 0 ? "+" : "";
    console.log(
      `vs baseline "${opts.baseline}": ${sign}${delta} net (+${fixed.length} fixed, -${regressions.length} regressed)`
    );
  }

  console.log("\nTiers:");
  for (const tier of TIERS) {
    const st = byTier[tier];
    if (st.total === 0) continue;
    let deltaStr = "";
    if (baseline?.byTier?.[tier]) {
      const d = st.passed - baseline.byTier[tier].passed;
      if (d !== 0) deltaStr = ` (${d > 0 ? "+" : ""}${d})`;
    }
    console.log(
      `  ${tier}  ${bar(st.passed, st.total)}  ${String(st.passed).padStart(4)}/${String(st.total).padEnd(4)} ${pct(st.passed, st.total)}${deltaStr}  ${TIER_META[tier].label}`
    );
  }

  if (opts.showGroups || opts.tiers.length > 0) {
    console.log("\nGroups:");
    const rows = [...byGroup.entries()].sort(
      (a, b) => TIER_META[a[1].tier].order - TIER_META[b[1].tier].order || a[0].localeCompare(b[0])
    );
    for (const [name, st] of rows) {
      console.log(
        `  [${st.tier}] ${name.padEnd(18)} ${String(st.passed).padStart(4)}/${String(st.total).padEnd(4)} ${pct(st.passed, st.total)}`
      );
    }
  }

  if (regressions.length > 0) {
    console.log(`\nREGRESSIONS (${regressions.length}):`);
    for (const id of regressions.slice(0, 15)) console.log(`  - ${id}`);
    if (regressions.length > 15) console.log(`  ... (+${regressions.length - 15} more)`);
  }

  if (opts.next > 0 && failures.length > 0) {
    const slice = failures.slice(0, opts.next);
    console.log(`\nNext ${slice.length} simplest failing test(s):`);
    for (const f of slice) {
      const t = f.test;
      console.log(`  • ${t.id}  [${t.tier}/${t.group}]`);
      console.log(`      font:       ${t.font}`);
      if (t.options) console.log(`      options:    ${t.options}`);
      console.log(`      codepoints: ${formatCodepoints(t.codepoints)}`);
      console.log(`      expected:   ${t.expected}`);
      if (f.error) {
        console.log(`      error:      ${f.error}`);
      } else {
        console.log(`      actual:     ${f.actual}`);
        const diff = firstDiffToken(t.expected, f.actual);
        if (diff) {
          console.log(`      first diff: glyph[${diff.index}] expected "${diff.expected}" got "${diff.actual}"`);
        }
      }
    }
  }

  if (opts.save) {
    console.log(`\nSaved snapshot -> .cache/baselines/${opts.save}.json`);
  }
  console.log("");

  if (regressions.length > 0) process.exit(2);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
