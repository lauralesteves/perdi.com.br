#!/usr/bin/env node
// Drafts review page without Hugo (runs on the Pi and on the Mac). Node 20+, no dependencies.
//
//   GET  /                  the page (public/)
//   GET  /api/rascunhos     drafts in DRAFTS_DIR, with validation errors/warnings
//   GET  /m/<AAAA/MM/file>  a draft's watermarked media (DRAFTS_DIR/media/)
//   POST /api/aprovar       {"slug"}: media -> R2 perdi-media, originals -> R2 perdi-originals, post committed
//                           to GitHub (content/memes/AAAA/<slug>.md) as the GitHub App, local files deleted
//   POST /api/deletar       {"slug"}: draft files moved to DRAFTS_DIR/.trash/ (purged after 7 days)
//
// Config (env, rascunhos/.env or the repo's .env.local): DRAFTS_DIR, HOST (127.0.0.1), PORT (1618), DRY_RUN=1,
// R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID,
// GITHUB_APP_PRIVATE_KEY, optional R2_MEDIA_BUCKET, R2_ORIGINALS_BUCKET, GITHUB_REPO, GITHUB_BRANCH,
// SITE_URL, ALLOWED_ORIGINS (extra origins allowed to POST, comma separated).
// Auth is up to the proxy in front (Caddy basic_auth); POSTs must come from the page itself (same origin).
import http from "node:http";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { loadEnv, draftsDir, APP_DIR, REPO_DIR } from "./lib/env.mjs";
import {
  SLUG_RE, KEY_RE, RESERVED, findDraft, listDraftFiles, validateDraft, draftFiles, finalPost, toTrash,
  purgeTrash, mimeOf, exists,
} from "./lib/drafts.mjs";
import { r2Config, putObject } from "./lib/r2.mjs";
import { githubClient } from "./lib/github.mjs";

const env = loadEnv();
const D = draftsDir(env);
const HOST = env.HOST || "127.0.0.1";
const PORT = Number(env.PORT || 1618);
const DRY_RUN = /^(1|true|yes)$/i.test(env.DRY_RUN || "");
const MEDIA_BUCKET = env.R2_MEDIA_BUCKET || "perdi-media";
const ORIGINALS_BUCKET = env.R2_ORIGINALS_BUCKET || "perdi-originals";
const SITE_URL = (env.SITE_URL || "https://perdi.com.br").replace(/\/+$/, "");
const FIRST_YEAR = 2026;
const EXTRA_ORIGINS = new Set((env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean));
const PUBLIC = path.join(APP_DIR, "public");
const FONTS = path.join(REPO_DIR, "themes", "le-perdi", "static", "fonts");

const r2 = r2Config(env);
const gh = githubClient(env);
const busy = new Set();

const log = (...a) => console.log(new Date().toISOString(), ...a);

// --- helpers ---

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
};

const STATIC_TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".woff2": "font/woff2", ".ico": "image/x-icon" };

async function sendFile(res, file, type, cache = "no-cache") {
  let st;
  try {
    st = await fs.stat(file);
    if (!st.isFile()) throw new Error();
  } catch {
    return sendJson(res, 404, { ok: false, error: "não encontrado" });
  }
  res.writeHead(200, { ...SECURITY_HEADERS, "content-type": type, "content-length": st.size, "cache-control": cache });
  createReadStream(file).pipe(res);
}

// CSRF guard: a POST must come from a page on this same host (behind Caddy, Host is passed through), carry
// JSON (so a cross-site form cannot fake it without a CORS preflight, which this server never answers).
function sameOrigin(req) {
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin") return false;
  const origin = req.headers.origin;
  if (!origin) return false;
  if (EXTRA_ORIGINS.has(origin)) return true;
  let host;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  return host === req.headers.host || host === req.headers["x-forwarded-host"];
}

function readJson(req, limit = 1024) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      body += c;
      if (body.length > limit) {
        reject(Object.assign(new Error("corpo grande demais"), { status: 413 }));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(Object.assign(new Error("JSON inválido"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

// --- actions ---

async function list() {
  const out = [];
  for (const draft of await listDraftFiles(D)) {
    const { errors, warnings, data } = await validateDraft(D, draft);
    const key = (k) => (typeof k === "string" && KEY_RE.test(k) ? `/m/${k}` : null);
    out.push({
      slug: draft.slug,
      year: draft.year,
      title: data.title || draft.slug,
      date: data.date || null,
      tags: Array.isArray(data.tags) ? data.tags : [],
      kind: data.kind || null,
      media: key(data.media),
      poster: key(data.poster),
      width: data.width || null,
      height: data.height || null,
      errors,
      warnings,
    });
  }
  out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return { drafts: out, dryRun: DRY_RUN };
}

async function slugTaken(slug) {
  for (let y = new Date().getFullYear() + 1; y >= FIRST_YEAR; y--) {
    const p = `content/memes/${y}/${slug}.md`;
    if (await gh.get(p)) return p;
  }
  return null;
}

async function approve(slug) {
  const draft = await findDraft(D, slug);
  if (!draft) return [404, { ok: false, error: `rascunho-${slug}.md não existe` }];
  const { errors, data } = await validateDraft(D, draft);
  if (errors.length) return [422, { ok: false, error: errors.join("; ") }];
  if (RESERVED.has(slug)) return [409, { ok: false, error: `slug reservado: ${slug}` }];

  const tag = DRY_RUN ? "[dry-run] " : "";
  const target = `content/memes/${draft.year}/${slug}.md`;
  const taken = await slugTaken(slug);
  if (taken) return [409, { ok: false, error: `já existe no repo: ${taken}` }];
  log(`${tag}aprovar ${slug}: slug livre no ${gh.repo}@${gh.branch}`);

  const files = await draftFiles(D, draft, data);
  if (!r2) {
    if (!DRY_RUN) return [500, { ok: false, error: "R2 não configurado (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY)" }];
    log(`${tag}R2 não configurado: fora do DRY_RUN isso seria erro`);
  }
  const actions = [];
  const uploads = [
    ...files.media.map((f) => ({ ...f, bucket: MEDIA_BUCKET, cache: "public, max-age=31536000, immutable" })),
    ...files.originals.map((f) => ({ ...f, bucket: ORIGINALS_BUCKET, cache: null })),
  ];
  // Media first, commit last: the site never points at a file that is not in R2 yet. Re-running after a
  // failure just uploads the same keys again.
  for (const u of uploads) {
    const body = await fs.readFile(u.path);
    const type = mimeOf(u.path);
    const what = `PUT ${u.bucket}/${u.key} (${type}, ${body.length} bytes)`;
    if (DRY_RUN) log(`${tag}${what}`);
    else {
      await putObject(r2, u.bucket, u.key, body, type, u.cache);
      log(`ok ${what}`);
    }
    actions.push(what);
  }

  const text = finalPost(await fs.readFile(draft.file, "utf8"));
  const message = `feat(memes): add ${slug}`;
  let commit = null;
  if (DRY_RUN) {
    log(`${tag}commit ${gh.repo}@${gh.branch} ${target}: "${message}"\n${text}`);
  } else {
    const out = await gh.create(target, text, message);
    commit = out?.commit?.html_url || null;
    log(`ok commit ${target} ${commit || ""}`);
  }
  actions.push(`commit ${target}: ${message}`);

  const local = [draft.file, ...uploads.map((u) => u.path)];
  if (DRY_RUN) {
    for (const f of local) log(`${tag}apagaria ${path.relative(D, f)}`);
  } else {
    for (const f of local) await fs.rm(f, { force: true });
    log(`apagados ${local.length} arquivos locais de ${slug}`);
  }
  actions.push(`apagar ${local.length} arquivos locais`);
  return [200, { ok: true, slug, dryRun: DRY_RUN, url: `${SITE_URL}/${slug}/`, commit, actions }];
}

async function remove(slug) {
  const draft = await findDraft(D, slug);
  if (!draft) return [404, { ok: false, error: `rascunho-${slug}.md não existe` }];
  let data = {};
  try {
    ({ data } = await validateDraft(D, draft));
  } catch {}
  const files = await draftFiles(D, draft, data);
  const moved = await toTrash(D, slug, [draft.file, ...files.media.map((f) => f.path), ...files.originals.map((f) => f.path)]);
  log(`deletado ${slug} (.trash): ${moved.join(", ")}`);
  return [200, { ok: true, slug, removed: moved }];
}

// --- server ---

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  try {
    if (req.method === "GET" || req.method === "HEAD") {
      if (pathname === "/" || pathname === "/index.html") return sendFile(res, path.join(PUBLIC, "index.html"), STATIC_TYPES[".html"]);
      if (/^\/(app\.css|app\.js)$/.test(pathname)) return sendFile(res, path.join(PUBLIC, pathname.slice(1)), STATIC_TYPES[path.extname(pathname)]);
      if (/^\/fonts\/[a-z0-9-]+\.woff2$/.test(pathname)) return sendFile(res, path.join(FONTS, path.basename(pathname)), STATIC_TYPES[".woff2"], "public, max-age=604800");
      if (pathname === "/favicon.ico") return sendFile(res, path.join(REPO_DIR, "static", "favicon.ico"), STATIC_TYPES[".ico"], "public, max-age=604800");
      if (pathname === "/healthz") return sendJson(res, 200, { ok: true });
      if (pathname === "/api/rascunhos") return sendJson(res, 200, await list());
      if (pathname.startsWith("/m/")) {
        const key = decodeURIComponent(pathname.slice(3));
        if (!KEY_RE.test(key)) return sendJson(res, 404, { ok: false, error: "não encontrado" });
        return sendFile(res, path.join(D, "media", key), mimeOf(key));
      }
      return sendJson(res, 404, { ok: false, error: "não encontrado" });
    }
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "método não permitido" });
    if (pathname !== "/api/aprovar" && pathname !== "/api/deletar") return sendJson(res, 404, { ok: false, error: "não encontrado" });
    if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: "origem não permitida" });
    if (!/^application\/json\b/.test(req.headers["content-type"] || "")) return sendJson(res, 415, { ok: false, error: "só JSON" });

    const { slug } = await readJson(req);
    if (typeof slug !== "string" || !SLUG_RE.test(slug)) return sendJson(res, 400, { ok: false, error: "slug inválido" });
    if (busy.has(slug)) return sendJson(res, 409, { ok: false, error: "já tem uma ação em andamento pra esse rascunho" });
    busy.add(slug);
    try {
      const [status, body] = pathname === "/api/aprovar" ? await approve(slug) : await remove(slug);
      return sendJson(res, status, body);
    } finally {
      busy.delete(slug);
    }
  } catch (e) {
    log(`erro ${req.method} ${pathname}: ${e.message}`);
    if (!res.headersSent) sendJson(res, e.status || 500, { ok: false, error: e.message });
  }
});

async function purge() {
  const purged = await purgeTrash(D).catch((e) => (log(`limpeza da .trash falhou: ${e.message}`), []));
  if (purged.length) log(`.trash: ${purged.length} item(ns) com mais de 7 dias apagados`);
}

if (!(await exists(D))) {
  console.error(`DRAFTS_DIR não existe: ${D}`);
  process.exit(1);
}
await purge();
setInterval(purge, 6 * 3600 * 1000).unref();
server.listen(PORT, HOST, () => {
  log(`rascunhos em http://${HOST}:${PORT}/ (DRAFTS_DIR=${D})${DRY_RUN ? " DRY_RUN" : ""}`);
  log(`R2: ${r2 ? "configurado" : "FALTA"}; GitHub App: ${env.GITHUB_APP_ID && env.GITHUB_APP_INSTALLATION_ID && env.GITHUB_APP_PRIVATE_KEY ? "configurado" : "FALTA"}; repo ${gh.repo}@${gh.branch}`);
});
