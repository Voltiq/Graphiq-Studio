// Sets the version everywhere it's written: node scripts/bump.mjs 1.2.3
// (package.json, src-tauri/Cargo.toml, src-tauri/tauri.conf.json), then
// refreshes package-lock.json and the app's own entry in src-tauri/Cargo.lock.
import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

const v = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(v ?? "")) {
  console.error("Usage: node scripts/bump.mjs <major.minor.patch>");
  process.exit(1);
}
const edit = (file, fn) => writeFileSync(file, fn(readFileSync(file, "utf8")));
edit("package.json", (s) => s.replace(/"version": "[^"]+"/, `"version": "${v}"`));
edit("src-tauri/tauri.conf.json", (s) => s.replace(/"version": "[^"]+"/, `"version": "${v}"`));
edit("src-tauri/Cargo.toml", (s) => s.replace(/^version = "[^"]+"/m, `version = "${v}"`));
execSync("npm install --package-lock-only --ignore-scripts", { stdio: "inherit" });
execSync("cargo update -p graphiq-studio --offline", { cwd: "src-tauri", stdio: "inherit" });
console.log(`Version ${v}`);
