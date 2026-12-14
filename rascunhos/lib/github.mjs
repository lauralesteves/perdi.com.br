// GitHub App auth + contents API (port of bot/src/index.js to node:crypto).
// Env: GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY (single-line base64 of the PKCS#8 DER,
// as in .env.local: openssl pkcs8 -topk8 -nocrypt -in key.pem -outform DER | base64 | tr -d '\n'; a PEM works too).
// GITHUB_REPO (default lauralesteves/perdi.com.br), GITHUB_BRANCH (default main).
import { createPrivateKey, sign } from "node:crypto";

const GH = "https://api.github.com";
const HEADERS = {
  accept: "application/vnd.github+json",
  "user-agent": "perdi-rascunhos",
  "x-github-api-version": "2022-11-28",
};

const b64url = (buf) => Buffer.from(buf).toString("base64url");

function importAppKey(raw) {
  const s = String(raw || "").trim();
  try {
    if (s.includes("-----BEGIN")) return createPrivateKey({ key: s.replace(/\\n/g, "\n"), format: "pem" });
    return createPrivateKey({ key: Buffer.from(s.replace(/\s+/g, ""), "base64"), format: "der", type: "pkcs8" });
  } catch {
    throw new Error("GITHUB_APP_PRIVATE_KEY inválida: tem que ser a chave PKCS#8 em base64 (ver README).");
  }
}

export function appJwt(appId, privateKey, now = Math.floor(Date.now() / 1000)) {
  const key = importAppKey(privateKey);
  const enc = (obj) => b64url(JSON.stringify(obj));
  const data = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iat: now - 60, exp: now + 540, iss: String(appId) })}`;
  return `${data}.${b64url(sign("RSA-SHA256", Buffer.from(data), key))}`;
}

export function githubClient(env) {
  const { GITHUB_APP_ID: appId, GITHUB_APP_INSTALLATION_ID: instId, GITHUB_APP_PRIVATE_KEY: pk } = env;
  const repo = env.GITHUB_REPO || "lauralesteves/perdi.com.br";
  const branch = env.GITHUB_BRANCH || "main";
  let cached = null; // { token, refreshAt }

  async function token() {
    if (cached && Date.now() < cached.refreshAt) return cached.token;
    if (!appId || !instId || !pk) throw new Error("GitHub App não configurado: faltam GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID ou GITHUB_APP_PRIVATE_KEY.");
    const res = await fetch(`${GH}/app/installations/${encodeURIComponent(instId)}/access_tokens`, {
      method: "POST",
      headers: { ...HEADERS, authorization: `Bearer ${appJwt(appId, pk)}` },
    });
    if (!res.ok) {
      const why = res.status === 401 ? "GITHUB_APP_ID ou a chave privada não batem"
        : res.status === 404 ? "GITHUB_APP_INSTALLATION_ID errado ou o app não está instalado no repo"
        : `HTTP ${res.status}`;
      throw new Error(`não consegui autenticar no GitHub como app (${why})`);
    }
    const { token: t, expires_at } = await res.json();
    cached = { token: t, refreshAt: new Date(expires_at).getTime() - 5 * 60 * 1000 };
    return t;
  }

  async function contents(method, filePath, body) {
    const q = method === "GET" ? `?ref=${encodeURIComponent(branch)}` : "";
    const res = await fetch(`${GH}/repos/${repo}/contents/${filePath}${q}`, {
      method,
      headers: { ...HEADERS, authorization: `Bearer ${await token()}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (method === "GET" && res.status === 404) return null;
    if (res.status === 401) {
      cached = null;
      throw new Error("o GitHub recusou o token do app (401); tenta de novo");
    }
    if (!res.ok) throw new Error(`GitHub ${method} ${filePath}: ${res.status} ${(await res.text()).slice(0, 300)}`);
    return res.json();
  }

  return {
    repo,
    branch,
    token,
    get: (p) => contents("GET", p),
    // Creates a file (fails with 422 if it already exists, since no sha is sent).
    create: (p, text, message) =>
      contents("PUT", p, { message, content: Buffer.from(text, "utf8").toString("base64"), branch }),
  };
}
