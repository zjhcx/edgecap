import { Elysia } from "elysia";

import { db } from "./db.js";
import { hashSecret, verifySecret } from "./secret-hash.js";

const verify = async ({ body, headers, set, params, request }) => {
  const hasCapHeaders =
    headers["x-cap-secret"] !== undefined ||
    headers["x-cap-token"] !== undefined;
  const headerMode =
    typeof body?.secret !== "string" &&
    typeof body?.response !== "string" &&
    (hasCapHeaders || request?.method !== "POST");
  const secret = headerMode ? headers["x-cap-secret"] : body?.secret;
  const response = headerMode ? headers["x-cap-token"] : body?.response;
  set.headers["cache-control"] = "no-store";

  const deny = (status, error) => {
    set.status = headerMode ? 403 : status;
    return { success: false, error };
  };

  if (
    typeof secret !== "string" ||
    typeof response !== "string" ||
    !secret ||
    !response
  ) {
    return deny(400, "Missing required parameters");
  }

  const parts = response.split(":");
  if (parts.length !== 3 || parts.some((part) => !part)) {
    return deny(400, "Missing required parameters");
  }

  const sitekeyraw = params?.siteKey || false;
  const sitekey = sitekeyraw || parts[0];
  if (sitekeyraw && parts[0] !== sitekeyraw) {
    return deny(404, "Invalid site key or secret");
  }

  const secretHash = await db.hget(`key:${sitekey}`, "secretHash");
  if (!secretHash) {
    return deny(404, "Invalid site key or secret");
  }

  const { valid, legacy } = await verifySecret(secret, secretHash);
  if (!valid) {
    return deny(403, "Invalid site key or secret");
  }

  // Upgrade legacy password-KDF hashes to SHA-256
  if (legacy) {
    await db.hset(`key:${sitekey}`, "secretHash", hashSecret(secret));
  }

  const tokenKey = `token:${response}`;
  const stored = await db.getdel(tokenKey);
  if (!stored) {
    return deny(404, "Token not found");
  }

  let record = null;
  if (typeof stored === "string" && stored[0] === "{") {
    try {
      record = JSON.parse(stored);
    } catch {}
  }
  const expires = record ? record.e : stored;

  if (!(Number(expires) >= Date.now())) {
    return deny(403, "Token expired");
  }

  const expected = headerMode ? headers["x-cap-action"] : body?.action;
  if (
    typeof expected === "string" &&
    expected &&
    expected !== (record?.ac ?? "")
  ) {
    return deny(403, "Action mismatch");
  }

  const action = record?.ac ? { action: record.ac } : {};
  if (!(record?.v || record?.f?.length || record?.a)) {
    return { success: true, ...action };
  }

  return {
    success: true,
    ...action,
    riskFlags: Array.isArray(record.f) ? record.f : [],
    ...(record.v && {
      behavior: {
        score: record.s ?? null,
        verdict: record.v,
        ...(record.a && { agent: record.a }),
      },
    }),
    ...(!record.v && record.a && { agent: record.a }),
  };
};

export const siteverifyServer = new Elysia({
  detail: {
    tags: ["Challenges"],
  },
})
  .post("/siteverify", verify)
  .post("/:siteKey/siteverify", verify)
  .get("/siteverify", verify)
  .get("/:siteKey/siteverify", verify)
  .all("/siteverify/*", (ctx) => verify({ ...ctx, body: null }))
  .all("/:siteKey/siteverify/*", (ctx) => verify({ ...ctx, body: null }));
