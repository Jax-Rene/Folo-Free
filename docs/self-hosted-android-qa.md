# Folo 原生 Android 自托管 QA

本配置保留 React Native / Expo 阅读界面，用内置 HTML 渲染资源显示正文。
0.6.5 的独立包名为 `dev.jaxrene.folo.selfhost.reader`，显示名为 Folo Free，可与 0.6.4 QA 版并存。
现有独立网页客户端及上游应用的包名均不同。QA 验证登录、订阅和文章读取、
文章 AI 摘要、读状态同步与退出。推送、分享、其他 AI 功能、媒体和订阅编辑不在此次验收范围内。

## 隔离服务

使用独立 Compose 项目、端口、空卷和 HTTPS 反向代理。保留请求 Host。
仅在该项目的私有运行环境设置以下值，切勿复制生产环境配置或数据库。

- `FOLO_NATIVE_READER=1` 开启原生阅读接口，默认关闭。
- `FOLO_ORIGIN` 填写设备信任的 HTTPS 源，包含非默认端口，不带路径。
- `FOLO_PASSWORD` 设置至少 12 位的随机测试密码。登录页只需输入该密码。
- `FOLO_READER_EMAIL` 可选，用于用户资料和兼容旧客户端。旧客户端提交邮箱时仍会校验它。
- 自动回归使用合成订阅和模拟的模型响应，无需真实密钥。服务重启会清除内存会话。

原生会话使用独立 Cookie 和服务端会话集合。接口只开放身份验证、阅读、文章摘要和读状态操作。
服务端仍校验登录凭据，请求头仅用于区分客户端。

开启自动摘要后，打开文章会请求 `GET /ai/summary`。服务端使用已保存的订阅正文，
按客户端指定的语言生成摘要。同一文章、正文、模型和语言可复用网页端的缓存。
未命中缓存时会消耗服务端配置的 DeepSeek 额度。可在客户端通用设置里关闭自动摘要。

## 构建与安装

使用新的工作树、Node 24、pnpm 12.5.1、JDK 21、Android SDK 36、Python 3 和 OpenSSL 3。
设置 ANDROID_HOME，接受所需 SDK 许可后运行以下命令。

```sh
pnpm install --frozen-lockfile --ignore-scripts
npm ci --prefix selfhost --ignore-scripts
pnpm --dir apps/mobile run typecheck
npm --prefix selfhost run typecheck
pnpm --dir apps/mobile run test
npm --prefix selfhost test
bash apps/mobile/scripts/build-selfhost-qa.sh
```

构建脚本生成同时支持 arm64-v8a 和 x86_64 的 APK，每次创建独立临时签名。不能覆盖另一签名的 QA 版。
在 `apps/mobile/android/app/build/outputs/apk/release/` 执行
`shasum -a 256 -c app-release.apk.sha256` 后安装。Actions 仅保留 QA 包及校验文件 7 天。

通用包首次启动需要填写 HTTPS 根地址。私用包可在本机构建时通过 `EXPO_PUBLIC_READER_ORIGIN` 预设公开 HTTPS 根地址，首次启动会自动连接。
应用先匿名验证服务端的原生阅读接口，通过后将地址保存在设备端。确认登录页显示的域名后输入网页阅读密码即可。切换服务需要清除该应用的数据。
预设地址会包含在安装包中，仅用于本机私用构建。公共构建请留空。账号、密码及签名私钥均不得打入包内。

## 设备验收

1. 同机安装已有版本与 QA 版，分别验证启动。
2. 确认登录页只有一个密码框，错误密码被拒绝，使用网页密码可登录。强制停止并重新启动，验证会话保留。
3. 检查合成订阅列表、正文、AI 摘要和已读标记，在独立网页会话刷新核对。
4. 退出 QA 并重启，检查回到登录页、原生会话失效、网页会话仍有效。
5. 核对请求目的地，排查官方登录、遥测、推送和 OTA 流量。

自动回归使用内存数据库和临时 TLS 证书。浏览器检查使用原版 SDK 与独立网页会话。
独立的 device 任务下载同一份 APK，在一次性 Android 13 模拟器里安装旧客户端和 QA 版，
只向该模拟器添加本次回环 HTTPS 服务的公有证书。它检查强停后的登录状态、正文显示、
网页已读状态和会话退出。测试结果以该任务实际通过的步骤为准，仍需另做真机验收。
