# Bloodbuzz Shaper Protocol

Any shaper (Blood native binary, Blood Wasm module, `harfrust` oracle, or dummy adapter) plugs into the hill-climb harness by implementing either the **NDJSON stdio protocol** (fastest for native iteration) or the **WebAssembly ABI** (for `--wasm` parity and browser demos).

---

## 1. Persistent NDJSON Stdio Protocol (`--cmd`)

The harness spawns a pool of long-lived worker processes (default: `os.availableParallelism()`) and streams one JSON object per line on `stdin`. Each request MUST produce exactly one JSON object per line on `stdout`. Diagnostics go to `stderr`.

### Request

```json
{
  "id": "aots::cmap0_002",
  "font": "/abs/path/to/vendor/harfrust/harfrust/tests/fonts/aots/cmap0_font1.otf",
  "text": "\u0000\u000134567\uffff",
  "codepoints": [0, 1, 51, 52, 53, 54, 55, 65535],
  "options": "--features=test --no-clusters --no-glyph-names --no-positions --font-funcs=ot"
}
```

- `id` (`string`): Opaque test identifier echoed back in the response.
- `font` (`string`): Absolute path to the `.ttf`/`.otf`/`.ttc` font file. Workers SHOULD cache loaded font bytes by path.
- `text` (`string`): UTF-8 input text.
- `codepoints` (`number[]`): Exact Unicode scalar values of `text` (provided as convenience so implementations that don't want UTF-8 decoding in the CLI wrapper can read `u32[]` directly).
- `options` (`string`): Standard `hb-shape` CLI options string (may be empty `""`).

### Response

Success:
```json
{"id":"aots::cmap0_002","ok":true,"output":"[0|0|0|17|56|12|0|0]"}
```

Error:
```json
{"id":"aots::cmap0_002","ok":false,"error":"unimplemented table GSUB"}
```

- `output` MUST match `hb-shape`'s canonical bracketed format (trimmed of trailing newline):
  `[glyph=cluster@x_offset,y_offset+x_advance,y_advance#flags|...]`
- The worker exits cleanly with status `0` when `stdin` reaches EOF.

---

## 2. WebAssembly Library ABI (`--wasm`)

For `--wasm <path/to/bloodbuzz.wasm>`, the harness instantiates the module in Node's `WebAssembly` runtime (with optional WASI preview1 stub imports if needed; `bloodbuzz.wasm` itself has **0 imports**) and supports two linear-memory ABIs:

### 2a. Zero-`unsafe` Freestanding Blood ABI (preferred, used by `dist/bloodbuzz.wasm`)

Slices cross the Wasm boundary as `(ptr: i32, len: i32)` pairs:

- `memory`: Exported `WebAssembly.Memory`
- `blood_alloc(len: i32, align: i32) -> i32`: Allocate `len` bytes in linear memory
- `blood_free(ptr: i32, len: i32) -> ()`: Free a previous allocation
- `bb_shape_into(font_ptr, font_len, req_ptr, req_len, out_ptr, out_cap) -> u32`:
  - Stateless single-call shaping into caller-provided output buffer `out_ptr..out_ptr+out_cap`.
  - Returns the byte length of the UTF-8 JSON response (`{"ok":true,"output":"..."}` or `{"ok":false,"error":"..."}`). If the return value exceeds `out_cap`, the host grows `out_ptr` and retries.
- Optional persistent plan-cache session exports (automatically detected by `WasmRunner`):
  - `bb_cache_new() -> u64`: Allocate an opaque generation-tagged `WasmSession` handle (`std.hot.box_new`).
  - `bb_shape_cached_into(handle: u64, font_ptr, font_len, req_ptr, req_len, out_ptr, out_cap) -> u32`: Shape using the persistent `ShapePlanCache` session.
  - `bb_cache_free(handle: u64) -> ()`: Free the session handle.

### 2b. Legacy C-style ABI (fallback, used by Rust/C Wasm adapters)

- `memory`: Exported `WebAssembly.Memory`
- `bb_alloc(len: i32) -> i32`: Allocate `len` bytes in linear memory, return pointer
- `bb_free(ptr: i32, len: i32) -> ()`: Free a previous allocation
- `bb_shape(font_ptr: i32, font_len: i32, req_ptr: i32, req_len: i32, out_len_ptr: i32) -> i32`:
  - `font_ptr..font_ptr+font_len`: Raw font file bytes
  - `req_ptr..req_ptr+req_len`: UTF-8 JSON `{ "text": "...", "codepoints": [...], "options": "..." }`
  - `out_len_ptr`: Pointer to an `i32` slot where the module writes the byte length of the UTF-8 JSON response
  - Returns `out_ptr` (which the host reads and frees via `bb_free(out_ptr, out_len)`).
