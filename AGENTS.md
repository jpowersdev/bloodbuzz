# AGENTS.md — bloodbuzz Development Guide

`bloodbuzz` is a full port of the HarfBuzz OpenType & AAT text shaping engine to **Blood** (native binary + freestanding WebAssembly), passing all **6,764 / 6,764 (100.00%)** official HarfBuzz shaping tests.

## Core Rules

1. **Follow `vendor/harfrust` as the reference implementation.**
   - Check `vendor/harfrust/harfrust/src/` instead of guessing OpenType / AAT / HarfBuzz behavior.
2. **Never regress conformance.**
   - Run both native and Wasm scoring against the baseline before committing; exit code `2` indicates a regression.
3. **Never hardcode test cases, font hashes, or expected outputs.**
   - Every change must implement real OpenType / AAT / Unicode shaping semantics.
4. **Keep the shaping core pure, zero-`unsafe`, and Wasm-clean.**
   - Keep `src/` free of filesystem/OS dependencies inside the shaping core (`&[u8]` font bytes + input → shaped glyphs).
   - Keep native NDJSON stdio framing in [src/cli.blood](./src/cli.blood) and freestanding Wasm exports (`bb_shape_into`, `bb_cache_new`, `bb_shape_cached_into`, `bb_cache_free`) in [src/wasm.blood](./src/wasm.blood). See [PROTOCOL.md](./PROTOCOL.md).

## Commands

```bash
# Setup pinned test corpus (once)
pnpm setup

# Check, test, and build native + freestanding Wasm
blood check && blood test
pnpm build:blood
pnpm build:wasm

# Verify 6,764 / 6,764 conformance (native + Wasm)
pnpm score:blood
pnpm score:wasm

# Benchmarks (native + Wasm)
pnpm bench:blood
pnpm bench:wasm

# Reference oracle comparison (optional)
pnpm build:oracle
pnpm score:oracle
HARFRUST_CACHE=plan pnpm bench:oracle
```
