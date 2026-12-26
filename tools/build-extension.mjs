// Build WASM dan letakkan di folder extension, siap dimuat Chrome.
//
// Tidak pakai wasm-pack atau wasm-bindgen: modul ini mengekspor ABI gaya C, jadi
// satu file .wasm sudah cukup dan tidak ada glue JS yang perlu di-generate.
//
// Pakai: node tools/build-extension.mjs [--watch]

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = process.cwd();
const WASM_OUT = "target/wasm32-unknown-unknown/release/codeframe_core.wasm";
const DEST = "extension/codeframe_core.wasm";

const watch = process.argv.includes("--watch");

function cargo(args) {
  const cargoExe = path.join(
    process.env.USERPROFILE ?? "",
    ".cargo",
    "bin",
    process.platform === "win32" ? "cargo.exe" : "cargo"
  );
  const exe = fs.existsSync(cargoExe) ? cargoExe : "cargo";
  execFileSync(exe, args, { stdio: "inherit", cwd: ROOT });
}

function build() {
  console.log("[build] compiling wasm…");
  cargo([
    "build",
    "-p",
    "codeframe-core",
    "--features",
    "wasm",
    "--no-default-features",
    "--target",
    "wasm32-unknown-unknown",
    "--release",
  ]);

  const wasmPath = path.join(ROOT, WASM_OUT);
  if (!fs.existsSync(wasmPath)) {
    throw new Error("wasm not produced at " + wasmPath);
  }

  fs.mkdirSync(path.join(ROOT, "extension"), { recursive: true });
  fs.copyFileSync(wasmPath, path.join(ROOT, DEST));

  const bytes = fs.statSync(wasmPath).size;
  console.log(
    `[build] ${DEST}  ${(bytes / 1024).toFixed(1)} KB`
  );
}

build();

if (watch) {
  console.log("[build] watching crates/ for changes (Ctrl+C to stop)");
  // Rust has no built-in watcher we can rely on, so poll mtimes. Cheap enough at
  // this project size and avoids another dependency.
  let last = snapshotMtimes();
  setInterval(() => {
    const now = snapshotMtimes();
    if (now !== last) {
      last = now;
      try {
        build();
      } catch (e) {
        console.error("[build] failed:", e.message);
      }
    }
  }, 1500);
}

function snapshotMtimes() {
  const roots = ["crates/core/src", "crates/core/Cargo.toml", "fixtures/template"];
  const stamp = [];
  for (const rel of roots) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) continue;
    const stat = fs.statSync(full);
    if (stat.isFile()) {
      stamp.push(`${rel}:${stat.mtimeMs}`);
      continue;
    }
    walk(full, (p, s) => stamp.push(`${path.relative(ROOT, p)}:${s.mtimeMs}`));
  }
  return stamp.sort().join("|");
}

function walk(dir, fn) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) walk(full, fn);
    else fn(full, stat);
  }
}
