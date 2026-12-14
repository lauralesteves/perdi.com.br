#!/usr/bin/env node
// Checks every draft in DRAFTS_DIR (replaces the `hugo -D` build check of the scout, so it runs without Hugo):
// front matter parses, required fields, media files exist, image dimensions match width/height.
//
//   node rascunhos/validate.mjs [drafts_dir]     # default: DRAFTS_DIR (env, rascunhos/.env) or the repo root
//
// Prints one line per draft (ok / ERRO / aviso); exit 1 when any draft has an error.
import path from "node:path";
import { loadEnv, draftsDir } from "./lib/env.mjs";
import { listDraftFiles, validateDraft } from "./lib/drafts.mjs";

const D = process.argv[2] ? path.resolve(process.argv[2]) : draftsDir(loadEnv());
const drafts = await listDraftFiles(D);
let bad = 0;
for (const draft of drafts) {
  const { errors, warnings } = await validateDraft(D, draft);
  const rel = path.relative(D, draft.file);
  if (errors.length) bad++;
  console.log(`${errors.length ? "ERRO" : "ok  "} ${rel}`);
  for (const e of errors) console.log(`     erro: ${e}`);
  for (const w of warnings) console.log(`     aviso: ${w}`);
}
console.log(`${drafts.length} rascunho(s) em ${D}, ${bad} com erro`);
process.exit(bad ? 1 : 0);
