<p align="center">
  <img src="./assets/social-preview.png" alt="bloodbuzz: Glyphs writ in Blood." width="800" />
</p>

# bloodbuzz

**Glyphs writ in Blood.**

A full port of the [HarfBuzz](https://github.com/harfbuzz/harfbuzz) OpenType and Apple Advanced Typography (AAT) text shaping engine to [Blood](https://blood-lang.org). Feed it a font and a string; get back positioned glyphs with ligatures, kerning, mark attachment, contextual forms, and complex-script reordering.

Under 28,000 lines of zero-`unsafe` Blood. Compiles to a native binary and a freestanding WebAssembly module with zero host imports.

- **Exact.** Passes all 6,764 shaping test cases extracted from HarfRust's test suite, on both native and Wasm.
- **Fast.** Beats full-LTO, plan-cached [HarfRust](https://github.com/harfbuzz/harfrust) on all five real-world benchmarks—1.42×–2.57× native and 1.14×–1.80× font-resident Wasm—with identical output.
- **Small.** 971 KiB native binary. 879 KiB freestanding `.wasm`.

All text outside the icon in the banner above was shaped by `dist/bloodbuzz.wasm`—no HTML or SVG `<text>` nodes.

## Try it

Requires Node.js 22+, pnpm, Git, and the [Blood compiler](https://blood-lang.org).

```bash
pnpm run setup       # fetch pinned fonts, texts, and test suite
pnpm build:blood     # build dist/bloodbuzz

echo '{"id":"1","font":"vendor/harfrust/harfrust/benches/fonts/Amiri-Regular.ttf","text":"حرف","options":""}' \
  | ./dist/bloodbuzz
```

```json
{"id":"1","ok":true,"output":"[uni0641=2+2015|uni0631.fina_HaaRaaIsol=1+613|uni062D.init_HaaRaaIsol=0+1187]"}
```

Three Arabic letters in, three glyphs out—hah and reh joined, feh standing alone—in visual order, formatted like `hb-shape` (`glyph=cluster+advance`).

The native binary reads one JSON request per line on `stdin`. The Wasm module accepts font bytes and requests through linear memory (`bb_shape_into` for single calls, `bb_shape_cached_into` to reuse a compiled shape plan across calls). Both interfaces are specified in [PROTOCOL.md](./PROTOCOL.md).

## Conformance

| Area | Passed |
| --- | ---: |
| Primitives (`cmap`, `ClassDef`, `hmtx`, basic shaping) | 114 / 114 |
| Core OpenType (`GDEF`, `GSUB`, `GPOS`, `kern`, vertical text) | 661 / 661 |
| Variable fonts (`fvar`, `avar`, `HVAR`, `VVAR`, `MVAR`, VarStore, `rvrn`) | 269 / 269 |
| Complex scripts (Arabic, Hebrew, Hangul, Indic, Khmer, Myanmar, Thai, USE, …) | 1,447 / 1,447 |
| Emoji and ZWJ clusters | 3,830 / 3,830 |
| Apple Advanced Typography (`morx`, `kerx`, `trak`) | 443 / 443 |
| **Total** | **6,764 / 6,764** |

Native and Wasm produce identical results. Test cases are extracted from a pinned revision of [HarfRust](https://github.com/harfbuzz/harfrust) (largely generated from HarfBuzz's own suite) and pass only on an exact output match.

Excluded: tests requiring `--font-ppem` and tests written directly against HarfRust's Rust API. `pnpm run setup` prints skipped counts during extraction.

```bash
blood check && blood test
pnpm build:wasm      # requires wasm-ld on PATH, or BLOOD_WASM_LD=/path/to/wasm-ld
pnpm score:blood
pnpm score:wasm
```

## Performance

Measured on Apple Silicon against HarfRust built with `opt-level = 3`, full LTO, `codegen-units = 1`, stripped symbols, and shape-plan caching enabled (`HARFRUST_CACHE=plan`). Lower is better. Ratios use unrounded medians. Shaping output matched HarfRust byte for byte on every corpus.

| Corpus | Native: HarfRust | Native: bloodbuzz | Speedup | Wasm: HarfRust | Wasm: bloodbuzz | Speedup |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| English · Roboto | 2.93 ms | 1.74 ms | **1.68×** | 3.41 ms | 1.89 ms | **1.80×** |
| Persian · Amiri | 15.16 ms | 10.66 ms | **1.42×** | 19.00 ms | 13.92 ms | **1.37×** |
| Hindi · Noto Sans Devanagari | 2.89 ms | 1.75 ms | **1.65×** | 2.29 ms | 2.01 ms | **1.14×** |
| Urdu · Noto Nastaliq Urdu | 3.28 ms | 2.04 ms | **1.61×** | 3.36 ms | 2.75 ms | **1.22×** |
| Variable · Source Serif (`wght=600`) | 2.14 ms | 0.83 ms | **2.57×** | 1.35 ms | 0.85 ms | **1.58×** |

Compare within Native or within Wasm, not across—the two modes measure different harnesses:

- **Native:** pure-CPU batch over 10× the corpus, 7 interleaved medians.
- **Wasm (font-resident):** font loaded into linear memory once, 11 interleaved medians. Copying the font into linear memory on every request (the default [Wasm runner](./harness/lib/client.mjs)) narrows the lead to **1.04×–1.40×**.

### Binary size

| Target | HarfRust (LTO, stripped) | bloodbuzz |
| --- | ---: | ---: |
| Native | 1.8 MiB | **971 KiB** |
| WebAssembly | 1,187 KiB | **879 KiB** |

### Run the benchmarks

```bash
pnpm bench:blood
pnpm bench:wasm
```

To compare against the native HarfRust reference (requires Rust and Cargo):

```bash
pnpm build:oracle
pnpm score:oracle
HARFRUST_CACHE=plan pnpm bench:oracle
```

Keep `HARFRUST_CACHE=plan`—without it, HarfRust rebuilds its shape plan on every line. These scripts measure end-to-end throughput on the same five corpora. The table above comes from separate interleaved head-to-head runs; that harness and the Wasm HarfRust adapter are not checked into this repo.

### Why it's fast

Blood and Rust both compile through LLVM. bloodbuzz's edge is data layout and caching, all without `unsafe`:

- **Precompiled lookups.** Once per font, script, and option set, `ShapePlanCache` flattens hot kerning tables (including variable-font kerning), single substitutions, contextual class tables, glyph classes, advances, and common `cmap` ranges into direct arrays.
- **Bitmask rejection.** Compact glyph digests summarize the buffer so lookups and subtables that cannot match are skipped before reading the font.
- **Reused buffers.** Glyph, codepoint, and output storage are reused across calls instead of reallocated per line.

## Repository

| Path | Contents |
| --- | --- |
| [`src/`](./src) | Shaping engine (40 modules, <28k LOC). Entry points: `cli.blood`, `wasm.blood` |
| [`harness/`](./harness) | Differential conformance scorer and benchmark runner |
| [`adapters/harfrust/`](./adapters/harfrust) | Native HarfRust reference oracle |
| [`scripts/`](./scripts) | Corpus extraction and Unicode/state-machine table generators |
| [`PROTOCOL.md`](./PROTOCOL.md) | Native NDJSON stdio and freestanding WebAssembly ABIs |
| [`AGENTS.md`](./AGENTS.md) | Development and regression-check rules |

## Credits

Built against [HarfRust](https://github.com/harfbuzz/harfrust) and [HarfBuzz](https://github.com/harfbuzz/harfbuzz)—the reference implementation, the test suite, and the bar to beat.

## License

[MIT](./LICENSE)
