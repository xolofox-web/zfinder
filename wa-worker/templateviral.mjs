/**
* =============================================================
*  NAME       : TEMPLATEVIRAL
*  AUTHOR     : zyxell
*  CHANNEL    : https://whatsapp.com/channel/0029VbCxvIN2Jl8BEre7xj2q
*  TELEGRAM   : @zyxellvar
* =============================================================
*  NOTE:
*  JANGAN DI CLAIM ASU
*  - Scrape TemplateViral (templateviral.web.id) Protocol v2
*  - Pure ESM (node:crypto + node:zlib), zero dependencies.
* =============================================================
*/

import fs from "node:fs";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const BASE = "https://templateviral.web.id";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const HPKE_V1 = Buffer.from("HPKE-v1");
const SUITE_KEM = Buffer.concat([Buffer.from("KEM"), Buffer.from([0x00, 0x10])]);
const SUITE_HPKE = Buffer.concat([
  Buffer.from("HPKE"),
  Buffer.from([0x00, 0x10, 0x00, 0x01, 0x00, 0x02]),
]);
const TV_INFO = Buffer.from("TemplateViral private JSON v2");

function hkdfExtract(salt, ikm) {
  return crypto.createHmac("sha256", salt.length ? salt : Buffer.alloc(32)).update(ikm).digest();
}

function hkdfExpand(prk, info, len) {
  const blocks = [];
  let prev = Buffer.alloc(0);
  for (let i = 1; Buffer.concat(blocks).length < len; i++) {
    prev = crypto.createHmac("sha256", prk).update(Buffer.concat([prev, info, Buffer.from([i])])).digest();
    blocks.push(prev);
  }
  return Buffer.concat(blocks).subarray(0, len);
}

function labeledExtract(suite, salt, label, ikm) {
  return hkdfExtract(salt, Buffer.concat([HPKE_V1, suite, Buffer.from(label), ikm]));
}

function labeledExpand(suite, prk, label, info, len) {
  const l = Buffer.alloc(2);
  l.writeUInt16BE(len, 0);
  return hkdfExpand(prk, Buffer.concat([l, HPKE_V1, suite, Buffer.from(label), info]), len);
}

function deriveKemSecret(dh, kemContext) {
  const prk = labeledExtract(SUITE_KEM, Buffer.alloc(0), "eae_prk", dh);
  return labeledExpand(SUITE_KEM, prk, "shared_secret", kemContext, 32);
}

function keySchedule(sharedSecret, info) {
  const pskIdHash = labeledExtract(SUITE_HPKE, Buffer.alloc(0), "psk_id_hash", Buffer.alloc(0));
  const infoHash = labeledExtract(SUITE_HPKE, Buffer.alloc(0), "info_hash", info);
  const ksCtx = Buffer.concat([Buffer.from([0x00]), pskIdHash, infoHash]);
  const secret = labeledExtract(SUITE_HPKE, sharedSecret, "secret", Buffer.alloc(0));
  const key = labeledExpand(SUITE_HPKE, secret, "key", ksCtx, 32);
  const baseNonce = labeledExpand(SUITE_HPKE, secret, "base_nonce", ksCtx, 12);
  return { key, baseNonce };
}

function createReplyKeypair() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const pub = ecdh.getPublicKey();
  const x = pub.subarray(1, 33).toString("base64url");
  const y = pub.subarray(33, 65).toString("base64url");
  return { ecdh, pub, publicId: `${x}.${y}` };
}

function publicIdToRaw(publicId) {
  const [x, y] = String(publicId).split(".");
  return Buffer.concat([Buffer.from([0x04]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]);
}

function hpkeOpen(ecdh, encPub, aad, ciphertextWithTag) {
  const dh = ecdh.computeSecret(encPub);
  const kemContext = Buffer.concat([encPub, ecdh.getPublicKey()]);
  const sharedSecret = deriveKemSecret(dh, kemContext);
  const { key, baseNonce } = keySchedule(sharedSecret, TV_INFO);
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const ct = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, baseNonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

function hpkeSeal(serverPubRaw, aad, plaintext) {
  const eph = crypto.createECDH("prime256v1");
  eph.generateKeys();
  const encPub = eph.getPublicKey();
  const dh = eph.computeSecret(serverPubRaw);
  const kemContext = Buffer.concat([encPub, serverPubRaw]);
  const sharedSecret = deriveKemSecret(dh, kemContext);
  const { key, baseNonce } = keySchedule(sharedSecret, TV_INFO);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, baseNonce);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([encPub, ct, cipher.getAuthTag()]);
}

let cachedReplyKey = null;
let cachedServerKey = null;
let cachedCookie = "";

function extractCookie(res, existing = "") {
  const map = new Map();
  for (const part of existing.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k) map.set(k, v.join("="));
  }
  const setCookies = res.headers.getSetCookie
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie")].filter(Boolean);
  for (const c of setCookies) {
    const pair = c.split(";")[0]?.trim();
    if (!pair) continue;
    const [k, ...v] = pair.split("=");
    if (k) map.set(k, v.join("="));
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function getServerKey(force = false) {
  if (cachedServerKey && cachedCookie && !force) return cachedServerKey;
  const res = await fetch(`${BASE}/api/watermark/key`, {
    headers: { "User-Agent": UA, Referer: `${BASE}/`, "x-tv-proto": "2" },
  });
  if (!res.ok) throw new Error(`Get server key failed: HTTP ${res.status}`);
  cachedCookie = extractCookie(res, cachedCookie);
  const publicId = (await res.text()).trim();
  cachedServerKey = { publicId, raw: publicIdToRaw(publicId) };
  return cachedServerKey;
}

async function fetchJson(urlOrPath, opts = {}) {
  const u = new URL(urlOrPath, BASE);
  if (u.pathname === "/api/templates") u.searchParams.set("_tv", "2");
  const reqPath = u.pathname + u.search;
  const method = (opts.method || "GET").toUpperCase();
  const isBodyMethod = ["POST", "PUT", "PATCH"].includes(method);

  if (!cachedReplyKey) cachedReplyKey = createReplyKeypair();
  if (!cachedCookie) await getServerKey();
  const reqId = crypto.randomUUID();
  const aadBase = `${reqId}|${method}|${reqPath}|${cachedReplyKey.publicId}`;

  const headers = {
    "User-Agent": UA,
    Referer: `${BASE}/`,
    Origin: BASE,
    ...(cachedCookie ? { Cookie: cachedCookie } : {}),
    ...(opts.headers || {}),
    "x-tv-proto": "2",
    "x-tv-reply": cachedReplyKey.publicId,
    "x-tv-request": reqId,
    "x-tv-compress": "gzip",
  };

  let body = opts.body;
  if (isBodyMethod) {
    const srv = await getServerKey();
    headers["x-tv-key"] = srv.publicId;
    headers["content-type"] = "application/octet-stream";
    const plainBuf = Buffer.isBuffer(body) ? body : Buffer.from(body || "{}");
    body = hpkeSeal(srv.raw, Buffer.from(aadBase), plainBuf);
  }

  const res = await fetch(BASE + reqPath, { ...opts, method, headers, body });
  cachedCookie = extractCookie(res, cachedCookie);
  const srvKeyHdr = res.headers.get("x-tv-key");
  if (srvKeyHdr && srvKeyHdr !== cachedServerKey?.publicId) {
    try {
      cachedServerKey = { publicId: srvKeyHdr, raw: publicIdToRaw(srvKeyHdr) };
    } catch {}
  }

  const ctype = (res.headers.get("content-type") || "").split(";")[0];
  if (ctype !== "application/octet-stream") {
    const txt = await res.text();
    let data;
    try {
      data = JSON.parse(txt);
    } catch {
      data = { raw: txt };
    }
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status} for ${u.toString()}`);
    return data;
  }

  const rawBuf = Buffer.from(await res.arrayBuffer());
  if (rawBuf.length <= 65) throw new Error(`Incomplete encrypted response (HTTP ${res.status})`);
  const encPub = rawBuf.subarray(0, 65);
  const ct = rawBuf.subarray(65);
  const dec = hpkeOpen(cachedReplyKey.ecdh, encPub, Buffer.from(`${aadBase}|${res.status}`), ct);
  const plain = dec[0] === 0x1f && dec[1] === 0x8b ? zlib.gunzipSync(dec) : dec;
  const parsed = JSON.parse(plain.toString("utf8"));
  if (!res.ok) throw new Error(parsed?.error || `HTTP ${res.status}`);
  return parsed;
}

function formatTemplate(item) {
  const id = encodeURIComponent(item.id);
  const pv = item.preview_v ? `?v=${encodeURIComponent(item.preview_v)}` : "";
  return {
    id: item.id,
    title: item.title,
    app: item.app,
    tier: item.tier,
    ai: Boolean(item.ai),
    ratio: item.ratio,
    width: item.width,
    height: item.height,
    duration_s: item.duration_s,
    slots: item.slots,
    like_key: item.like_key || null,
    tiktokUsername: item.tiktokUsername || null,
    author: item.author || null,
    songs: item.songs || [],
    page_url: `${BASE}/t/${id}`,
    cover_url: `${BASE}/api/t/${id}/cover.webp`,
    preview_mp4: item.preview ? `${BASE}/api/t/${id}/preview.mp4${pv}` : null,
    tiktok_video_url: item.tiktok ? `${BASE}/api/t/${id}/tiktok-video` : null,
  };
}

function buildListQuery({ limit = 20, offset = 0, app, ratio, slots, sort, ai, tier, q } = {}) {
  const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (q) qs.set("q", String(q).trim());
  if (app) qs.set("app", app);
  if (ratio) qs.set("ratio", ratio);
  if (slots != null) qs.set("slots", String(slots));
  if (sort) qs.set("sort", sort);
  if (ai != null) qs.set("ai", String(ai));
  if (tier) qs.set("tier", tier);
  return qs;
}

export async function home(opts = {}) {
  const qs = buildListQuery(opts);
  const data = await fetchJson(`/api/templates?${qs}`);
  return {
    counts: data.counts || null,
    next: data.next != null ? Number(data.next) : null,
    items: (data.items || []).map(formatTemplate),
  };
}

export async function search(query, opts = {}) {
  if (!query || !String(query).trim()) {
    throw new Error("Query search wajib diisi");
  }
  const qs = buildListQuery({ ...opts, q: query });
  const data = await fetchJson(`/api/templates?${qs}`);
  return {
    query: String(query).trim(),
    counts: data.counts || null,
    next: data.next != null ? Number(data.next) : null,
    items: (data.items || []).map(formatTemplate),
  };
}

export async function detail(templateId) {
  if (!templateId) throw new Error("templateId wajib diisi");
  const id = encodeURIComponent(templateId);
  const [info, job] = await Promise.all([
    fetchJson(`/api/t/${id}`),
    fetchJson(`/api/t/${id}/job`).catch(() => null),
  ]);

  const base = formatTemplate(info);
  return {
    ...base,
    engine: job?.engine || null,
    assetVersion: job?.assetVersion || null,
    assetSig: job?.assetSig || null,
    am_pack_url: job?.assetSig ? `${BASE}/api/t/${id}/am-pack?s=${encodeURIComponent(job.assetSig)}` : null,
    scene: job?.scene
      ? {
          width: job.scene.width,
          height: job.scene.height,
          fps: job.scene.fps,
          frames: job.scene.frames,
          audio: job.scene.audio || [],
          shaders: Object.keys(job.scene.shaders || {}),
          layers_count: job.scene.root?.layers?.length ?? 0,
        }
      : null,
    slot_details: (job?.slots || []).map((s, idx) => ({
      index: idx + 1,
      key: s.key,
      am_key: s.am_key || null,
      type: s.type,
      width: s.width,
      height: s.height,
      start_us: s.start_us ?? 0,
    })),
    texts: job?.texts || [],
    related: (info.related || []).map(formatTemplate),
  };
}

export async function related(templateId) {
  if (!templateId) throw new Error("templateId wajib diisi");
  const info = await fetchJson(`/api/t/${encodeURIComponent(templateId)}`);
  return {
    id: info.id,
    title: info.title,
    items: (info.related || []).map(formatTemplate),
  };
}

export async function resolveLink(url) {
  if (!url || !String(url).trim()) throw new Error("URL wajib diisi");
  return fetchJson(`/api/resolve-link`, {
    method: "POST",
    body: JSON.stringify({ url: String(url).trim() }),
  });
}

export async function downloadMedia(templateId, { type = "preview", outputPath } = {}) {
  if (!templateId) throw new Error("templateId wajib diisi");
  if (!cachedCookie) await getServerKey();
  const id = encodeURIComponent(templateId);
  let url = `${BASE}/api/t/${id}/preview.mp4`;
  let ext = "mp4";
  if (type === "cover") {
    url = `${BASE}/api/t/${id}/cover.webp`;
    ext = "webp";
  } else if (type === "tiktok") {
    url = `${BASE}/api/t/${id}/tiktok-video`;
    ext = "mp4";
  } else if (type === "ampack") {
    const job = await fetchJson(`/api/t/${id}/job`);
    if (!job?.assetSig) throw new Error("am-pack tidak tersedia untuk template ini");
    url = `${BASE}/api/t/${id}/am-pack?s=${encodeURIComponent(job.assetSig)}`;
    ext = "ampack";
  }

  const out = outputPath || `/scrape/tv-${templateId}-${type}.${ext}`;
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Referer: `${BASE}/`, Cookie: cachedCookie },
  });
  if (!res.ok) throw new Error(`Download ${type} gagal: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(out, buf);
  return {
    templateId: String(templateId),
    type,
    url,
    outputPath: out,
    size_bytes: buf.length,
    content_type: res.headers.get("content-type") || null,
  };
}

function parseFlags(args) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = args[i + 1] && !args[i + 1].startsWith("--") ? args[++i] : "true";
      flags[k] = v;
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  (async () => {
    const [, , cmd, ...rawArgs] = process.argv;
    const { pos, flags } = parseFlags(rawArgs);
    if (cmd === "home") {
      const limit = Number(pos[0] || flags.limit || 10);
      const offset = Number(pos[1] || flags.offset || 0);
      console.log(
        JSON.stringify(
          await home({
            limit,
            offset,
            app: flags.app,
            ratio: flags.ratio,
            slots: flags.slots,
            sort: flags.sort,
            ai: flags.ai,
            tier: flags.tier,
          }),
          null,
          2
        )
      );
    } else if (cmd === "search") {
      const q = pos.join(" ");
      console.log(
        JSON.stringify(
          await search(q, {
            limit: Number(flags.limit || 10),
            offset: Number(flags.offset || 0),
            app: flags.app,
            ratio: flags.ratio,
            slots: flags.slots,
            sort: flags.sort,
            ai: flags.ai,
            tier: flags.tier,
          }),
          null,
          2
        )
      );
    } else if (cmd === "detail") {
      console.log(JSON.stringify(await detail(pos[0]), null, 2));
    } else if (cmd === "related") {
      console.log(JSON.stringify(await related(pos[0]), null, 2));
    } else if (cmd === "resolve") {
      console.log(JSON.stringify(await resolveLink(pos[0]), null, 2));
    } else if (cmd === "download") {
      const [id, typeArg, outArg] = pos;
      console.log(
        JSON.stringify(
          await downloadMedia(id, {
            type: flags.type || typeArg || "preview",
            outputPath: flags.out || outArg,
          }),
          null,
          2
        )
      );
    } else {
      console.log(
        [
          "Usage:",
          "  node templateviral.mjs home [limit] [offset] [--app alight-motion|capcut] [--ratio 9:16] [--slots 3] [--sort ...] [--tier free|pro]",
          "  node templateviral.mjs search <query> [--limit 10] [--app alight-motion|capcut] [--ratio 9:16]",
          "  node templateviral.mjs detail <templateId>",
          "  node templateviral.mjs related <templateId>",
          "  node templateviral.mjs resolve <url>",
          "  node templateviral.mjs download <templateId> [preview|cover|tiktok|ampack] [outputPath]",
        ].join("\n")
      );
    }
  })().catch((e) => {
    console.error("Error:", e.message);
    process.exit(1);
  });
}

export default { home, search, detail, related, resolveLink, downloadMedia };
