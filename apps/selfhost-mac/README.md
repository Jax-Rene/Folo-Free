# Folo Free for macOS (Legacy WebKit Wrapper)

> 默认发布的 `Folo-Free-macOS.zip` 已切换为 `apps/native-desktop/macos/` 中的纯 SwiftUI 原生客户端（`Folo Free.app`，零 WebKit）。本目录保留旧版 WebKit 壳作为备用。

使用 Swift、AppKit 和系统 WebKit 加载自托管阅读器。支持 macOS 14 及以上的 Apple 芯片和 Intel Mac。正文、订阅、收藏和 AI 缓存由原来的服务端管理。需要联网。登录会话由 WebKit 单独保存。

## 构建

在 Mac 上安装带 Swift 6 和 swift-format 的 Command Line Tools。在当前目录执行以下命令，把示例地址换成服务端使用的 HTTPS 根地址。

```sh
./build.sh https://reader.example.com "$HOME/Applications"
```

输出为本地签名的 Folo Free.app。脚本不会覆盖已有应用。1.0.2 起，可按[桌面更新说明](../native-desktop/UPDATES.md)构建带发布公钥的版本。登录后默认自动检查并下载，正常退出时安装。在 Folo Free 菜单可手动检查或关闭自动更新。旧版首次需要覆盖安装。分发给其他人之前需要单独考虑开发者签名和公证。

默认使用网页上的登录表单。可选的第三个参数是自己维护的可信 shell 脚本路径。构建时会将脚本复制进应用包。用户在登录页点击工具栏的快捷登录才会通过 /bin/sh 运行脚本。成功时脚本只能向标准输出返回这台服务器签发的 64 位十六进制 ff_session 值，失败时应以非零状态退出。不要在脚本中填写密码、私钥或 API Key。含私人站点信息或登录脚本的应用包仅限个人使用。

## 使用

- ⌘1 回到阅读器，⌘2 打开订阅管理。
- ⌘[ 后退，⌘] 前进，⌘R 重新加载，⇧⌘O 在浏览器打开当前页。
- ⌘= 放大，⌘- 缩小，⌘0 恢复原始大小。
- 订阅管理支持选择 OPML 文件、另存为和退出登录。外部文章链接交给默认浏览器。

## 验证

先按仓库的自托管指南构建 Web 并安装 selfhost 依赖。在已登录图形桌面的 Mac 终端中使用 Node.js 24 和下面的命令。测试在回环地址启动内存数据库和模拟 AI 服务，使用临时 WebKit 数据存储。

```sh
set -e
work=$(mktemp -d)
updates=(../native-desktop/macos/Desktop{Release,Updates}.swift)
swiftc -swift-version 6 -warnings-as-errors -typecheck "${updates[@]}" Reader.swift main.swift
xcrun swift-format lint --strict Reader.swift main.swift tests/main.swift
swiftc -swift-version 6 -warnings-as-errors -D TESTING "${updates[@]}" Reader.swift tests/main.swift -o "$work/ReaderTest"
node tests/smoke.mjs "$work/ReaderTest"
```
