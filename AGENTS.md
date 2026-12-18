# AGENTS.md — bloodbuzz Hill-Climb Guide

`bloodbuzz` is a port of the HarfBuzz OpenType text shaping engine to the **Blood** programming language (targeting both native binaries and WebAssembly), verified continuously against 6,764 official HarfBuzz shaping tests.

## Core Rules

1. **Follow `vendor/harfrust` as the clean reference implementation.**
   - Read `vendor/harfrust/harfrust/src/` instead of guessing OpenType / HarfBuzz behavior.
   - For any tricky mismatch, run the compiled `harfrust` oracle or `hr-shape --trace` to inspect every GSUB/GPOS/reordering step.
2. **Climb strictly via the scoreboard — never regress.**
   - Save a baseline snapshot (`--save current`) whenever you finish a milestone.
   - Run with `--baseline current` before committing; exit code `2` indicates a regression on a previously passing test.
3. **Never hardcode test cases, font hashes, or expected outputs.**
   - Every fix must implement real OpenType / Unicode / shaping semantics.
4. **Keep the core pure & Wasm-clean.**
   - Keep `src/` free of filesystem/OS dependencies inside the shaping core: take raw font bytes `&[u8]` + buffer input, return shaped glyphs.
   - Keep CLI stdio NDJSON framing in a thin native entrypoint (`src/cli.*`) and the linear-memory exports (`bb_alloc`, `bb_free`, `bb_shape`) in a thin Wasm entrypoint (`src/wasm.*`). See [PROTOCOL.md](./PROTOCOL.md).

## Feedback Loop Commands

```bash
# 1. Setup vendor/harfrust & extract 6,764 tiered tests (once)
pnpm setup

# 2. Build the Rust HarfRust reference oracle (once)
pnpm build:oracle
pnpm score:oracle          # Verify oracle scores 100%

# 3. Tight hill-climb loop on your current tier
node harness/score.mjs --adapter blood --tier T0 --next 5
node harness/score.mjs --adapter blood --tier T1 --group gsub --next 5

# 4. Regression check against saved snapshot
node harness/score.mjs --adapter blood --baseline current
node harness/score.mjs --adapter blood --save current

# 5. WebAssembly parity check (PROTOCOL.md §2)
node harness/score.mjs --wasm dist/bloodbuzz.wasm

# 6. Throughput & binary-size benchmarks
node harness/bench.mjs --adapter harfrust
node harness/bench.mjs --adapter blood
node harness/bench.mjs --wasm dist/bloodbuzz.wasm
```

## Hill-Climb Ladder (Tiers -> Reference Modules)

Climb tiers in order; within each tier, use `--next 5` to attack the simplest failing test first.

| Tier | Scope | Tests | Primary `vendor/harfrust/harfrust/src/` Reference |
| ---- | ----- | ----- | ------------------------------------------------- |
| **T0** | SFNT reader, `cmap` (0/4/6/10/12/14), `ClassDef` (1/2), `hmtx`/`head`/`hhea`/`maxp`, `post` glyph names, basic buffer & `hb-shape` formatter | 114 | `buffer.rs`, `shaper_font.rs`, `normalize.rs` |
| **T1** | Core OpenType layout: `GDEF`, `GSUB` lookups 1–8, `GPOS` lookups 1–9, `LookupFlag`, marks/cursive/ligatures, `kern`, vertical, cluster levels 0–3, `unsafe_to_concat` | 661 | `ot/layout.rs`, `ot/gsub/`, `ot/gpos/`, `ot/shaper.rs`, `plan.rs`, `planner.rs`, `fallback.rs` |
| **T2** | Variable fonts: `fvar`, `avar`, `HVAR`, `VVAR`, `MVAR`, `GDEF` ItemVariationStore, `rvrn` feature variations | 269 | `scale.rs`, `shaper_font.rs`, `ot/feature_variations.rs` |
| **T3** | Complex script shapers (parallelizable per script): Arabic, Hebrew, Hangul, Thai/Lao, Indic, USE, Khmer, Myanmar, Tibetan, Mongolian | 1,447 | `ot/shaper_arabic*.rs`, `ot/shaper_hebrew.rs`, `ot/shaper_hangul.rs`, `ot/shaper_thai.rs`, `ot/shaper_indic*.rs`, `ot/shaper_use*.rs`, `ot/shaper_khmer*.rs`, `ot/shaper_myanmar*.rs`, `unicode/` |
| **T4** | Emoji & ZWJ cluster segmentation | 3,830 | `unicode/`, `buffer.rs`, `normalize.rs` |
| **T5** | Apple Advanced Typography (`morx`, `kerx`, `trak`, `feat`, `ltag`) | 443 | `aat/` |

## First-Day Architecture Tips for Blood

1. **Build a zero-copy big-endian `FontData` reader primitive first.** OpenType is 100% big-endian `u8`/`u16`/`i16`/`u32`/`i32` table offsets; getting bounds-checked offset slices right with Blood's refinement types / value semantics pays dividends across every module.
2. **Start with `T0` + `aots` unit tests.** `aots` isolates single tables (`cmap0`, `cmap4`, `gsub1`, `gpos2`, etc.) with `--no-glyph-names --no-positions --no-clusters` so you can verify each lookup type cleanly before combining them.
3. **Wire `--wasm` early (right after `T0`).** Catching Wasm ABI, allocator, or endianness quirks at 114 tests is 10x easier than at 6,000 tests.
