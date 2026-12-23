<p align="center">
  <img src="./assets/icon.png" alt="bloodbuzz" width="160" />
</p>

# bloodbuzz

> **Glyphs writ in Blood.**
>
> Full HarfBuzz OpenType & AAT text shaping engine written in **27.8k lines of zero-`unsafe` [Blood](https://blood-lang.org)** — compiled to native binaries and freestanding WebAssembly (zero host imports).

## Scorecard

| Axis | `harfrust` (plan-cached, max-LTO) | `bloodbuzz` | Delta |
| --- | ---: | ---: | ---: |
| **Conformance (Native)** | `6,764 / 6,764` (`100.00%`) | **`6,764 / 6,764` (`100.00%`)** | 100% parity |
| **Conformance (Wasm)** | `6,764 / 6,764` (`100.00%`) | **`6,764 / 6,764` (`100.00%`)** | 100% parity (`0.10s`) |
| **Native Binary Size** | `2.8 MiB` | **`971 KiB`** | **`2.9×` smaller** |
| **Wasm Binary Size** | `1,187 KiB` (stripped LTO) | **`879 KiB`** (0 imports) | **`26%` smaller** |
| **Native Speed (5 corpora)** | baseline | **`1.29×–1.94×` faster** | 5 / 5 faster (bit-exact) |
| **Wasm Speed (font-resident)** | baseline | **`1.14×–1.80×` faster** | 5 / 5 faster (bit-exact) |
| **Wasm Speed (`bench.mjs --wasm`)** | baseline | **`1.04×–1.40×` faster** | 5 / 5 faster (bit-exact) |
| **`unsafe` blocks (`src/`)** | Rust std/deps | **`0`** | Zero `unsafe` |

## Benchmarks vs Plan-Cached HarfRust

Measured interleaved on Apple Silicon against `vendor/harfrust` with plan caching enabled (`HARFRUST_CACHE=plan` on native; `opt-level = 3`, `lto = true`, `codegen-units = 1`, `strip = true` on Wasm). Every benchmark corpus is verified **100% bit-exact** against HarfRust.

### Native Pure-CPU (10× corpus, 7 interleaved medians)

| Benchmark | Font / Corpus | `harfrust` | `bloodbuzz` | Speedup | Exact |
| --- | --- | ---: | ---: | ---: | :---: |
| `latin-prince` | Roboto Regular · *The Little Prince* (EN) | `4.06 ms` | **`2.47 ms`** | **`1.64×`** | YES |
| `arabic-prince` | Amiri Regular · *The Little Prince* (FA/AR) | `15.57 ms` | **`12.05 ms`** | **`1.29×`** | YES |
| `hindi-words` | Noto Sans Devanagari · Hindi words | `3.51 ms` | **`2.32 ms`** | **`1.51×`** | YES |
| `urdu-nastaliq` | Noto Nastaliq Urdu · Urdu/Persian words | `4.01 ms` | **`2.74 ms`** | **`1.47×`** | YES |
| `var-serif` | Source Serif Variable (`wght=600`) · EN words | `2.71 ms` | **`1.40 ms`** | **`1.94×`** | YES |

### WebAssembly — Font-Resident (font loaded once, 11 interleaved medians)

| Benchmark | `harfrust.wasm` | `bloodbuzz.wasm` | Speedup | Exact |
| --- | ---: | ---: | ---: | :---: |
| `latin-prince` | `3.41 ms` | **`1.89 ms`** | **`1.80×`** | YES |
| `arabic-prince` | `19.00 ms` | **`13.92 ms`** | **`1.37×`** | YES |
| `hindi-words` | `2.29 ms` | **`2.01 ms`** | **`1.14×`** | YES |
| `urdu-nastaliq` | `3.36 ms` | **`2.75 ms`** | **`1.22×`** | YES |
| `var-serif` | `1.35 ms` | **`0.85 ms`** | **`1.58×`** | YES |

### WebAssembly — Official `WasmRunner` (`bench.mjs --wasm`, per-call font copy + JSON, 11 interleaved medians)

| Benchmark | `harfrust.wasm` | `bloodbuzz.wasm` | Speedup | Exact |
| --- | ---: | ---: | ---: | :---: |
| `latin-prince` | `5.44 ms` | **`3.89 ms`** | **`1.40×`** | YES |
| `arabic-prince` | `23.46 ms` | **`17.68 ms`** | **`1.33×`** | YES |
| `hindi-words` | `5.71 ms` | **`5.49 ms`** | **`1.04×`** | YES |
| `urdu-nastaliq` | `7.31 ms` | **`6.50 ms`** | **`1.13×`** | YES |
| `var-serif` | `9.33 ms` | **`8.42 ms`** | **`1.11×`** | YES |

### What makes it fast

Both Blood and Rust compile through LLVM — the speedups come from data-oriented caching running on Blood's zero-GC value types and `@overflow(wrap)` hot loops with zero `unsafe`:

- **Precompiled O(1) lookup tables (`ShapePlanCache`):** Flattens hot `PairPos` Format 1 & 2 tables (including variable-font `vfmt1 == 0x44` kerning), `SingleSubst`, `Context2` / `ChainContext2` (`Ctx2Cache`), `GDEF` glyph classes, `hmtx` advances, and ASCII/Arabic/Devanagari `cmap` slices once per `(font, options, script)`.
- **Bitmask-first lookup filtering:** Register-only read-only candidate scanning (`scan_candidate_plain` / `scan_candidate_act`) against 3×64-bit `BufDigest` masks, secondary `req1` ligature digests, Indic `rphf` coverage digests, and per-glyph `u64` `MultiSubMask` + hardware `ctz` (`i64.ctz` on Wasm) for large multi-subtable lookups.
- **Zero-allocation hot loop:** Reusable glyph/codepoint/output scratch buffers, 256-byte stack-staged serialization, a zero-alloc JSON request fast path, and a 16-byte opaque box handle (`std.hot.box_new`) for stateful Wasm sessions.
- **Zero-copy SFNT reader:** Direct big-endian byte slicing (`src/reader.blood`) with no parser crate bloat and zero Wasm host imports.

## Conformance (`6,764 / 6,764` — `100.00%`)

Extracted automatically from `vendor/harfrust/harfrust/tests/shaping/` (official HarfBuzz shaping suite):

| Tier | Scope | Native | Wasm |
| --- | --- | ---: | ---: |
| **T0** | Primitives — `cmap` (0/4/6/10/12/14), `ClassDef`, `hmtx`, basic shaping | `114 / 114` (`100%`) | `114 / 114` (`100%`) |
| **T1** | Core OpenType — `GDEF`, `GSUB` 1–8, `GPOS` 1–9, `LookupFlag`, marks, cursive, ligatures, `kern`, vertical, cluster levels | `661 / 661` (`100%`) | `661 / 661` (`100%`) |
| **T2** | Variable fonts — `fvar`, `avar`, `HVAR`, `VVAR`, `MVAR`, `GDEF` VarStore, `rvrn` | `269 / 269` (`100%`) | `269 / 269` (`100%`) |
| **T3** | Complex scripts — Arabic, Hebrew, Hangul, Thai/Lao, Indic, USE, Khmer, Myanmar, Tibetan, Mongolian | `1,447 / 1,447` (`100%`) | `1,447 / 1,447` (`100%`) |
| **T4** | Emoji & ZWJ clusters | `3,830 / 3,830` (`100%`) | `3,830 / 3,830` (`100%`) |
| **T5** | Apple Advanced Typography (`morx`, `kerx`, `trak`) | `443 / 443` (`100%`) | `443 / 443` (`100%`) |
| **Total** | **All HarfBuzz shaping tests** | **`6,764 / 6,764` (`100.00%`)** | **`6,764 / 6,764` (`100.00%`)** |

## Quick Start & Reproduce

Requires Node >= 22, the [Blood compiler](https://blood-lang.org) (`blood`), and Rust/Cargo (only if you also want to build the `harfrust` reference oracle).

```bash
# 1. Fetch pinned vendor/harfrust (test fonts, vectors, bench corpora)
#    and extract the 6,764-test tiered corpus into .cache/corpus.jsonl
pnpm setup

# 2. Check, test, and build bloodbuzz (native + freestanding WebAssembly)
blood check && blood test
pnpm build:blood
pnpm build:wasm

# 3. Verify 6,764 / 6,764 (100.00%) conformance on native and Wasm
pnpm score:blood
pnpm score:wasm

# 4. Run benchmarks (native and Wasm)
pnpm bench:blood
pnpm bench:wasm

# 5. Optional: build & compare against the HarfRust reference oracle
pnpm build:oracle
pnpm score:oracle
HARFRUST_CACHE=plan pnpm bench:oracle
```

> **Wasm linker note:** Building `wasm32-unknown-unknown` requires `wasm-ld` on `PATH` (or `BLOOD_WASM_LD=/path/to/wasm-ld`).

## Layout

- `src/` — Pure zero-`unsafe` Blood shaping engine (40 modules, 27.8k LOC):
  - Core & SFNT: `reader.blood`, `sfnt.blood`, `cmap.blood`, `cff.blood`, `metrics.blood`, `post.blood`, `var.blood`, `buffer.blood`, `normalize.blood`, `options.blood`, `shape.blood`
  - OpenType layout: `ot.blood`, `gpos.blood`, `kern.blood`, `fallback.blood`
  - Complex scripts: `arabic*.blood`, `hebrew.blood`, `hangul.blood`, `thai.blood`, `indic*.blood`, `khmer*.blood`, `myanmar*.blood`, `use_*.blood`, `syllabic.blood`, `vowel_constraints.blood`, `unicode*.blood`
  - Apple Advanced Typography: `aat_common.blood`, `aat_morx.blood`, `aat_kerx.blood`, `aat_trak.blood`
  - Thin entrypoints: `cli.blood` (native NDJSON stdio), `wasm.blood` (freestanding Wasm ABI)
- `harness/score.mjs` — Tiered differential test runner (`--tier`, `--group`, `--next`, `--baseline`, `--wasm`, `--json`)
- `harness/bench.mjs` — Real-world shaping benchmarks (Latin, Arabic, Hindi, Urdu Nastaliq, Variable Serif)
- `adapters/harfrust/` — Reference NDJSON oracle wrapping `vendor/harfrust`
- `scripts/` — Corpus extraction (`extract-corpus.mjs`) and Unicode/Ragel table generators (`gen-unicode.mjs`, `gen-shaper-tables.mjs`)
- `PROTOCOL.md` — Native NDJSON stdio + freestanding WebAssembly ABI specification
- `AGENTS.md` — Contributor & regression-check rules
