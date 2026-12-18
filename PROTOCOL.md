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

For `--wasm <path/to/bloodbuzz.wasm>`, the harness instantiates the module in Node's `WebAssembly` runtime (with optional WASI preview1 stub imports if needed) and expects the following minimal linear-memory C-style exports:

- `memory`: Exported `WebAssembly.Memory`
- `bb_alloc(len: i32) -> i32`: Allocate `len` bytes in linear memory, return pointer
- `bb_free(ptr: i32, len: i32) -> ()`: Free a previous allocation
- `bb_shape(font_ptr: i32, font_len: i32, req_ptr: i32, req_len: i32, out_len_ptr: i32) -> i32`:
  - `font_ptr..font_ptr+font_len`: Raw font file bytes
  - `req_ptr..req_ptr+req_len`: UTF-8 JSON `{ "text": "...", "codepoints": [...], "options": "..." }`
  - `out_len_ptr`: Pointer to an `i32` slot where the module writes the byte length of the UTF-8 JSON response (`{"ok":true,"output":"..."}` or `{"ok":false,"error":"..."}`)
  - Returns `out_ptr` (which the host reads and frees via `bb_free(out_ptr, out_len)`).

If Blood's initial Wasm target only emits standalone WASI `_start` modules before library exports land, `--wasi <path/to/bloodbuzz.wasm>` will also be supported using Node's built-in `node:wasi` over the same NDJSON stdio protocol.
