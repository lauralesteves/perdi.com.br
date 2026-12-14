#!/usr/bin/env node
// Approves meme drafts from the /rascunhos/ page (dev only). No dependencies.
// Listens ONLY on 127.0.0.1:1617. POST /aprovar or /deletar {"slug": "..."}:
//   content/memes/<year>/rascunho-<slug>.md -> content/memes/<year>/<slug>.md, minus the `draft:` and `url:` lines.
// Every POST must carry the header X-Rascunhos-Token = RASCUNHOS_TOKEN from .env.local (the server is also
// reachable through a tunnel, so the Origin check alone is not enough). The tunnelled site's origin comes from
// TUNNEL_SITE_URL in .env.local.
// Run: make rascunhos
import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "127.0.0.1";
const PORT = 1617;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MEMES = path.join(ROOT, "content", "memes");
const ORIGINS = new Set([
  "http://localhost:1313",
  "http://localhost:1616",
  "http://127.0.0.1:1616",
  "http://127.0.0.1:1313",
]);
const SLUG = /^[a-z0-9-]+$/;

// Values from the environment or from .env.local (never printed).
const ENV_LOCAL = await fs.readFile(path.join(ROOT, ".env.local"), "utf8").catch(() => "");
function envVar(name) {
  if (process.env[name]) return process.env[name];
  const m = ENV_LOCAL.match(new RegExp(`^(?:export\\s+)?${name}=(.*)$`, "m"));
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
}
const TUNNEL_SITE = envVar("TUNNEL_SITE_URL").replace(/\/+$/, "");
if (TUNNEL_SITE) ORIGINS.add(TUNNEL_SITE);
const TOKEN = envVar("RASCUNHOS_TOKEN");
if (TOKEN.length < 16) {
  console.error("faltou RASCUNHOS_TOKEN (16+ caracteres) no .env.local");
  process.exit(1);
}
function tokenOk(given) {
  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(res, status, body, origin) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
  if (origin) headers["Access-Control-Allow-Origin"] = origin;
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function findDraft(slug) {
  const years = (await fs.readdir(MEMES, { withFileTypes: true })).filter(
    (d) => d.isDirectory() && /^\d{4}$/.test(d.name),
  );
  for (const y of years) {
    const draft = path.join(MEMES, y.name, `rascunho-${slug}.md`);
    if (await exists(draft))
      return { draft, target: path.join(MEMES, y.name, `${slug}.md`) };
  }
  return null;
}

// Drops `draft:` and `url:` lines from the front matter only (between the first two `---`).
function clean(text) {
  const lines = text.split("\n");
  if (lines[0].trim() !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end < 0) return null;
  const fm = lines.slice(1, end).filter((l) => !/^(draft|url)\s*:/.test(l));
  return ["---", ...fm, ...lines.slice(end)].join("\n");
}

async function approve(slug) {
  const found = await findDraft(slug);
  if (!found)
    return [404, { ok: false, error: `rascunho-${slug}.md não existe` }];
  if (await exists(found.target))
    return [409, { ok: false, error: `${slug}.md já existe` }];
  const out = clean(await fs.readFile(found.draft, "utf8"));
  if (out === null) return [422, { ok: false, error: "front matter inválido" }];
  await fs.writeFile(found.target, out, { flag: "wx" }); // wx: never overwrite
  await fs.unlink(found.draft);
  console.log(`aprovado: ${path.relative(ROOT, found.target)}`);
  return [
    200,
    {
      ok: true,
      slug,
      file: path.relative(ROOT, found.target),
      url: `/${slug}/`,
    },
  ];
}

// POST /deletar: moves the draft post, its watermarked media (media/<key>, poster too) and the unmarked originals
// (media-originals/<key>, plus <name>.pt.jpg) to the macOS Trash, so a slip can still be undone from Finder.
const KEY_RE = /^\d{4}\/\d{2}\/[a-z0-9][a-z0-9.-]*$/;
async function toTrash(file) {
  const trash = path.join(os.homedir(), ".Trash");
  const base = path.basename(file);
  let dest = path.join(trash, base);
  if (await exists(dest)) dest = path.join(trash, `${Date.now()}-${base}`);
  await fs.rename(file, dest).catch(async (e) => {
    if (e.code !== "EXDEV") throw e;
    await fs.copyFile(file, dest);
    await fs.unlink(file);
  });
}
async function remove(slug) {
  const found = await findDraft(slug);
  if (!found) return [404, { ok: false, error: `rascunho-${slug}.md não existe` }];
  const text = await fs.readFile(found.draft, "utf8");
  const keys = [...text.matchAll(/^(?:media|poster):\s*"?([^"\n]+)"?\s*$/gm)]
    .map((m) => m[1].trim())
    .filter((k) => KEY_RE.test(k));
  const files = [found.draft];
  for (const k of keys) {
    files.push(path.join(ROOT, "media", k), path.join(ROOT, "media-originals", k));
    const pt = k.replace(/\.[a-z0-9]+$/, ".pt.jpg");
    if (pt !== k) files.push(path.join(ROOT, "media-originals", pt));
  }
  const removed = [];
  for (const f of files) {
    if (!(await exists(f))) continue;
    await toTrash(f);
    removed.push(path.relative(ROOT, f));
  }
  console.log(`deletado (Lixeira): ${removed.join(", ")}`);
  return [200, { ok: true, slug, removed }];
}

const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (!origin || !ORIGINS.has(origin))
    return send(res, 403, { ok: false, error: "origin não permitida" });

  const { pathname } = new URL(req.url, `http://${HOST}`);
  if (pathname !== "/aprovar" && pathname !== "/deletar")
    return send(res, 404, { ok: false, error: "não encontrado" }, origin);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Rascunhos-Token",
      "Access-Control-Allow-Private-Network": "true",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    });
    return res.end();
  }
  if (req.method !== "POST")
    return send(res, 405, { ok: false, error: "só POST" }, origin);
  if (!tokenOk(req.headers["x-rascunhos-token"]))
    return send(res, 401, { ok: false, error: "senha errada" }, origin);

  let body = "";
  req.setEncoding("utf8");
  req.on("data", (c) => {
    body += c;
    if (body.length > 1024) {
      send(res, 413, { ok: false, error: "corpo grande demais" }, origin);
      req.destroy();
    }
  });
  req.on("end", async () => {
    if (res.headersSent) return;
    let slug;
    try {
      slug = JSON.parse(body).slug;
    } catch {
      return send(res, 400, { ok: false, error: "JSON inválido" }, origin);
    }
    if (typeof slug !== "string" || !SLUG.test(slug))
      return send(res, 400, { ok: false, error: "slug inválido" }, origin);
    try {
      const [status, out] = pathname === "/deletar" ? await remove(slug) : await approve(slug);
      send(res, status, out, origin);
    } catch (e) {
      console.error(e);
      send(res, 500, { ok: false, error: "erro no servidor" }, origin);
    }
  });
});

server.listen(PORT, HOST, () =>
  console.log(`rascunhos: http://${HOST}:${PORT}/aprovar (Ctrl+C pra parar)`),
);
