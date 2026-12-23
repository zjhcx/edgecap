import {
  existsSync,
  mkdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import maxmind from "maxmind";
import { db } from "./db.js";

const DATA_DIR = "/tmp/cap-ipdb";
let loadedVersion = null;
const COUNTRY_PATH = join(DATA_DIR, "dbip-country.mmdb");
const ASN_PATH = join(DATA_DIR, "dbip-asn.mmdb");

let countryReader = null;
let asnReader = null;
let ipdbSettings = null;
let downloadProgress = { active: false, file: "", downloaded: 0, total: 0 };
let lastDownloadError = null;

const ipinfoCache = new Map();
const IPINFO_CACHE_TTL = 3600000;
const IPINFO_CACHE_MAX = 10000;

export async function loadIPDB(rawSettings) {
  try {
    const raw =
      rawSettings !== undefined ? rawSettings : await db.get("settings:ipdb");
    ipdbSettings = raw ? JSON.parse(raw) : null;
  } catch {
    ipdbSettings = null;
  }

  if (!ipdbSettings?.mode || ipdbSettings.mode === "ipinfo") {
    countryReader = null; asnReader = null; loadedVersion = null;
    return;
  }

  if (loadedVersion === ipdbSettings.lastUpdated) return;
  countryReader = null; asnReader = null;
  for (const [name, path] of [["country", COUNTRY_PATH], ["asn", ASN_PATH]]) {
    const manifest = await db.get(`ipdb:${name}:manifest`);
    if (!manifest) {
      if (existsSync(path)) unlinkSync(path);
      continue;
    }
    const { version, chunks } = JSON.parse(manifest);
    const parts = await Promise.all(Array.from({ length: chunks }, (_, i) => db.getBuffer(`ipdb:${name}:${version}:${i}`)));
    if (parts.some(p => !p)) throw new Error("Incomplete IP database");
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(path, Buffer.concat(parts));
  }
  await openReaders();
  loadedVersion = ipdbSettings.lastUpdated;
}

async function persistDatabase(name, bytes) {
  const version = crypto.randomUUID();
  const chunkSize = 512 * 1024;
  const chunks = Math.ceil(bytes.length / chunkSize);
  const old = await db.get(`ipdb:${name}:manifest`);
  for (let i = 0; i < chunks; i++) {
    await db.set(`ipdb:${name}:${version}:${i}`, Buffer.from(bytes.subarray(i * chunkSize, (i + 1) * chunkSize)));
  }
  await db.set(`ipdb:${name}:manifest`, JSON.stringify({ version, chunks }));
  if (old) {
    const previous = JSON.parse(old);
    // Retain old chunks briefly so concurrent cold starts can finish reading.
    await Promise.all(Array.from({ length: previous.chunks }, (_, i) => db.expire(`ipdb:${name}:${previous.version}:${i}`, 600)));
  }
}

async function openReaders() {
  try {
    if (existsSync(COUNTRY_PATH)) {
      countryReader = await maxmind.open(COUNTRY_PATH);
    }
    if (existsSync(ASN_PATH)) {
      asnReader = await maxmind.open(ASN_PATH);
    }
  } catch (e) {
    console.warn("[ipdb] Failed to load IP database:", e.message);
  }
}

export async function downloadDB(mode, credentials) {
  if (downloadProgress.active) throw new Error("Download already in progress");

  const lock = await db.send("SET", ["ipdb:download-lock", "1", "NX", "EX", "300"]);
  if (lock !== "OK") throw new Error("Download already in progress");
  lastDownloadError = null;
  await db.set("ipdb:progress", JSON.stringify({ active: true, file: "", downloaded: 0, total: 0, error: null }), "EX", "300");

  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    if (mode === "ipinfo") {
      ipdbSettings = {
        mode: "ipinfo",
        maxmindKey: "",
        ipinfoToken: credentials?.ipinfoToken || "",
        lastUpdated: new Date().toISOString(),
      };
      await db.set("settings:ipdb", JSON.stringify(ipdbSettings));
      return;
    }

    const now = new Date();
    const dbipMonths = [];
    for (let i = 0; i < 3; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      dbipMonths.push({
        year: d.getFullYear(),
        month: String(d.getMonth() + 1).padStart(2, "0"),
      });
    }

    let files;
    if (mode === "dbip") {
      files = [
        {
          urls: dbipMonths.map(
            ({ year, month }) =>
              `https://download.db-ip.com/free/dbip-country-lite-${year}-${month}.mmdb.gz`,
          ),
          path: COUNTRY_PATH,
          name: "country",
        },
        {
          urls: dbipMonths.map(
            ({ year, month }) =>
              `https://download.db-ip.com/free/dbip-asn-lite-${year}-${month}.mmdb.gz`,
          ),
          path: ASN_PATH,
          name: "asn",
        },
      ];
    } else if (mode === "maxmind") {
      const accountId = credentials?.maxmindAccountId;
      const key = credentials?.maxmindKey;
      if (!accountId || !key)
        throw new Error("MaxMind account ID and license key required");
      const auth = `Basic ${btoa(`${accountId}:${key}`)}`;
      files = [
        {
          urls: [
            "https://download.maxmind.com/geoip/databases/GeoLite2-Country/download?suffix=tar.gz",
          ],
          path: COUNTRY_PATH,
          name: "country",
          isTarGz: true,
          headers: { Authorization: auth },
        },
        {
          urls: [
            "https://download.maxmind.com/geoip/databases/GeoLite2-ASN/download?suffix=tar.gz",
          ],
          path: ASN_PATH,
          name: "asn",
          isTarGz: true,
          headers: { Authorization: auth },
        },
      ];
    } else {
      throw new Error("Invalid mode");
    }

    for (const file of files) {
      downloadProgress = {
        active: true,
        file: file.name,
        downloaded: 0,
        total: 0,
      };

      let response = null;
      let lastUrlError = null;
      for (const url of file.urls) {
        try {
          const r = await fetch(
            url,
            file.headers ? { headers: file.headers } : undefined,
          );
          if (r.ok) {
            response = r;
            break;
          }
          lastUrlError = `HTTP ${r.status} ${r.statusText || ""}`.trim();
          try {
            await r.body?.cancel();
          } catch {}
        } catch (e) {
          lastUrlError = `Network error (${new URL(url).host}): ${e.message}`;
        }
      }
      if (!response) {
        throw new Error(
          `Failed to download ${file.name} database: ${lastUrlError || "no URLs succeeded"}`,
        );
      }

      const contentLength = Number(response.headers.get("content-length")) || 0;
      downloadProgress.total = contentLength;
      await db.set("ipdb:progress", JSON.stringify({ ...downloadProgress, error: null }), "EX", "300");
      let lastProgressUpdate = Date.now();

      const reader = response.body.getReader();
      const chunks = [];
      let totalBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        totalBytes += value.byteLength;
        downloadProgress.downloaded = totalBytes;
        if (Date.now() - lastProgressUpdate > 1000) {
          await db.set("ipdb:progress", JSON.stringify({ ...downloadProgress, error: null }), "EX", "300");
          lastProgressUpdate = Date.now();
        }
      }

      const compressed = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        compressed.set(chunk, offset);
        offset += chunk.byteLength;
      }

      const decompressed = Bun.gunzipSync(compressed);

      if (file.isTarGz) {
        const mmdb = extractMMDBFromTar(decompressed);
        if (!mmdb)
          throw new Error(`No .mmdb file found in ${file.name} tar archive`);
        await persistDatabase(file.name, mmdb);
        await Bun.write(file.path, mmdb);
      } else {
        await persistDatabase(file.name, decompressed);
        await Bun.write(file.path, decompressed);
      }
    }

    ipdbSettings = {
      mode,
      maxmindAccountId: credentials?.maxmindAccountId || "",
      maxmindKey: credentials?.maxmindKey || "",
      ipinfoToken: credentials?.ipinfoToken || "",
      lastUpdated: new Date().toISOString(),
    };
    await db.set("settings:ipdb", JSON.stringify(ipdbSettings));

    countryReader = null;
    asnReader = null;
    await loadIPDB();
  } catch (e) {
    lastDownloadError = e?.message || String(e);
    throw e;
  } finally {
    downloadProgress = { active: false, file: "", downloaded: 0, total: 0 };
    await db.set("ipdb:progress", JSON.stringify({ ...downloadProgress, error: lastDownloadError }));
    await db.del("ipdb:download-lock");
  }
}

function extractMMDBFromTar(tarData) {
  let pos = 0;
  while (pos + 512 <= tarData.length) {
    const header = tarData.subarray(pos, pos + 512);

    let empty = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        empty = false;
        break;
      }
    }
    if (empty) break;

    let nameEnd = 0;
    while (nameEnd < 100 && header[nameEnd] !== 0) nameEnd++;
    const name = new TextDecoder().decode(header.subarray(0, nameEnd));

    let sizeStr = "";
    for (let i = 124; i < 136; i++) {
      const ch = header[i];
      if (ch === 0 || ch === 32) break;
      sizeStr += String.fromCharCode(ch);
    }
    const fileSize = parseInt(sizeStr, 8) || 0;

    pos += 512;

    if (name.endsWith(".mmdb") && fileSize > 0) {
      return tarData.subarray(pos, pos + fileSize);
    }

    pos += Math.ceil(fileSize / 512) * 512;
  }
  return null;
}

export async function getDownloadProgress() {
  const raw = await db.get("ipdb:progress");
  return raw ? JSON.parse(raw) : { ...downloadProgress, error: lastDownloadError };
}

export function clearDownloadError() {
  lastDownloadError = null;
}

export function getStatus() {
  const countryExists = !!ipdbSettings && existsSync(COUNTRY_PATH);
  const asnExists = !!ipdbSettings && existsSync(ASN_PATH);
  return {
    mode: ipdbSettings?.mode || "",
    maxmindAccountId: ipdbSettings?.maxmindAccountId || "",
    maxmindKey: ipdbSettings?.maxmindKey
      ? `••••${ipdbSettings.maxmindKey.slice(-4)}`
      : "",
    ipinfoToken: ipdbSettings?.ipinfoToken
      ? `••••${ipdbSettings.ipinfoToken.slice(-4)}`
      : "",
    lastUpdated: ipdbSettings?.lastUpdated || "",
    country: countryExists
      ? { exists: true, size: statSync(COUNTRY_PATH).size }
      : { exists: false },
    asn: asnExists
      ? { exists: true, size: statSync(ASN_PATH).size }
      : { exists: false },
    loaded: { country: !!countryReader, asn: !!asnReader },
    error: lastDownloadError,
  };
}

export async function deleteDB() {
  countryReader = null;
  asnReader = null;
  ipdbSettings = null;
  ipinfoCache.clear();
  lookupFailures = 0;
  try {
    if (existsSync(COUNTRY_PATH)) unlinkSync(COUNTRY_PATH);
  } catch {}
  try {
    if (existsSync(ASN_PATH)) unlinkSync(ASN_PATH);
  } catch {}
  loadedVersion = null;
  await db.del("settings:ipdb");
  for (const name of ["country", "asn"]) {
    const raw = await db.get(`ipdb:${name}:manifest`);
    if (raw) {
      const { version, chunks } = JSON.parse(raw);
      await Promise.all(Array.from({ length: chunks }, (_, i) => db.expire(`ipdb:${name}:${version}:${i}`, 600)));
      await db.del(`ipdb:${name}:manifest`);
    }
  }
}

let lookupFailures = 0;
const FAILURE_RELOAD_THRESHOLD = 20;

export async function lookup(ip) {
  const result = { country: null, asn: null, org: null };
  if (!ip) return result;

  let lookupIp = ip;
  if (lookupIp.startsWith("::ffff:")) lookupIp = lookupIp.slice(7);

  const isPrivate =
    lookupIp.startsWith("10.") ||
    lookupIp.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(lookupIp) ||
    lookupIp === "127.0.0.1" ||
    lookupIp === "::1";

  if (ipdbSettings?.mode === "ipinfo" && ipdbSettings.ipinfoToken) {
    return await ipinfoLookup(lookupIp);
  }

  let gotResult = false;

  if (countryReader) {
    try {
      const c = countryReader.get(lookupIp);
      if (c?.country?.iso_code) {
        result.country = c.country.iso_code;
        gotResult = true;
      }
    } catch {}
  }
  if (asnReader) {
    try {
      const a = asnReader.get(lookupIp);
      if (a?.autonomous_system_number) {
        result.asn = `AS${a.autonomous_system_number}`;
        gotResult = true;
      }
      if (a?.autonomous_system_organization)
        result.org = a.autonomous_system_organization;
    } catch {}
  }

  if (!isPrivate && (countryReader || asnReader)) {
    if (gotResult) {
      lookupFailures = 0;
    } else {
      lookupFailures++;
      if (lookupFailures >= FAILURE_RELOAD_THRESHOLD) {
        lookupFailures = 0;
        console.warn("[ipdb] Too many empty lookups, reloading readers");
        openReaders();
      }
    }
  }

  return result;
}

async function ipinfoLookup(ip) {
  const result = { country: null, asn: null, org: null };

  const cached = ipinfoCache.get(ip);
  if (cached && Date.now() - cached.ts < IPINFO_CACHE_TTL) {
    return cached.data;
  }

  try {
    const res = await fetch(
      `https://ipinfo.io/${encodeURIComponent(ip)}?token=${ipdbSettings.ipinfoToken}`,
    );
    if (!res.ok) return result;
    const data = await res.json();

    if (data.country) result.country = data.country;
    if (data.org) {
      const parts = data.org.split(" ");
      if (parts[0]?.startsWith("AS")) {
        result.asn = parts[0];
        result.org = parts.slice(1).join(" ");
      } else {
        result.org = data.org;
      }
    }

    if (ipinfoCache.size >= IPINFO_CACHE_MAX) {
      let oldest = Infinity,
        oldestKey = null;
      for (const [k, v] of ipinfoCache) {
        if (v.ts < oldest) {
          oldest = v.ts;
          oldestKey = k;
        }
      }
      if (oldestKey) ipinfoCache.delete(oldestKey);
    }
    ipinfoCache.set(ip, { ts: Date.now(), data: result });
  } catch {}

  return result;
}

export function isLoaded() {
  return (
    !!countryReader ||
    !!asnReader ||
    (ipdbSettings?.mode === "ipinfo" && !!ipdbSettings?.ipinfoToken)
  );
}
