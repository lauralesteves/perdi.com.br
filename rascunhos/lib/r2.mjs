// Cloudflare R2 through its S3 API, signed with AWS Signature V4 (node:crypto, no SDK).
// Env: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY (an R2 API token with Object Read & Write on
// perdi-media and perdi-originals only).
import { createHash, createHmac } from "node:crypto";

const sha256hex = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

// RFC 3986 encoding, as SigV4 wants it ('/' kept in paths).
function enc(s, keepSlash = false) {
  const out = encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return keepSlash ? out.replace(/%2F/g, "/") : out;
}

function canonicalQuery(searchParams) {
  return [...searchParams]
    .map(([k, v]) => [enc(k), enc(v)])
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

// Signs a request. headers: plain object (host is added from the URL if missing). Returns the headers to send,
// including authorization. payloadHash defaults to the sha256 of body; S3 needs it in x-amz-content-sha256,
// which the caller adds (the generic test vectors do not sign it).
// S3 paths are encoded once (no double encoding, unlike other services).
export function signV4({ method, url, headers = {}, body = "", payloadHash, accessKeyId, secretAccessKey, region, service, date = new Date() }) {
  const u = new URL(url);
  const amzDate = date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const h = {};
  for (const [k, v] of Object.entries(headers)) h[k.toLowerCase()] = String(v).trim().replace(/\s+/g, " ");
  h.host ??= u.host;
  h["x-amz-date"] ??= amzDate;
  const names = Object.keys(h).sort();
  const hash = payloadHash ?? sha256hex(body);
  const canonicalRequest = [
    method,
    u.pathname.split("/").map((seg) => enc(decodeURIComponent(seg))).join("/") || "/",
    canonicalQuery(u.searchParams),
    names.map((n) => `${n}:${h[n]}\n`).join(""),
    names.join(";"),
    hash,
  ].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonicalRequest)].join("\n");
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  return {
    headers: { ...h, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` },
    canonicalRequest,
    stringToSign,
    signature,
  };
}

export function r2Config(env) {
  const { R2_ACCOUNT_ID: account, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (!account || !accessKeyId || !secretAccessKey) return null;
  return { endpoint: `https://${account}.r2.cloudflarestorage.com`, accessKeyId, secretAccessKey };
}

async function r2(cfg, method, bucket, key, { body, headers = {}, query = "" } = {}) {
  const url = `${cfg.endpoint}/${bucket}${key ? `/${enc(key, true)}` : ""}${query ? `?${query}` : ""}`;
  const payloadHash = sha256hex(body ?? "");
  const { headers: signed } = signV4({
    method, url, payloadHash, region: "auto", service: "s3",
    headers: { ...headers, "x-amz-content-sha256": payloadHash },
    accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey,
  });
  delete signed.host; // fetch sets it
  return fetch(url, { method, headers: signed, body });
}

export async function putObject(cfg, bucket, key, body, contentType, cacheControl) {
  const headers = { "content-type": contentType };
  if (cacheControl) headers["cache-control"] = cacheControl;
  const res = await r2(cfg, "PUT", bucket, key, { body, headers });
  if (!res.ok) throw new Error(`R2 PUT ${bucket}/${key}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res.headers.get("etag");
}

// Read-only check: does the object exist? (true/false; throws on auth errors)
export async function headObject(cfg, bucket, key) {
  const res = await r2(cfg, "HEAD", bucket, key);
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`R2 HEAD ${bucket}/${key}: ${res.status}`);
  return true;
}
