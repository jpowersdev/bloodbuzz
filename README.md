<p align="center">
  <img src="./assets/icon.png" alt="bloodbuzz" width="160" />
</p>

# bloodbuzz

> **Glyphs writ in Blood.**
>
> HarfBuzz text shaping engine ported to [Blood](https://blood-lang.org) — compiled to native code and WebAssembly.

This repository contains the **differential verification harness, tiered HarfBuzz shaping corpus (6,764 tests), HarfRust reference oracle, and benchmark suite** built to hill-climb a full OpenType shaper in Blood.

## Quick Start

```bash
# 1. Fetch pinned vendor/harfrust (reference source + HarfBuzz test fonts & vectors + bench corpora)
#    and extract the 6,764-test tiered corpus into .cache/corpus.jsonl
pnpm setup

# 2. Verify the harness with the zero-dep no-op adapter (0% baseline)
pnpm score:noop

# 3. Build and run the HarfRust reference oracle (100% baseline)
pnpm build:oracle
pnpm score:oracle
pnpm bench:oracle
```

## Scoreboard & Hill-Climb Workflow

Run any shaper implementing [PROTOCOL.md](./PROTOCOL.md) (either NDJSON over stdio or the `bb_shape` WebAssembly ABI):

```bash
# Score a native Blood binary
node harness/score.mjs --cmd ./dist/bloodbuzz

# Focus on a specific tier or group, showing the 5 simplest failing cases
node harness/score.mjs --cmd ./dist/bloodbuzz --tier T0 --next 5
node harness/score.mjs --cmd ./dist/bloodbuzz --tier T1 --group gsub --next 5

# Track progress and fail fast on regressions
node harness/score.mjs --cmd ./dist/bloodbuzz --save m1
node harness/score.mjs --cmd ./dist/bloodbuzz --baseline m1

# Verify WebAssembly parity & measure .wasm size + throughput
node harness/score.mjs --wasm ./dist/bloodbuzz.wasm
node harness/bench.mjs --wasm ./dist/bloodbuzz.wasm
```

## Corpus Tiers

Extracted automatically from `vendor/harfrust/harfrust/tests/shaping/`:

- **T0 (114 tests):** Primitives — `cmap` (formats 0/4/6/10/12/14), `ClassDef`, `hmtx`, basic shaping
- **T1 (661 tests):** Core OpenType — `GDEF`, `GSUB` 1–8, `GPOS` 1–9, `LookupFlag`, marks, cursive, ligatures, `kern`, vertical, cluster levels
- **T2 (269 tests):** Variable fonts — `fvar`, `avar`, `HVAR`, `GDEF` VarStore, `rvrn`
- **T3 (1,447 tests):** Complex scripts — Arabic, Hebrew, Hangul, Thai/Lao, Indic, USE, Khmer, Myanmar, Tibetan, Mongolian
- **T4 (3,830 tests):** Emoji & ZWJ clusters
- **T5 (443 tests):** Apple Advanced Typography (`morx`, `kerx`, `trak`)

## Layout

- `harness/score.mjs` — Tiered differential test runner with `--next`, `--baseline`, `--wasm`, and `--json`
- `harness/bench.mjs` — Real-world shaping benchmarks (Latin, Arabic, Hindi, Urdu Nastaliq, Variable Serif)
- `adapters/harfrust/` — Persistent NDJSON reference oracle wrapping `vendor/harfrust`
- `adapters/noop.mjs` — Minimal 20-line NDJSON protocol reference adapter
- `scripts/setup-vendor.sh` & `scripts/extract-corpus.mjs` — Reproducible pinned corpus setup
- `PROTOCOL.md` — NDJSON stdio + WebAssembly ABI specification
- `AGENTS.md` — Autonomous hill-climb playbook for coding agents
- `src/` — Blood implementation (ready for the Blood compiler release)
