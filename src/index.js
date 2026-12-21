import { cors } from "@elysiajs/cors";
import { swagger } from "@elysiajs/swagger";
import { Elysia } from "elysia";
import { assetsServer } from "./assets.js";
import { auth } from "./auth.js";
import { capServer } from "./cap.js";
import { isDemoMode } from "./demo.js";
import { healthServer } from "./health.js";
import { server } from "./server.js";
import {
  corsDecisions,
} from "./settings-cache.js";
import { shareServer } from "./share.js";
import { siteverifyServer } from "./siteverify.js";
import { publicStatic, servePage } from "./static.js";

const serverPort = process.env.SERVER_PORT || 3000;
const serverHostname = process.env.SERVER_HOSTNAME || "0.0.0.0";

export const app = new Elysia({
  serve: {
    port: serverPort,
    hostname: serverHostname,
  },
})
  .use(
    swagger({
      scalarConfig: {
        customCss: `.section-header-wrapper .section-header.tight { margin-top: 10px; }`,
      },
      exclude: ["/", "/auth/login", "/share"],
      documentation: {
        tags: [
          {
            name: "Keys",
            description:
              "Managing, creating and viewing keys. Requires API or session token",
          },
          {
            name: "Settings",
            description:
              "Managing sessions, API keys, and other settings. Requires API or session token",
          },
          {
            name: "Challenges",
            description: "Creating and managing challenges and tokens",
          },
          {
            name: "Assets",
            description: "Reading static assets from the assets server",
          },
          {
            name: "Share",
            description:
              "Read-only stats for a site key via a share link token. No authentication required",
          },
          {
            name: "Health",
            description:
              "Liveness and Redis readiness checks. No authentication required",
          },
        ],
        info: {
          title: "Cap Standalone",
          version: "4.1.5",
          description:
            "API endpoints for Cap Standalone. Both Keys and Settings endpoints require an API key or session token.\n\n[Learn more](https://trycap.dev)",
        },
        securitySchemes: {
          apiKey: {
            type: "http",
          },
        },
      },
    }),
  )
  .onBeforeHandle(({ set }) => {
    set.headers["X-Powered-By"] = "Cap Standalone";
  })
  .onError(({ error, code }) => {
    const serializeError = (err) =>
      err instanceof Error
        ? {
            name: err.name,
            message: err.message,
            stack: err.stack,
            ...(err.code ? { code: err.code } : {}),
            ...(err.cause ? { cause: String(err.cause) } : {}),
          }
        : err;

    if (["VALIDATION", "NOT_FOUND"].includes(code)) {
      return {
        success: false,
        error: error.code || code || "Request rejected",
        ...(process.env.SHOW_ERRORS === "true"
          ? { detail: serializeError(error) }
          : {}),
      };
    }

    const errorId = Bun.randomUUIDv7().split("-").pop();

    if (process.env.DISABLE_ERROR_LOGGING !== "true") {
      console.error(
        `[${error.code || "ERR"} ${errorId}]`,
        JSON.stringify({
          timestamp: new Date().toISOString(),
          error: serializeError(error),
          env: {
            bun: process.versions.bun,
            platform: process.platform,
            mem: process.memoryUsage(),
          },
        }),
      );
    }

    return {
      success: false,
      error: error.code || "Internal server error",
      detail:
        process.env.SHOW_ERRORS === "true"
          ? serializeError(error)
          : {
              troubleshooting:
                "http://trycap.dev/guide/standalone/options.html#error-messages",
              id: errorId,
            },
    };
  })
  .use(
    cors({
      origin: (request) => {
        const path = new URL(request.url).pathname;
        if (path === "/assets" || path.startsWith("/assets/")) return true;
        return corsDecisions.get(request) ?? true;
      },
      methods: ["GET", "POST"],
    }),
  )
  .use(publicStatic)
  .use(healthServer)
  .get("/", ({ cookie, set }) =>
    servePage(
      isDemoMode() || cookie.cap_authed?.value === "yes"
        ? "index.html"
        : "login.html",
      set,
    ),
  )
  .use(auth)
  .use(server)
  .use(shareServer)
  .use(assetsServer)
  .use(capServer)
  .use(siteverifyServer);
