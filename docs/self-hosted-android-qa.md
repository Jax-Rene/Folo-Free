# Folo 原生 Android 自托管 QA

本配置保留 React Native / Expo 阅读界面，用内置 HTML 渲染资源显示正文。
独立包名为 `dev.jaxrene.folo.selfhost.qa`，显示名为 Folo Self-host QA。
现有独立网页客户端及上游应用的包名均不同。QA 只验证登录、订阅和文章读取、
读状态同步与退出。推送、分享、AI、媒体和订阅编辑不在此次验收范围内。

## 隔离服务

使用独立 Compose 项目、端口、空卷和 HTTPS 反向代理。保留请求 Host。
仅在该项目的私有运行环境设置以下值，切勿复制生产环境配置或数据库。

- `FOLO_NATIVE_READER=1` 开启原生阅读接口，默认关闭。
- `FOLO_ORIGIN` 填写设备信任的 HTTPS 源，包含非默认端口，不带路径。
- `FOLO_READER_EMAIL` 与 `FOLO_PASSWORD` 使用临时邮箱和随机密码，密码长度 12 到 128。
- 使用合成订阅，留空 AI 配置。服务重启会清除内存会话。

原生会话使用独立 Cookie 和服务端会话集合。接口只开放身份验证、阅读和读状态操作。
服务端仍校验登录凭据，请求头仅用于区分客户端。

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

首次启动手动输入隔离 HTTPS 源。应用先发起不带凭据的请求，验证服务已开启原生接口。核对登录页显示的地址后再输入测试账号。
服务地址保存在设备端，切换服务需要清除 QA 应用数据，避免把旧会话发送给新服务。
构建时不传入账号、服务地址或私钥。测试证书必须由设备信任，应用不跳过 TLS 校验。

## 设备验收

1. 同机安装已有版本与 QA 版，分别验证启动。
2. 确认错误密码失败，正确密码可登录。强制停止并重新启动，验证会话保留。
3. 检查合成订阅列表、正文和已读标记，在独立网页会话刷新核对。
4. 退出 QA 并重启，检查回到登录页、原生会话失效、网页会话仍有效。
5. 核对请求目的地，排查官方登录、遥测、推送和 OTA 流量。

自动回归使用内存数据库和临时 TLS 证书。浏览器检查使用原版 SDK 与独立网页会话。
独立的 device 任务下载同一份 APK，在一次性 Android 13 模拟器里安装旧客户端和 QA 版，
只向该模拟器添加本次回环 HTTPS 服务的公有证书。它检查强停后的登录状态、正文显示、
网页已读状态和会话退出。测试结果以该任务实际通过的步骤为准，仍需另做真机验收。
