#!/usr/bin/env node
/**
 * Reference no-op adapter speaking PROTOCOL.md §1 (NDJSON over stdio).
 * Always returns an empty glyph buffer `[]` — useful for testing the harness
 * wiring and seeing the 0% starting scoreboard.
 */
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  if (!line.trim()) return;
  try {
    const req = JSON.parse(line);
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, output: "[]" }) + "\n");
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(err) }) + "\n");
  }
});
