// Config: process env first, then rascunhos/.env (or ENV_FILE), then the repo's .env.local (the Mac keeps the
// GitHub App creds there). Simple KEY=value lines; quotes stripped; values never printed.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_DIR = path.resolve(APP_DIR, "..");

function parse(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    out[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

function read(file) {
  try {
    return parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

export function loadEnv() {
  const files = [
    process.env.ENV_FILE || path.join(APP_DIR, ".env"),
    path.join(REPO_DIR, ".env.local"),
  ];
  const merged = {};
  for (const f of files.reverse()) Object.assign(merged, read(f));
  for (const [k, v] of Object.entries(process.env)) if (v !== "") merged[k] = v;
  return merged;
}

// DRAFTS_DIR relative paths are taken from the repo root (so "." means the repo itself, the old Mac layout).
export function draftsDir(env) {
  return path.resolve(REPO_DIR, env.DRAFTS_DIR || ".");
}
