# Folo Free 自托管 Web 启动验证

基于 RSSNext/Folo 的 dev 提交 `f083efa97fad0e4f3843e610011e36dc3f0c3f91` 和 `@follow-app/client-sdk@0.3.98`。第一步保留原版 Web 界面，验证它可以只向当前站点请求启动数据。测试中的账号、文章列表和配置均为本地假数据。当前没有可用的账号服务或 RSS 后端。

## 复现

在项目根目录使用 Node.js 24 和 pnpm 12.5.1。以下命令只安装和构建 Web 验证所需的工作区。运行测试前请确认构建成功。

```bash
pnpm --filter Folo... --filter @follow/monorepo --filter './apps/desktop/layer/*...' install --frozen-lockfile --ignore-scripts
cd apps/desktop
VITE_SELF_HOSTED=1 pnpm run build:web
pnpm exec playwright install chromium
pnpm exec playwright test -c e2e/self-hosted.config.ts
```

已有 Chromium 时可跳过安装，给测试命令传入 `CHROMIUM_PATH` 指定可执行文件。测试使用 127.0.0.1:44173 和 out/web 构建产物，拦截 API、阻止外部请求并禁用 Service Worker。测试不会提交真实凭据。单独执行 vite preview 只会启动静态站点。

开关必须在构建时设置。默认构建沿用上游设置。启用后，Web、Better Auth 和 SDK 固定使用当前 origin，关闭分析初始化、Firebase 推送注册和 reCAPTCHA，构建目录不包含调试代理页。SDK 使用 `new URL(path, baseURL)` 解析以斜杠开头的路由。反向代理需要保留根路径，不能只给 baseURL 添加 /api。前端路由与 API 共用 /settings 时应区分 HTML 导航和数据请求。生产环境须在服务端对所有私有数据执行鉴权，禁止将 API 密钥写入 VITE 环境变量。

## Chromium 实测请求

下表按方法和路径去重，省略查询参数和静态资源。原版测试中拦截到 api.folo.is、us-assets.i.posthog.com、us.i.posthog.com 和 www.google.com。自托管构建在以下两种空数据场景里没有观察到外部请求。

| 场景           | 请求                              | 验证使用的响应                                            |
| -------------- | --------------------------------- | --------------------------------------------------------- |
| 两种会话       | GET /better-auth/get-session      | 游客返回 JSON null，已登录返回顶层 session、user、role    |
| 两种会话       | GET /status/configs               | code 为 0，data 包含 PAYMENT_ENABLED 和 PAYMENT_PLAN_LIST |
| 两种会话       | GET /subscriptions、POST /entries | code 为 0，data 为空数组                                  |
| 打开登录弹窗   | GET /better-auth/get-providers    | 空对象，界面自动提供邮箱入口                              |
| 提交邮箱和密码 | POST /better-auth/sign-in/email   | 模拟 401，验证请求地址与方法，未验证登录成功              |
| 模拟已登录     | GET /settings                     | 顶层 settings 和 updated 对象                             |
| 模拟已登录     | GET /sync/state                   | data.lastSyncId 为 1                                      |
| 模拟已登录     | GET /reads、GET /actions          | data 分别为空对象和 null                                  |

游客也会请求订阅和文章。后端必须阻止匿名访问真实内容。私有登录接入后应补测成功登录、刷新、注销和过期会话。

## 后续实现范围

以下来自 SDK 和客户端源码，尚未在真实后端验证。

- 同步引擎支持 GET /sync/delta。首版若暂不支持增量同步，GET /sync/state 必须返回真实 HTTP 404，客户端会退回全量请求。不要用 SPA 的 index.html 兜底。
- 对接 Miniflux 时映射订阅、文章和稳定 ID。OPML 涉及 POST /subscriptions/parse-opml 和 POST /subscriptions/import。读状态使用 POST、DELETE /reads，收藏使用 POST、DELETE /collections。
- 摘要和翻译对应 GET /ai/summary、GET /ai/translation、POST /ai/translation/batch。仅服务端访问 DeepSeek，按文章版本、目标语言、操作和模型缓存结果。
- 尚未覆盖真实文章中的图片、图标、TTS、AI 模型资源、推送和其他页面。源码中仍有 img.folo.is、icons.folo.is、tts.folo.is 和 assets.folo.is 等地址。部署前需要逐项处理并增加网络回归用例。
