import fs from "node:fs";
import os from "node:os";
import readline from "node:readline";
import { spawn } from "node:child_process";

/**
 * Split a shell-like command string into [cmd, ...args].
 */
export function splitCommand(cmdStr) {
  const parts = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < cmdStr.length; i++) {
    const ch = cmdStr[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < cmdStr.length) cur += cmdStr[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        parts.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) parts.push(cur);
  if (parts.length === 0) throw new Error("Empty adapter command");
  return parts;
}

class StdioWorker {
  constructor(commandParts, timeoutMs) {
    this.commandParts = commandParts;
    this.timeoutMs = timeoutMs;
    this.proc = null;
    this.rl = null;
    this.pending = null;
    this.stderrBuf = "";
    this._spawn();
  }

  _spawn() {
    const [cmd, ...args] = this.commandParts;
    this.stderrBuf = "";
    this.proc = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (chunk) => {
      if (this.stderrBuf.length < 4096) this.stderrBuf += chunk;
    });
    this.rl = readline.createInterface({ input: this.proc.stdout, crlfDelay: Infinity });
    this.rl.on("line", (line) => {
      if (!this.pending) return;
      const { resolve, timer } = this.pending;
      clearTimeout(timer);
      this.pending = null;
      try {
        resolve(JSON.parse(line));
      } catch (err) {
        resolve({ ok: false, error: `Invalid JSON from worker: ${line.slice(0, 200)} (${err.message})` });
      }
    });
    this.proc.on("exit", (code, signal) => {
      if (this.pending) {
        const { resolve, timer } = this.pending;
        clearTimeout(timer);
        this.pending = null;
        const msg = this.stderrBuf.trim();
        resolve({
          ok: false,
          error: `Worker exited (${code ?? signal})${msg ? `: ${msg.slice(0, 300)}` : ""}`,
        });
      }
      this.proc = null;
      this.rl = null;
    });
    this.proc.on("error", (err) => {
      if (this.pending) {
        const { resolve, timer } = this.pending;
        clearTimeout(timer);
        this.pending = null;
        resolve({ ok: false, error: `Worker spawn error: ${err.message}` });
      }
      this.proc = null;
      this.rl = null;
    });
  }

  request(payload) {
    if (!this.proc || this.proc.killed || this.proc.exitCode !== null) {
      this._spawn();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending = null;
        try { this.proc?.kill("SIGKILL"); } catch {}
        this.proc = null;
        resolve({ id: payload.id, ok: false, error: `Timed out after ${this.timeoutMs}ms` });
      }, this.timeoutMs);

      this.pending = { resolve, timer };
      try {
        this.proc.stdin.write(JSON.stringify(payload) + "\n");
      } catch (err) {
        clearTimeout(timer);
        this.pending = null;
        this.proc = null;
        resolve({ id: payload.id, ok: false, error: `stdin write failed: ${err.message}` });
      }
    });
  }

  async close() {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = null;
    this.rl?.close();
    try { p.stdin.end(); } catch {}
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try { p.kill("SIGKILL"); } catch {}
        resolve();
      }, 1500);
      p.once("exit", () => { clearTimeout(t); resolve(); });
    });
  }
}

export class StdioPool {
  constructor(commandParts, { jobs = Math.max(1, os.availableParallelism()), timeoutMs = 15_000 } = {}) {
    this.commandParts = commandParts;
    this.jobs = jobs;
    this.timeoutMs = timeoutMs;
    this.workers = [];
  }

  async runAll(items, onResult) {
    const workerCount = Math.min(this.jobs, Math.max(1, items.length));
    for (let i = 0; i < workerCount; i++) {
      this.workers.push(new StdioWorker(this.commandParts, this.timeoutMs));
    }

    let nextIdx = 0;
    const runWorker = async (worker) => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= items.length) return;
        const item = items[idx];
        const res = await worker.request({
          id: item.id,
          font: item.absFont,
          text: item.text,
          codepoints: item.codepoints,
          options: item.options,
        });
        onResult(item, res, idx);
      }
    };

    await Promise.all(this.workers.map(runWorker));
  }

  async close() {
    await Promise.all(this.workers.map((w) => w.close()));
    this.workers = [];
  }
}

/**
 * Direct WebAssembly runner implementing PROTOCOL.md §2 (`bb_alloc`, `bb_free`, `bb_shape`).
 */
export class WasmRunner {
  constructor(wasmPath) {
    this.wasmPath = wasmPath;
    this.instance = null;
    this.fontCache = new Map();
    this.encoder = new TextEncoder();
    this.decoder = new TextDecoder();
  }

  async init() {
    const bytes = fs.readFileSync(this.wasmPath);
    const mod = await WebAssembly.compile(bytes);
    const imports = {};
    // Provide minimal WASI preview1 stubs if the module imports them
    for (const imp of WebAssembly.Module.imports(mod)) {
      if (imp.module === "wasi_snapshot_preview1") {
        imports.wasi_snapshot_preview1 ??= {
          proc_exit: (code) => { throw new Error(`WASM proc_exit(${code})`); },
          fd_write: () => 0,
          fd_close: () => 0,
          fd_seek: () => 0,
          environ_sizes_get: () => 0,
          environ_get: () => 0,
          clock_time_get: () => 0,
          random_get: () => 0,
        };
      }
    }
    this.instance = await WebAssembly.instantiate(mod, imports);
    const ex = this.instance.exports;
    if (typeof ex.__wasm_call_ctors === "function") {
      ex.__wasm_call_ctors();
    }
    if (!ex.memory) {
      throw new Error(`WASM module ${this.wasmPath} is missing required export "memory"`);
    }

    // Support both Blood's zero-unsafe freestanding ABI (`blood_alloc`/`blood_free` + `bb_shape_into` / optional `bb_cache_*`)
    // and the original PROTOCOL.md §2 ABI (`bb_alloc`/`bb_free` + `bb_shape`).
    if (typeof ex.bb_shape_into === "function" && typeof ex.blood_alloc === "function" && typeof ex.blood_free === "function") {
      this.mode = "blood";
      this.alloc = (n) => ex.blood_alloc(n, 8) >>> 0;
      this.free = (p, n) => ex.blood_free(p, n);
      this.outCap = 64 * 1024;
      this.outPtr = this.alloc(this.outCap);
      if (
        typeof ex.bb_cache_new === "function" &&
        typeof ex.bb_shape_cached_into === "function" &&
        typeof ex.bb_cache_free === "function"
      ) {
        this.cacheHandle = ex.bb_cache_new();
      }
    } else {
      for (const req of ["bb_alloc", "bb_free", "bb_shape"]) {
        if (!ex[req]) {
          throw new Error(`WASM module ${this.wasmPath} is missing required export "${req}" (see PROTOCOL.md)`);
        }
      }
      this.mode = "legacy";
      this.alloc = (n) => ex.bb_alloc(n) >>> 0;
      this.free = (p, n) => ex.bb_free(p, n);
      this.outLenPtr = this.alloc(4);
    }
  }

  _getFontBytes(absFont) {
    let cached = this.fontCache.get(absFont);
    if (!cached) {
      const buf = fs.readFileSync(absFont);
      cached = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      this.fontCache.set(absFont, cached);
    }
    return cached;
  }

  shape(item) {
    const ex = this.instance.exports;
    const fontBytes = this._getFontBytes(item.absFont);
    const reqBytes = this.encoder.encode(JSON.stringify({
      text: item.text,
      codepoints: item.codepoints,
      options: item.options,
    }));

    const fontPtr = this.alloc(Math.max(1, fontBytes.length));
    const reqPtr = this.alloc(Math.max(1, reqBytes.length));
    try {
      new Uint8Array(ex.memory.buffer, fontPtr, fontBytes.length).set(fontBytes);
      new Uint8Array(ex.memory.buffer, reqPtr, reqBytes.length).set(reqBytes);

      if (this.mode === "blood") {
        const callShape = (cap) =>
          this.cacheHandle != null
            ? ex.bb_shape_cached_into(this.cacheHandle, fontPtr, fontBytes.length, reqPtr, reqBytes.length, this.outPtr, cap) >>> 0
            : ex.bb_shape_into(fontPtr, fontBytes.length, reqPtr, reqBytes.length, this.outPtr, cap) >>> 0;
        let outLen = callShape(this.outCap);
        if (outLen > this.outCap) {
          this.free(this.outPtr, this.outCap);
          this.outCap = Math.max(outLen, this.outCap * 2);
          this.outPtr = this.alloc(this.outCap);
          outLen = callShape(this.outCap);
        }
        const outJson = this.decoder.decode(new Uint8Array(ex.memory.buffer, this.outPtr, outLen));
        return JSON.parse(outJson);
      }

      const outPtr = ex.bb_shape(fontPtr, fontBytes.length, reqPtr, reqBytes.length, this.outLenPtr) >>> 0;
      const outLen = new DataView(ex.memory.buffer).getInt32(this.outLenPtr, true);
      const outJson = this.decoder.decode(new Uint8Array(ex.memory.buffer, outPtr, outLen));
      this.free(outPtr, outLen);
      return JSON.parse(outJson);
    } catch (err) {
      return { id: item.id, ok: false, error: `WASM trap/error: ${err.message}` };
    } finally {
      this.free(fontPtr, Math.max(1, fontBytes.length));
      this.free(reqPtr, Math.max(1, reqBytes.length));
    }
  }

  async runAll(items, onResult) {
    if (!this.instance) await this.init();
    for (let i = 0; i < items.length; i++) {
      onResult(items[i], this.shape(items[i]), i);
    }
  }

  async close() {
    if (this.instance) {
      if (this.cacheHandle != null) {
        try { this.instance.exports.bb_cache_free(this.cacheHandle); } catch {}
        this.cacheHandle = null;
      }
      if (this.outPtr != null) {
        try { this.free(this.outPtr, this.outCap); } catch {}
      }
      if (this.outLenPtr != null) {
        try { this.free(this.outLenPtr, 4); } catch {}
      }
    }
    this.fontCache.clear();
  }
}
