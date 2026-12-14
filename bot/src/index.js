// perdi-bot: Telegram webhook -> media in R2 + a markdown post committed to GitHub.
// Cloudflare Pages rebuilds the site on every commit, so the meme is live about a minute later.
//
// Secrets (wrangler secret put): TELEGRAM_TOKEN, TELEGRAM_SECRET, ALLOWED_CHAT_IDS,
//   GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY (GitHub App: commits show as the app's bot)
// Vars (wrangler.toml): GITHUB_REPO, GITHUB_BRANCH, MEDIA_BASE_URL, SITE_URL
// Bindings: MEDIA (public R2 bucket), ORIGINALS (private R2 bucket), IMAGES (Cloudflare Images, for the watermark)

const TG = 'https://api.telegram.org';
const GH = 'https://api.github.com';
const MAX_DOWNLOAD = 20 * 1024 * 1024; // Bot API getFile limit

const EXT = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === '/contato') return contact(req, env);
    if (req.method !== 'POST' || url.pathname !== '/telegram') {
      return new Response('not found', { status: 404 });
    }
    if (req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.TELEGRAM_SECRET) {
      return new Response('forbidden', { status: 403 });
    }
    const update = await req.json();
    // Answer Telegram at once (it retries slow webhooks) and do the work after.
    ctx.waitUntil(handle(update, env));
    return new Response('ok');
  },
};

async function handle(update, env) {
  const msg = update.message;
  if (!msg) return;
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();

  // Lets you find the chat id to put in ALLOWED_CHAT_IDS.
  if (text === '/id') return reply(env, chatId, `chat id: ${chatId}`);

  const allowed = (env.ALLOWED_CHAT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(String(chatId))) return;

  try {
    if (text.startsWith('/apagar')) return await remove(env, chatId, text.split(/\s+/)[1]);
    if (text === '/start' || text === '/ajuda') return await reply(env, chatId, HELP);

    const media = pickMedia(msg);
    if (!media) return await reply(env, chatId, 'Manda uma foto, gif ou vídeo com legenda. /ajuda');
    await publish(env, chatId, msg, media);
  } catch (err) {
    console.error(err);
    await reply(env, chatId, `Deu ruim: ${err.message}`);
  }
}

const HELP = [
  'Manda foto, gif ou vídeo com legenda:',
  'primeira linha = título, #tags em qualquer lugar, o resto vira texto.',
  '',
  'Categoria: gif vai pra GIFs, vídeo pra Vídeos, imagem pra Memes aleatórios.',
  'Pra mudar, põe na legenda #imagem, #meme, #gif ou #video.',
  '#destaque coloca o meme no slider da home.',
  '',
  'Marca d\'água: o logo vai no canto inferior esquerdo. Se tiver legenda ali,',
  'escolhe outro canto com #marca-se (superior esquerdo), #marca-sd (superior direito),',
  '#marca-ie (inferior esquerdo) ou #marca-id (inferior direito).',
  '#marca-p deixa o logo menor (dá pra juntar com o canto: #marca-p #marca-sd).',
  '',
  'Link do YouTube também vale (só o link + legenda, numa mensagem de texto).',
  '/apagar <slug> tira um meme do ar.',
].join('\n');

// Category hashtags. They pick the category and do not become tags.
const CATEGORY_TAGS = {
  meme: 'memes-aleatorios', memes: 'memes-aleatorios',
  imagem: 'imagens-aleatorias', imagens: 'imagens-aleatorias', foto: 'imagens-aleatorias',
  gif: 'gifs', gifs: 'gifs',
  video: 'videos', videos: 'videos', 'vídeo': 'videos', 'vídeos': 'videos',
};
const DEFAULT_CATEGORY = { loop: 'gifs', video: 'videos', youtube: 'videos', image: 'memes-aleatorios' };

// Pages that live at the root like memes do: a meme must never take one of these slugs.
const RESERVED = new Set([
  'gifs', 'videos', 'memes-aleatorios', 'imagens-aleatorias', 'sobre', 'contato',
  'tags', 'categorias', 'memes', 'pagina', 'index', 'admin', 'api', 'fonts', 'css', 'js',
]);

function pickMedia(msg) {
  if (msg.animation) {
    const a = msg.animation;
    return { kind: 'loop', file: a, mime: a.mime_type || 'video/mp4', thumb: a.thumbnail, w: a.width, h: a.height };
  }
  if (msg.video) {
    const v = msg.video;
    return { kind: 'video', file: v, mime: v.mime_type || 'video/mp4', thumb: v.thumbnail, w: v.width, h: v.height };
  }
  if (msg.photo?.length) {
    const p = msg.photo[msg.photo.length - 1];
    return { kind: 'image', file: p, mime: 'image/jpeg', w: p.width, h: p.height };
  }
  const d = msg.document;
  if (d && EXT[d.mime_type]) {
    const kind = d.mime_type.startsWith('video/') ? 'video' : 'image';
    return { kind, file: d, mime: d.mime_type, thumb: d.thumbnail };
  }
  const yt = youtubeId(msg.text || msg.caption || '');
  if (yt) return { kind: 'youtube', youtube: yt };
  return null;
}

function youtubeId(s) {
  const m = s.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : null;
}

// Watermark corner hashtags: superior/inferior + esquerda/direita. They never become tags.
const CORNER_TAGS = {
  se: { top: true, left: true }, sd: { top: true, right: true },
  ie: { bottom: true, left: true }, id: { bottom: true, right: true },
};

function parseCaption(raw) {
  let corner = 'ie';
  let small = false;
  const noLinks = raw
    .replace(/https?:\/\/\S+/g, '')
    .replace(/#marca-(se|sd|ie|id|p)(?![\p{L}\p{N}_-])/giu, (_, c) => {
      c = c.toLowerCase();
      if (c === 'p') small = true;
      else corner = c;
      return '';
    });
  const tags = [...new Set([...noLinks.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1].toLowerCase()))];
  const lines = noLinks.replace(/#[\p{L}\p{N}_]+/gu, '').split('\n').map((l) => l.trim());
  const title = lines.find(Boolean) || '';
  const body = lines.slice(lines.indexOf(title) + 1).join('\n').trim();
  return { title, tags, body, corner, small };
}

function slugify(s) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '') || 'meme';
}

// Brasília time, as Hugo front matter wants it.
function nowBRT() {
  const d = new Date(Date.now() - 3 * 3600 * 1000);
  return { iso: d.toISOString().slice(0, 19) + '-03:00', yyyy: d.toISOString().slice(0, 4), mm: d.toISOString().slice(5, 7) };
}

async function publish(env, chatId, msg, media) {
  const { title, tags, body, corner, small } = parseCaption(msg.caption || msg.text || '');
  if (!title) return reply(env, chatId, 'Faltou a legenda: a primeira linha vira o título.');

  const now = nowBRT();
  const slug = await freeSlug(env, slugify(title));
  let category = media.mime === 'image/gif' ? 'gifs' : DEFAULT_CATEGORY[media.kind];
  let featured = false;
  const plainTags = [];
  for (const t of tags) {
    if (CATEGORY_TAGS[t]) category = CATEGORY_TAGS[t];
    else if (t === 'destaque') featured = true;
    else plainTags.push(t);
  }
  const fm = {
    title,
    date: now.iso,
    categorias: [category],
    tags: plainTags,
    kind: media.kind,
  };
  if (featured) fm.featured = true;

  if (media.kind === 'youtube') {
    fm.youtube = media.youtube;
  } else {
    if (media.file.file_size > MAX_DOWNLOAD) {
      return reply(env, chatId, 'Arquivo maior que 20 MB, o Telegram não deixa o bot baixar. Comprime e manda de novo.');
    }
    const key = `${now.yyyy}/${now.mm}/${slug}.${EXT[media.mime] || 'bin'}`;
    // Still images get the perdi.com.br logo burned in (bottom left, or the #marca-xx corner; #marca-p makes it
    // smaller). Gifs and videos never do.
    const mark = media.kind === 'image' && media.mime !== 'image/gif' && { corner, small };
    fm.media = await store(env, media.file.file_id, key, media.mime, mark);
    if (media.thumb) {
      fm.poster = await store(env, media.thumb.file_id, `${now.yyyy}/${now.mm}/${slug}.poster.jpg`, 'image/jpeg');
    }
    if (media.w && media.h) {
      fm.width = media.w;
      fm.height = media.h;
    }
  }

  const md = toMarkdown(fm, body);
  await ghPut(env, `content/memes/${now.yyyy}/${slug}.md`, md, `feat(memes): add ${slug}`);
  await reply(env, chatId, `Foi! No ar em ~1 min:\n${env.SITE_URL}/${slug}/`);
}

function toMarkdown(fm, body) {
  // JSON strings are valid YAML, so titles with quotes or colons need no special care.
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return `---\n${lines.join('\n')}\n---\n${body ? `\n${body}\n` : ''}`;
}

const FIRST_YEAR = 2026;

// Posts live in content/memes/<year>/<slug>.md, but the URL is /<slug>/ with no year,
// so a slug must be free in every year folder.
async function findPost(env, slug) {
  for (let y = Number(nowBRT().yyyy); y >= FIRST_YEAR; y--) {
    const file = await ghGet(env, `content/memes/${y}/${slug}.md`);
    if (file) return file;
  }
  return null;
}

async function freeSlug(env, base) {
  for (let i = 1; i < 20; i++) {
    const slug = i === 1 && !RESERVED.has(base) ? base : `${base}-${i}`;
    if (RESERVED.has(slug)) continue;
    if (!(await findPost(env, slug))) return slug;
  }
  return `${base}-${Date.now().toString(36)}`;
}

// mark: false, or { corner: se|sd|ie|id, small: bool }.
async function store(env, fileId, key, mime, mark = false) {
  const info = await tg(env, 'getFile', { file_id: fileId });
  const res = await fetch(`${TG}/file/bot${env.TELEGRAM_TOKEN}/${info.file_path}`);
  if (!res.ok) throw new Error(`download do Telegram falhou (${res.status})`);

  let body = res.body;
  if (mark) {
    const original = await res.arrayBuffer();
    // The untouched file goes to a private bucket, so a new logo can be applied again later.
    if (env.ORIGINALS) await env.ORIGINALS.put(key, original, { httpMetadata: { contentType: mime } });
    body = await watermark(env, original, mime, mark.corner, mark.small);
  }
  await env.MEDIA.put(key, body, {
    httpMetadata: { contentType: mime, cacheControl: 'public, max-age=31536000, immutable' },
  });
  return `${env.MEDIA_BASE_URL}/${key}`;
}

// Same rules as scripts/watermark.sh: logo ~24% of the width (150 to 520 px, at most half), margin ~2.5%.
// corner: se, sd, ie (default, bottom left) or id. The script picks the calmest corner by itself; the bot
// cannot look at the pixels cheaply, so the caption picks it with #marca-xx. small (#marca-p): ~14% of the
// width (90 to 300 px), for images with text in every corner.
async function watermark(env, bytes, mime, corner = 'ie', small = false) {
  if (!env.IMAGES) return bytes;
  const logo = await env.MEDIA.get('brand/watermark.png');
  if (!logo) {
    console.warn('brand/watermark.png missing in R2: publishing without watermark');
    return bytes;
  }
  const stream = () => new Blob([bytes]).stream();
  const { width: w, height: h } = await env.IMAGES.info(stream());
  const lw = small
    ? Math.min(Math.max(Math.round(w * 0.14), 90), 300, Math.floor(w / 2))
    : Math.min(Math.max(Math.round(w * 0.24), 150), 520, Math.floor(w / 2));
  const m = Math.max(8, Math.round(Math.min(w, h) * 0.025));
  const format = ['image/png', 'image/webp'].includes(mime) ? mime : 'image/jpeg';
  const pos = Object.fromEntries(Object.keys(CORNER_TAGS[corner] || CORNER_TAGS.ie).map((side) => [side, m]));
  const out = await env.IMAGES.input(stream())
    .draw(env.IMAGES.input(logo.body).transform({ width: lw }), { ...pos, opacity: 0.92 })
    .output({ format, quality: 86 });
  return out.image();
}
async function remove(env, chatId, slug) {
  if (!slug) return reply(env, chatId, 'Uso: /apagar <slug> (o pedaço da URL depois de perdi.com.br/)');
  slug = slugify(slug.replace(/^https?:\/\/[^/]+\//, ''));
  const file = await findPost(env, slug);
  if (!file) return reply(env, chatId, `Não achei "${slug}".`);

  const md = b64decode(file.content);
  for (const url of md.match(/https?:\/\/[^"\s]+/g) || []) {
    if (!url.startsWith(env.MEDIA_BASE_URL + '/')) continue;
    const key = url.slice(env.MEDIA_BASE_URL.length + 1);
    await env.MEDIA.delete(key);
    if (env.ORIGINALS) await env.ORIGINALS.delete(key);
  }
  await gh(env, 'DELETE', file.path, { message: `feat(memes): remove ${slug}`, sha: file.sha, branch: env.GITHUB_BRANCH });
  await reply(env, chatId, `Apagado: ${slug}`);
}

// --- Contact form (perdi.com.br/contato) -> Telegram ---

async function contact(req, env) {
  const origins = (env.CONTACT_ORIGINS || '').split(',').map((s) => s.trim());
  const origin = req.headers.get('origin') || '';
  const cors = {
    'access-control-allow-origin': origins.includes(origin) ? origin : origins[0] || '',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    vary: 'origin',
  };
  const out = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return out(405, { error: 'método não permitido' });
  if (!origins.includes(origin)) return out(403, { error: 'origem não permitida' });

  let form;
  try { form = await req.formData(); } catch { return out(400, { error: 'formulário inválido' }); }
  const field = (k, max) => String(form.get(k) || '').trim().slice(0, max);

  // Honeypot: people never see this field, bots fill it. Pretend it worked.
  if (field('site', 200)) return out(200, { ok: true });

  const name = field('nome', 120);
  const email = field('email', 200);
  const subject = field('assunto', 60);
  const message = field('mensagem', 4000);
  if (!name || !message) return out(400, { error: 'Faltou nome ou mensagem.' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return out(400, { error: 'Esse e-mail não parece certo.' });

  if (env.TURNSTILE_SECRET) {
    const check = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({
        secret: env.TURNSTILE_SECRET,
        response: field('cf-turnstile-response', 2048),
        remoteip: req.headers.get('cf-connecting-ip') || '',
      }),
    }).then((r) => r.json());
    if (!check.success) return out(400, { error: 'Não deu pra confirmar que você é gente. Tenta de novo.' });
  }

  const admin = (env.ALLOWED_CHAT_IDS || '').split(',')[0]?.trim();
  if (!admin) return out(500, { error: 'contato não configurado' });
  const text = [
    `📬 Contato pelo site${subject ? ` (${subject})` : ''}`,
    `De: ${name}${email ? ` <${email}>` : ''}`,
    '',
    message,
  ].join('\n');
  try {
    await reply(env, admin, text);
  } catch (err) {
    console.error(err);
    return out(502, { error: 'Não deu pra enviar agora. Tenta daqui a pouco.' });
  }
  return out(200, { ok: true });
}

// --- Telegram ---

async function tg(env, method, payload) {
  const res = await fetch(`${TG}/bot${env.TELEGRAM_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`Telegram ${method}: ${data.description}`);
  return data.result;
}

function reply(env, chatId, text) {
  return tg(env, 'sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true } });
}

// --- GitHub App auth ---
// GITHUB_APP_PRIVATE_KEY is the app's key as PKCS#8: single-line base64 of the DER, made locally with
//   openssl pkcs8 -topk8 -nocrypt -in key.pem -outform DER | base64 | tr -d '\n'
// (a PEM "BEGIN PRIVATE KEY" also works). GitHub hands out PKCS#1 ("BEGIN RSA PRIVATE KEY"), which
// WebCrypto can't import, so that conversion has to happen before `wrangler secret put`.

const GH_HEADERS = {
  accept: 'application/vnd.github+json',
  'user-agent': 'perdi-bot',
  'x-github-api-version': '2022-11-28',
};

let ghToken = null; // { token, refreshAt } cached per isolate

function b64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function importAppKey(raw) {
  const s = String(raw || '');
  if (/BEGIN RSA PRIVATE KEY/.test(s)) {
    throw new Error('GITHUB_APP_PRIVATE_KEY está em PKCS#1 (BEGIN RSA PRIVATE KEY). Converta pra PKCS#8 com openssl pkcs8 -topk8 -nocrypt (ver README).');
  }
  const b64 = s.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  let der;
  try {
    der = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  } catch {
    throw new Error('GITHUB_APP_PRIVATE_KEY inválida: tem que ser a chave PKCS#8 em base64 (ver README).');
  }
}

async function appJwt(appId, privateKey, now = Math.floor(Date.now() / 1000)) {
  const key = await importAppKey(privateKey);
  const enc = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));
  const data = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iat: now - 60, exp: now + 540, iss: String(appId) })}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(data));
  return `${data}.${b64url(new Uint8Array(sig))}`;
}

async function installationToken(env) {
  if (ghToken && Date.now() < ghToken.refreshAt) return ghToken.token;
  const { GITHUB_APP_ID: appId, GITHUB_APP_INSTALLATION_ID: instId, GITHUB_APP_PRIVATE_KEY: pk } = env;
  if (!appId || !instId || !pk) {
    throw new Error('GitHub App não configurado: faltam GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID ou GITHUB_APP_PRIVATE_KEY (make bot-secrets).');
  }
  const jwt = await appJwt(appId, pk);
  const res = await fetch(`${GH}/app/installations/${encodeURIComponent(instId)}/access_tokens`, {
    method: 'POST',
    headers: { ...GH_HEADERS, authorization: `Bearer ${jwt}` },
  });
  if (!res.ok) {
    console.error(`GitHub access_tokens: ${res.status}`);
    const why = res.status === 401 ? 'GITHUB_APP_ID ou a chave privada não batem'
      : res.status === 404 ? 'GITHUB_APP_INSTALLATION_ID errado ou o app não está instalado no repo'
      : `HTTP ${res.status}`;
    throw new Error(`Não consegui autenticar no GitHub como app (${why}).`);
  }
  const { token, expires_at } = await res.json();
  // Refresh 5 min before GitHub expires it (tokens last 1 h).
  ghToken = { token, refreshAt: new Date(expires_at).getTime() - 5 * 60 * 1000 };
  return token;
}

// --- GitHub contents API ---

async function gh(env, method, path, body) {
  const res = await fetch(`${GH}/repos/${env.GITHUB_REPO}/contents/${path}`, {
    method,
    headers: {
      ...GH_HEADERS,
      authorization: `Bearer ${await installationToken(env)}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (method === 'GET' && res.status === 404) return null;
  if (res.status === 401) {
    ghToken = null; // revoked or expired early: fetch a fresh one next time
    throw new Error('O GitHub recusou o token do app (401). Tenta de novo; se continuar, confere os segredos do GitHub App.');
  }
  if (res.status === 403) {
    throw new Error(`O GitHub negou ${method} ${path} (403): o app precisa de Contents read/write e estar instalado neste repo.`);
  }
  if (!res.ok) throw new Error(`GitHub ${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

function ghGet(env, path) {
  return gh(env, 'GET', `${path}?ref=${env.GITHUB_BRANCH}`);
}

function ghPut(env, path, text, message) {
  return gh(env, 'PUT', path, { message, content: b64encode(text), branch: env.GITHUB_BRANCH });
}

function b64encode(text) {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function b64decode(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
