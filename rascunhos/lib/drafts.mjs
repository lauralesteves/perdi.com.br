// Drafts on disk. DRAFTS_DIR mirrors the repo layout, so the scout briefs work the same with or without it:
//   <D>/content/memes/YYYY/rascunho-<slug>.md   post (draft: true)
//   <D>/media/YYYY/MM/<slug>.<ext>               watermarked media (what goes to perdi-media), poster too
//   <D>/media-originals/YYYY/MM/<slug>.jpg       unmarked original (+ <slug>.pt.jpg), what goes to perdi-originals
//   <D>/.trash/<stamp>-<slug>/...                deleted drafts, purged after 7 days
import fs from "node:fs/promises";
import path from "node:path";

export const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
export const KEY_RE = /^\d{4}\/\d{2}\/[a-z0-9][a-z0-9.-]*$/;
export const KINDS = new Set(["image", "loop", "video", "youtube"]);
// Pages that live at the site root like memes do (same list as the bot).
export const RESERVED = new Set([
  "gifs", "videos", "memes-aleatorios", "imagens-aleatorias", "sobre", "contato",
  "tags", "categorias", "memes", "pagina", "index", "admin", "api", "fonts", "css", "js", "rascunhos",
]);

export async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

// Front matter: the flat YAML subset the drafts use (strings, numbers, booleans, inline arrays of strings).
export function parseFrontMatter(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0].trim() !== "---") throw new Error("não começa com ---");
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) throw new Error("front matter sem o --- de fechamento");
  const data = {};
  for (const [i, line] of lines.slice(1, end).entries()) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*?)\s*$/);
    if (!m) throw new Error(`linha ${i + 2} não é "chave: valor": ${line}`);
    data[m[1]] = parseValue(m[2], i + 2);
  }
  return { data, body: lines.slice(end + 1).join("\n"), fmEnd: end };
}

function parseValue(v, n) {
  if (v === "") return "";
  if (v === "true" || v === "false") return v === "true";
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v);
    } catch {
      throw new Error(`linha ${n}: string entre aspas inválida`);
    }
  }
  if (v.startsWith("'")) {
    if (!v.endsWith("'") || v.length < 2) throw new Error(`linha ${n}: string entre aspas inválida`);
    return v.slice(1, -1).replace(/''/g, "'");
  }
  if (v.startsWith("[")) {
    try {
      const arr = JSON.parse(v);
      if (Array.isArray(arr)) return arr;
    } catch {}
    throw new Error(`linha ${n}: lista inválida (use ["a", "b"])`);
  }
  return v;
}

// Width/height from the file header: JPEG (SOF marker), PNG (IHDR), GIF, WebP. null when unknown.
export async function imageSize(file) {
  const fh = await fs.open(file, "r");
  try {
    const { size } = await fh.stat();
    const buf = Buffer.alloc(Math.min(size, 512 * 1024));
    await fh.read(buf, 0, buf.length, 0);
    if (buf[0] === 0x89 && buf.toString("ascii", 1, 4) === "PNG") return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (buf.toString("ascii", 0, 3) === "GIF") return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
      const t = buf.toString("ascii", 12, 16);
      if (t === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (t === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (t === "VP8L") {
        const b = buf.readUInt32LE(21);
        return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 };
      }
      return null;
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) return null;
        const marker = buf[i + 1];
        if (marker === 0xff) { i++; continue; }
        const len = buf.readUInt16BE(i + 2);
        // SOF0..SOF15, minus DHT (C4), JPG (C8) and DAC (CC)
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
          return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        i += 2 + len;
      }
    }
    return null;
  } finally {
    await fh.close();
  }
}

export const MIME = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
};
export const mimeOf = (p) => MIME[path.extname(p).toLowerCase()] || "application/octet-stream";

// Every draft file under <D>/content/memes/YYYY/.
export async function listDraftFiles(D) {
  const root = path.join(D, "content", "memes");
  const years = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const y of years) {
    if (!y.isDirectory() || !/^\d{4}$/.test(y.name)) continue;
    for (const f of await fs.readdir(path.join(root, y.name))) {
      const m = f.match(/^rascunho-(.+)\.md$/);
      if (m) out.push({ slug: m[1], year: y.name, file: path.join(root, y.name, f) });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

export async function findDraft(D, slug) {
  return (await listDraftFiles(D)).find((d) => d.slug === slug) || null;
}

// The local files that belong to a draft (only those that exist).
export async function draftFiles(D, draft, data) {
  const media = [];
  const originals = [];
  for (const field of ["media", "poster"]) {
    const k = data[field];
    if (typeof k !== "string" || !KEY_RE.test(k)) continue;
    const m = path.join(D, "media", k);
    if (await exists(m)) media.push({ key: k, path: m });
    const o = path.join(D, "media-originals", k);
    if (await exists(o)) originals.push({ key: k, path: o });
    const pt = k.replace(/\.[a-z0-9]+$/, ".pt.jpg");
    const op = path.join(D, "media-originals", pt);
    if (pt !== k && (await exists(op))) originals.push({ key: pt, path: op });
  }
  return { media, originals };
}

// Problems that block approval (errors) and things worth a look (warnings).
export async function validateDraft(D, draft) {
  const errors = [];
  const warnings = [];
  let fm;
  try {
    fm = parseFrontMatter(await fs.readFile(draft.file, "utf8"));
  } catch (e) {
    return { errors: [`front matter: ${e.message}`], warnings, data: {} };
  }
  const d = fm.data;
  if (!SLUG_RE.test(draft.slug)) errors.push(`slug inválido: ${draft.slug}`);
  if (RESERVED.has(draft.slug)) errors.push(`slug reservado: ${draft.slug}`);
  if (typeof d.title !== "string" || !d.title.trim()) errors.push("falta title");
  if (typeof d.date !== "string" || Number.isNaN(Date.parse(d.date))) errors.push("date ausente ou inválida");
  else if (!d.date.startsWith(draft.year)) warnings.push(`date (${d.date.slice(0, 4)}) fora da pasta ${draft.year}`);
  if (!KINDS.has(d.kind)) errors.push(`kind inválido: ${d.kind ?? "(falta)"}`);
  if (!Array.isArray(d.tags) || !d.tags.length) errors.push("falta tags");
  if (!Array.isArray(d.categorias) || !d.categorias.length) errors.push("falta categorias");
  if (d.draft !== true) warnings.push("sem draft: true");
  if (d.traduzir === true && !d.traduzir_falhou) warnings.push("tradução pendente (traduzir: true)");
  if (d.traduzir_falhou) warnings.push(`tradução falhou: ${d.traduzir_falhou}`);

  if (d.kind && d.kind !== "youtube") {
    if (typeof d.media !== "string" || !KEY_RE.test(d.media)) errors.push(`media tem que ser AAAA/MM/<arquivo> (veio ${JSON.stringify(d.media)})`);
    else if (!(await exists(path.join(D, "media", d.media)))) errors.push(`falta o arquivo media/${d.media}`);
    if (!Number.isInteger(d.width) || !Number.isInteger(d.height) || d.width <= 0 || d.height <= 0) errors.push("width/height ausentes ou inválidos");
    if (d.poster !== undefined) {
      if (typeof d.poster !== "string" || !KEY_RE.test(d.poster)) errors.push("poster inválido");
      else if (!(await exists(path.join(D, "media", d.poster)))) errors.push(`falta o arquivo media/${d.poster}`);
    }
    if (d.kind === "image" && typeof d.media === "string" && KEY_RE.test(d.media) && (await exists(path.join(D, "media", d.media)))) {
      const size = await imageSize(path.join(D, "media", d.media)).catch(() => null);
      if (!size) errors.push(`não consegui ler as dimensões de media/${d.media}`);
      else if (size.w !== d.width || size.h !== d.height) errors.push(`dimensões não batem: arquivo ${size.w}x${size.h}, front matter ${d.width}x${d.height}`);
      if (!(await exists(path.join(D, "media-originals", d.media)))) warnings.push("sem original em media-originals/");
    }
  }
  return { errors, warnings, data: d };
}

// The post as it goes to the repo: front matter without draft/url (and the scout's internal traduzir lines).
export function finalPost(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  const fm = lines.slice(1, end).filter((l) => !/^(draft|url|traduzir|traduzir_falhou)\s*:/.test(l));
  return ["---", ...fm, ...lines.slice(end)].join("\n");
}

// Moves files to <D>/.trash/<stamp>-<slug>/, keeping their path relative to D.
export async function toTrash(D, slug, files) {
  const dir = path.join(D, ".trash", `${Date.now()}-${slug}`);
  const moved = [];
  for (const f of files) {
    if (!(await exists(f))) continue;
    const rel = path.relative(D, f);
    const dest = path.join(dir, rel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(f, dest);
    moved.push(rel);
  }
  return moved;
}

export async function purgeTrash(D, maxAgeMs = 7 * 24 * 3600 * 1000) {
  const dir = path.join(D, ".trash");
  const purged = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const stamp = Number(e.name.split("-")[0]);
    if (!e.isDirectory() || !stamp || Date.now() - stamp < maxAgeMs) continue;
    await fs.rm(path.join(dir, e.name), { recursive: true, force: true });
    purged.push(e.name);
  }
  return purged;
}
