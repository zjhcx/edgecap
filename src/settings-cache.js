import { db } from "./db.js";

let _headers = null;
let _ratelimit = null;

export async function loadHeaders() {
  const raw = await db.get("settings:headers");
  _headers = raw
    ? JSON.parse(raw)
    : { ipHeader: "", countryHeader: "", asnHeader: "" };
  return _headers;
}

export function getHeaders() {
  return _headers;
}

export function setHeaders(settings) {
  _headers = settings;
}

export async function loadRatelimit() {
  const raw = await db.get("settings:ratelimit");
  _ratelimit = raw ? JSON.parse(raw) : { max: 30, duration: 5000 };
  return _ratelimit;
}

export function getRatelimit() {
  return _ratelimit || { max: 30, duration: 5000 };
}

export function setRatelimit(settings) {
  _ratelimit = settings;
}

let _corsDefault = null;

function corsDefaultFromEnv() {
  const env = process.env.CORS_ORIGIN;
  if (!env || env.trim() === "*") return { origins: null };
  const origins = env
    .split(",")
    .map((o) => o.trim())
    .filter((o) => o && o !== "*");
  return { origins: origins.length ? origins : null };
}

export async function loadCorsDefault() {
  const raw = await db.get("settings:cors");
  _corsDefault = raw ? JSON.parse(raw) : corsDefaultFromEnv();
  return _corsDefault;
}

export function getCorsDefault() {
  return _corsDefault || { origins: null };
}

export function setCorsDefault(settings) {
  _corsDefault = settings;
}

let _filtering = null;

export async function loadFiltering() {
  const raw = await db.get("settings:filtering");
  _filtering = raw
    ? JSON.parse(raw)
    : { blockNonBrowserUA: false, requiredHeaders: [] };
  return _filtering;
}

export function getFiltering() {
  return _filtering || { blockNonBrowserUA: false, requiredHeaders: [] };
}

export function setFiltering(settings) {
  _filtering = settings;
}

const NON_SITE_PREFIXES = new Set([
  "auth",
  "server",
  "siteverify",
  "health",
  "share",
  "assets",
  "public",
  "swagger",
]);

// Per-request caches: avoid duplicate DB lookups within one invocation without
// introducing cross-request staleness.
export const requestKeyCache = new WeakMap();

export async function loadAllSettings() {
  const [rawHeaders, rawRatelimit, rawCors, rawFiltering, rawIpdb] =
    await db.mget(
      "settings:headers",
      "settings:ratelimit",
      "settings:cors",
      "settings:filtering",
      "settings:ipdb",
    );
  _headers = rawHeaders
    ? JSON.parse(rawHeaders)
    : { ipHeader: "", countryHeader: "", asnHeader: "" };
  _ratelimit = rawRatelimit
    ? JSON.parse(rawRatelimit)
    : { max: 30, duration: 5000 };
  _corsDefault = rawCors ? JSON.parse(rawCors) : corsDefaultFromEnv();
  _filtering = rawFiltering
    ? JSON.parse(rawFiltering)
    : { blockNonBrowserUA: false, requiredHeaders: [] };
  return rawIpdb ?? null;
}

export async function checkCorsOrigin(request) {
  const from = request.headers.get("Origin");
  if (!from) return true;

  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const siteKey = parts[0];
  if (!siteKey || NON_SITE_PREFIXES.has(siteKey)) return true;

  let origins = getCorsDefault().origins ?? null;
  const [configStr, jwtSecret] = await db.hmget(`key:${siteKey}`, [
    "config",
    "jwtSecret",
  ]);
  requestKeyCache.set(request, {
    siteKey,
    fields: { config: configStr ?? null, jwtSecret: jwtSecret ?? null },
  });
  if (configStr) {
    const config = JSON.parse(configStr);
    if (config.corsOrigins?.length) origins = config.corsOrigins;
  }

  if (!origins?.length) return true;

  if (origins.includes(from)) return true;

  try {
    const host = new URL(from).host;
    if (host && origins.includes(host)) return true;
  } catch {}
  return false;
}

// Route-compatible hook; decisions are computed afresh for each request.
export function invalidateCorsCache() {}

// Per-request decision: the upstream CORS plugin requires a synchronous callback.
export const corsDecisions = new WeakMap();
