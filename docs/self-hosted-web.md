# Folo Free · 单用户自托管

这个分支保留 Folo Web 的订阅栏、时间线和阅读器。Node.js 24 负责提供 Web 静态文件、登录和兼容接口，SQLite 记录订阅、正文、已读、收藏和 AI 缓存。每位使用者独立部署一份，互不共享数据库和密钥。

## 启动

需要 Docker、带有 `--wait` 支持的 Compose v2、OpenSSL 和 Git。第一次会编译完整 Web 客户端，建议预留 8 GB 内存。小内存机器可以在同架构的开发机上构建后再传镜像。

```sh
git clone --branch feat/self-host --single-branch https://github.com/Jax-Rene/Folo-Free.git
cd Folo-Free
sh selfhost/up.sh
docker compose ps
```

首次启动会在项目根目录以仅当前用户可读写的权限生成 `.env`。在服务器本地查看其中的 `FOLO_PASSWORD`，用它登录 [本机阅读器](http://127.0.0.1:8080)。脚本不会覆盖已有配置。已有 `.env` 时请提供至少 12 位随机密码。不要将该文件提交、粘贴到聊天或放入网页目录。

默认只监听宿主机回环地址。远程服务器可从自己电脑运行下面的命令，保持连接，再打开本机阅读器。

```sh
ssh -L 8080:127.0.0.1:8080 user@your-server
```

使用独立 HTTPS 域名时，将完整站点反代至 127.0.0.1:8080，保留原始 Host，并设置 `FOLO_ORIGIN=https://reader.example.com`。禁止与其他应用共用同一源。客户端从根路径请求接口，不支持挂载在子目录。HTTPS 环境设置 Secure Cookie。会话最长 7 天，重启后需重新登录。

## 阅读与迁移

- 登录后点击左上角「管理」或「＋」，输入 RSS 或 Atom 的 XML 地址并选择分类。管理页支持改名、改分类、立即刷新和取消订阅。取消订阅会连同该源的文章、收藏和 AI 缓存一起删除。
- 从原阅读器导出 OPML，在管理页导入。按规范化 URL 去重，单独列出失败地址，保留最近一层分类。单次最多 1,000 项、2 MiB。导出文件仅含订阅信息，迁移全部数据需备份 SQLite。
- 点击「返回阅读器」进入原版时间线。打开文章会根据阅读设置标记已读，可点工具栏圆圈切换已读、点星标收藏，在左侧收藏列表查看。
- 订阅源每 30 分钟刷新，可通过 `REFRESH_MINUTES` 设置 5 至 1440 分钟。按源和 GUID 去重，失败时保留已有文章。单次取源文件前 300 篇，单个响应最多 6 MiB。仅允许公网标准端口 HTTP(S)。默认直连会逐次检查域名解析并固定地址。使用可信转发代理时，Node 可同时配置 `NODE_USE_ENV_PROXY=1`、`HTTPS_PROXY` 和 `FOLO_PROXY_HOSTS`，后者是逗号分隔的 HTTPS 主机名白名单，这些主机的解析和内网访问限制由代理负责。
- 正文来自订阅源公开提供的内容。截断源需要打开原文，付费文章沿用原站访问要求。文章图片按需经服务端获取，未预先下载供离线使用。

## DeepSeek

在根目录 `.env` 填写 `DEEPSEEK_API_KEY`，可选设置 `DEEPSEEK_MODEL`，默认 `deepseek-flash`。更改环境变量后执行 `docker compose up -d --force-recreate --wait`。无需配置任何 VITE 密钥。未设置密钥时可以正常阅读，点击 AI 操作时提示配置。

在文章标题下点击「摘要」或「翻译全文」。按 Folo 操作语言生成，正文以纯文本发送至 [DeepSeek 官方接口](https://api-docs.deepseek.com/)，费用由自己的账户承担。长文翻译分段请求，正文和标题合计超过 12 万字符时拒绝请求。缓存键包含文章 ID、正文与标题、操作、语言和模型。重复点击可折叠结果，再次展开命中缓存。失败结果不缓存。原版云端聊天、推荐、推送、会员和跨账号同步不在这个版本内。

## 运维与备份

```sh
curl -fsS http://127.0.0.1:8080/healthz
docker compose logs --tail 80 folo
docker compose stop folo
docker compose cp folo:/data ./folo-backup
docker compose start folo
```

备份包含私人阅读内容。还原时先停止服务并另存当前数据，将备份目录中的数据库文件整体还原到命名卷 `reader` 的根目录，保证容器内 node 用户可写。切勿执行 `docker compose down -v` 删除数据卷。要更新版本，在备份后运行 `git pull --ff-only` 和 `sh selfhost/up.sh`。

## 本地运行与复测

在仓库根目录使用 Node.js 24.6 以上的 24.x 和 pnpm 12.5.1。以下 Web 构建命令与 Dockerfile 保持一致。

```sh
pnpm --filter Folo... --filter @follow/monorepo --filter './apps/desktop/layer/*...' install --frozen-lockfile --ignore-scripts
(cd apps/desktop && VITE_SELF_HOSTED=1 pnpm run build:web)
(cd selfhost && npm ci --ignore-scripts && npm run typecheck && npm test)
(cd apps/desktop && pnpm exec playwright install chromium)
(cd apps/desktop && pnpm exec playwright test -c e2e/self-hosted.config.ts)
node selfhost/test/browser.mjs
FOLO_PASSWORD="$(openssl rand -hex 18)" docker compose config -q
```

可用 `CHROMIUM_PATH` 指定浏览器可执行文件。浏览器集成测试使用临时 SQLite、固定 RSS 样例和模拟 AI 服务，截图写入 `selfhost/screens`。测试结束后清理临时数据库。运行实际服务时用 `node --env-file=.env selfhost/server.ts`，默认数据目录为 `selfhost/data`。构建开关关闭时沿用上游 Web 行为。自托管模式不启动 PWA、分析、推送及 reCAPTCHA。同步状态接口按客户端约定返回 HTTP 404，触发完整拉取。
