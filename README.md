# Cap on Vercel + Neon

Cap Standalone **3.1.14** 的 Vercel 适配版，已同步最新版 **capd 4.1.5** 核心能力（`capjs-core` **0.1.26**、`@cap.js/widget` **0.1.69**），包括浮动模式（Floating mode）、行为评分（`behavior` / `requireInteraction`）、自动交互检测、Action 绑定、无 WASM 的 SHA-256 回退（`?wasm=0`）、`siteverify` Header 模式及 Envoy `ext_authz` 路径支持。所有持久状态存储于 Neon PostgreSQL，无需 Redis。

基于官方提交 [`ba093cd`](https://github.com/tiagozip/cap/tree/ba093cdaf371b19368845f1658a065d81ce3bad2)，并同步了 [`8d4da05`](https://github.com/tiagozip/cap/tree/8d4da05)（`capd@4.1.5`）的协议与核心引擎特性。

## 部署到 Vercel

1. 把本目录推送到 Git 仓库，在 Vercel 导入。Framework Preset 选择 **Other**，根目录保持本目录。仓库中的 `vercel.json` 配置 Bun 运行时、构建命令和所有请求的转发。
2. 在 Vercel Marketplace 添加 **Neon** 并连接到项目；也可以使用已有 Neon 数据库。在项目环境变量中配置：

   | 变量 | 值 |
   | --- | --- |
   | `DATABASE_URL` | Neon PostgreSQL 连接串，包含 `sslmode=require` |
   | `ADMIN_KEY` | 管理后台密码，建议用 `openssl rand -hex 32` 生成 |
   | `RATELIMIT_IP_HEADER` | `x-vercel-forwarded-for` |
   | `ENABLE_ASSETS_SERVER` | `true`，启用原版 widget/floating/WASM 资源接口 |
   | `WIDGET_VERSION` | `0.1.69` |
   | `WASM_VERSION` | `0.0.8` |

3. 在本地安装 Bun，复制 `.env.example` 为 `.env.local`，填入相同的数据库连接串和管理员密码，然后初始化数据库：

   ```sh
   bun install --frozen-lockfile
   bun run db:migrate
   ```

   也可以把 [migrations/001_storage.sql](migrations/001_storage.sql) 完整粘贴到 Neon SQL Editor 执行。迁移可重复运行；构建时不会自动连接数据库或执行迁移。
4. 部署（或更新环境变量后重新部署）。访问部署域名，用 `ADMIN_KEY` 登录，创建站点，保存只显示一次的 secret key。
5. 确认 `GET /health` 返回 `{"status":"ok"}`。`GET /health/live` 仅检测应用存活。

生产与 Preview 推荐使用不同 Neon 分支和不同 `ADMIN_KEY`。若共享数据库，可使用 `DATABASE_PREFIX` 隔离状态。Vercel 部署区域建议靠近 Neon 数据库区域。Bun 运行时配置依据 [Vercel 官方文档](https://vercel.com/docs/functions/runtimes/bun)；API 入口采用 [Bun 官方 Vercel 部署方式](https://bun.com/guides/deployment/vercel)。

## 接入现有网站

已有 Cap 集成只需替换 API 域名及站点密钥。widget、请求字段、响应格式保持原版协议。

```html
<script src="https://YOUR-APP.vercel.app/assets/widget.js"></script>
<cap-widget data-cap-api-endpoint="https://YOUR-APP.vercel.app/YOUR_SITE_KEY/"></cap-widget>
<script>
  document.querySelector('cap-widget').addEventListener('solve', event => {
    // 将 event.detail.token 提交给你自己的后端。
    console.log(event.detail.token);
  });
</script>
```

### 浮动模式（Floating mode）

启用 `ENABLE_ASSETS_SERVER=true` 后，可通过 `/assets/floating.js` 加载浮动模式脚本，点击按钮时才在按钮旁弹出验证组件，完成后自动再次触发按钮：

```html
<script src="https://YOUR-APP.vercel.app/assets/widget.js"></script>
<script src="https://YOUR-APP.vercel.app/assets/floating.js"></script>
<form action="/submit" method="POST">
  <cap-widget id="cap" data-cap-api-endpoint="https://YOUR-APP.vercel.app/YOUR_SITE_KEY/"></cap-widget>
  <button
    type="submit"
    data-cap-floating="#cap"
    data-cap-floating-position="top"
    data-cap-floating-offset="8"
  >Submit</button>
</form>
```

> 使用浮动模式或隐形模式（Invisible mode）时，请在站点设置中保持 **Require a click or key press**（`requireInteraction`）关闭（默认已关闭），避免自动求解被判定为 `behavior_no_interaction`。

自己的后端验证（secret key 不得放入前端）：

```js
const result = await fetch('https://YOUR-APP.vercel.app/siteverify', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    secret: process.env.CAP_SECRET_KEY,
    response: token,
    action: 'login', // 可选：与 data-cap-action 或 ?action=login 匹配
  }),
}).then(response => response.json());
if (!result.success) throw new Error('CAPTCHA verification failed');
```

同时支持 `POST /:siteKey/siteverify`、`GET /siteverify`、`GET /:siteKey/siteverify`、Envoy `ext_authz` 通配路径（`/siteverify/*`、`/:siteKey/siteverify/*`）及 Header 模式（`x-cap-secret`、`x-cap-token`、`x-cap-action`）。同时兼容 `application/x-www-form-urlencoded`。验证令牌只允许成功消费一次。

## API 与前端

原版 OpenAPI 文档位于 `/swagger`，JSON 位于 `/swagger/json`。

| 功能 | 原版路径 |
| --- | --- |
| 登录 | `POST /auth/login` |
| 挑战 / 兑换 | `POST /:siteKey/challenge`、`POST /:siteKey/redeem` |
| 后端验证 | `POST /siteverify`、`POST /:siteKey/siteverify` |
| 站点管理 | `/server/keys`、`/server/keys/:siteKey` |
| 配置 / 轮换 | `/server/keys/:siteKey/config`、`/server/keys/:siteKey/rotate-secret` |
| 统计 / 封禁 / 分享 | 原版 `geo-stats`、`block-ip`、`unblock-ip`、`blocked-ips`、`shares` 路由 |
| 设置 | `/server/settings/*`，含会话、API key、Headers、CORS、限流、过滤、IP 数据库、RSW |
| 分享页与数据 | `/share`、`/share/:id`、`/share/:id/geo-stats` |
| widget / WASM 资源 | `/assets/*`，需启用资源服务 |
| 原版静态资源 | `/public/*` |

后台 API 使用原版的 `Bearer base64({token,hash})` 会话认证或 `Bot id_token` API key 认证。只读和站点范围限制保持原版行为。

## 存储及无服务器适配

- `cap_storage` 表和 `cap_command()` SQL 函数承担原版 Redis 操作。PostgreSQL 事务锁保证 `SET NX`、`GETDEL`、计数和 Hash/Set 更新的原子性。
- 挑战 nonce 防重放、兑换令牌、会话和限流窗口有数据库过期时间。过期数据立即不可读，并按请求机会分批清理。
- 站点配置和封禁规则直接读取 Neon；全局设置按请求刷新。CORS 来源判断先读取数据库，再交给原版同步 CORS 插件。
- 短统计写入在返回响应前完成；资源维护、IP 数据库下载与密钥预生成使用 Vercel `waitUntil`。
- DB-IP/MaxMind 数据库按 512 KiB 分块持久化在 Neon，`/tmp` 只用于本实例的读取缓存。下载进度也存储于 Neon。下载仍受 Vercel 单次执行时长限制（配置为 300 秒）；大型数据库或慢速下载可能失败，可在后台查看错误。IPInfo 模式不需要数据库文件下载。
- 原版前端文件存于 `ui/`，登录页修正了服务故障被显示为密码错误的提示，由应用按原版 `/public` 路径提供。不会在 CDN 根目录公开绕过原版页面路由的 HTML 文件。

资源服务首次访问时从 jsDelivr 拉取固定版本资源并缓存到 Neon；也可以关闭资源服务并使用官方 CDN。没有 Neon 配置时不启用任何生产内存存储回退。

## 本地开发和验证

```sh
bun install --frozen-lockfile
bun run db:migrate
bun run dev
bun run build
bun test
```

测试用 PGlite PostgreSQL 执行实际迁移和 SQL 函数，验证原子存储语义、完整 HTTP 链路、三种挑战协议、权限、限流、CORS 和后台操作，并包含原版算法测试。它不代替真实 Neon 网络连接与线上 Vercel 部署验收。

无需 Neon 即可浏览器预览测试实例：`bun scripts/preview-test.js`。此入口仅使用测试数据库和测试密码，不用于部署。

## 许可和来源

遵循 Cap 的 Apache-2.0 许可，保留 [LICENSE](LICENSE)。源码来源与改动说明见 [UPSTREAM.md](UPSTREAM.md)。

## 登录返回 503

503 是服务错误，密码不匹配返回 401。检查浏览器 Network 中 `/auth/login` 的响应：

- `DATABASE_NOT_CONFIGURED`：在当前 Vercel 环境（Production 或 Preview）设置 `DATABASE_URL`，然后重新部署。
- `DATABASE_NOT_INITIALIZED`：对该部署使用的同一个 Neon 数据库/分支执行 `bun run db:migrate`，或在 Neon SQL Editor 执行 `migrations/001_storage.sql`。修改环境变量后需要重新部署。
- `STORAGE_UNAVAILABLE`：查看 Vercel Runtime Logs 中 `[cap] request failed` 的错误，确认连接串、SSL、数据库权限及 Neon 可用性。

`/health/live` 成功只说明应用存活；检查 `/health` 才能确认数据库服务可用。不要把 `ADMIN_KEY` 或完整数据库连接串贴到公开日志或问题报告里。
