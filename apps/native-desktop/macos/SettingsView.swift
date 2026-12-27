import SwiftUI

struct ReaderAppearanceButton: View {
  @ObservedObject var settings: ReaderSettings
  @State private var isPresented = false

  var body: some View {
    Button {
      isPresented.toggle()
    } label: {
      Label("排版", systemImage: "textformat.size")
    }
    .help("调整阅读宽度、字体与主题")
    .popover(isPresented: $isPresented, arrowEdge: .bottom) {
      ReaderAppearancePopover(settings: settings)
    }
  }
}

struct ReaderAppearancePopover: View {
  @ObservedObject var settings: ReaderSettings

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      VStack(alignment: .leading, spacing: 6) {
        HStack {
          Text("正文宽度")
            .font(.caption.weight(.medium))
            .foregroundStyle(.secondary)
          Spacer()
          Text(settings.widthDisplayText)
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
        }
        Picker(
          "正文宽度",
          selection: Binding<ReaderWidthPreset?>(
            get: { settings.customContentWidth == nil ? settings.widthPreset : nil },
            set: { if let preset = $0 { settings.widthPreset = preset } })
        ) {
          ForEach(ReaderWidthPreset.allCases) { preset in
            Text(preset.title).tag(Optional(preset))
          }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        Text("也可直接拖拽正文左右边缘调整，双击复位")
          .font(.caption2)
          .foregroundStyle(.tertiary)
      }

      VStack(alignment: .leading, spacing: 6) {
        HStack {
          Text("字号")
            .font(.caption.weight(.medium))
            .foregroundStyle(.secondary)
          Spacer()
          Text("\(Int(settings.fontSize)) pt")
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
        }
        HStack(spacing: 8) {
          Button {
            settings.decreaseFontSize()
          } label: {
            Text("A-").frame(width: 34)
          }
          .buttonStyle(.bordered)
          .controlSize(.small)

          Slider(value: $settings.fontSize, in: 13...24, step: 1)

          Button {
            settings.increaseFontSize()
          } label: {
            Text("A+").frame(width: 34)
          }
          .buttonStyle(.bordered)
          .controlSize(.small)
        }
      }

      VStack(alignment: .leading, spacing: 6) {
        HStack {
          Text("行间距")
            .font(.caption.weight(.medium))
            .foregroundStyle(.secondary)
          Spacer()
          Text("\(Int(settings.lineSpacing)) pt")
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
        }
        Slider(value: $settings.lineSpacing, in: 4...16, step: 1)
      }

      VStack(alignment: .leading, spacing: 6) {
        Text("字体")
          .font(.caption.weight(.medium))
          .foregroundStyle(.secondary)
        Picker("字体", selection: $settings.fontStyle) {
          ForEach(ReaderFontStyle.allCases) { style in
            Text(style.title).tag(style)
          }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
      }

      VStack(alignment: .leading, spacing: 6) {
        Text("外观")
          .font(.caption.weight(.medium))
          .foregroundStyle(.secondary)
        Picker("外观", selection: $settings.appearance) {
          ForEach(AppearanceMode.allCases) { mode in
            Text(mode.title).tag(mode)
          }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
      }

      Divider()

      Toggle("打开文章时自动标为已读", isOn: $settings.autoMarkRead)
        .font(.subheadline)
    }
    .padding(16)
    .frame(width: 280)
  }
}

struct AppSettingsView: View {
  @ObservedObject var store: AppStore
  @ObservedObject var settings: ReaderSettings
  @ObservedObject var updates: DesktopUpdates

  var body: some View {
    TabView {
      readingTab
        .tabItem { Label("阅读排版", systemImage: "textformat") }

      aiTab
        .tabItem { Label("AI 偏好", systemImage: "sparkles") }

      accountTab
        .tabItem { Label("账号与服务", systemImage: "person.crop.circle") }
    }
    .frame(width: 480, height: 340)
  }

  private var readingTab: some View {
    Form {
      Picker(
        "正文宽度（\(settings.widthDisplayText)）",
        selection: Binding<ReaderWidthPreset?>(
          get: { settings.customContentWidth == nil ? settings.widthPreset : nil },
          set: { if let preset = $0 { settings.widthPreset = preset } })
      ) {
        ForEach(ReaderWidthPreset.allCases) { preset in
          Text(preset.title).tag(Optional(preset))
        }
      }
      Picker("字体风格", selection: $settings.fontStyle) {
        ForEach(ReaderFontStyle.allCases) { style in
          Text(style.title).tag(style)
        }
      }
      Slider(value: $settings.fontSize, in: 13...24, step: 1) {
        Text("字号（\(Int(settings.fontSize)) pt）")
      }
      Slider(value: $settings.lineSpacing, in: 4...16, step: 1) {
        Text("行间距（\(Int(settings.lineSpacing)) pt）")
      }
      Picker("外观主题", selection: $settings.appearance) {
        ForEach(AppearanceMode.allCases) { mode in
          Text(mode.title).tag(mode)
        }
      }
      Toggle("打开文章时自动标为已读", isOn: $settings.autoMarkRead)
    }
    .formStyle(.grouped)
    .padding()
  }

  private var aiTab: some View {
    Form {
      if store.signedIn {
        if !store.aiProviders.isEmpty {
          Picker(
            "AI 提供商",
            selection: Binding(
              get: { store.selectedProvider },
              set: { newValue in Task { await store.changeAIProvider(newValue) } })
          ) {
            ForEach(store.aiProviders) { provider in
              Text(
                provider.configured
                  ? "\(provider.label) · \(provider.model)" : "\(provider.label)（未配置）"
              )
              .tag(provider.id)
            }
          }
        }

        Picker(
          "摘要语言",
          selection: Binding(
            get: { store.summaryLanguage },
            set: { newValue in
              Task { await store.changeAILanguage(action: "summary", language: newValue) }
            })
        ) {
          ForEach(store.availableLanguages, id: \.code) { item in
            Text(item.label).tag(item.code)
          }
        }

        Picker(
          "对照翻译语言",
          selection: Binding(
            get: { store.translationLanguage },
            set: { newValue in
              Task { await store.changeAILanguage(action: "translation", language: newValue) }
            })
        ) {
          ForEach(store.availableLanguages, id: \.code) { item in
            Text(item.label).tag(item.code)
          }
        }
      } else {
        Text("登录后可配置服务端 AI 偏好。")
          .foregroundStyle(.secondary)
      }
    }
    .formStyle(.grouped)
    .padding()
  }

  private var accountTab: some View {
    Form {
      if store.signedIn {
        LabeledContent("当前服务器") {
          Text(store.origin)
            .textSelection(.enabled)
        }
        Button("退出登录", role: .destructive) {
          Task { await store.logout() }
        }
      } else {
        Text("尚未登录")
          .foregroundStyle(.secondary)
      }

      Section("应用更新") {
        LabeledContent("当前版本") {
          Text("v\(updates.currentVersion)")
            .foregroundStyle(.secondary)
        }
        Toggle(
          DesktopUpdates.autoTitle,
          isOn: Binding(get: { updates.enabled }, set: { updates.setEnabled($0) }))
        Button(updates.checking ? "正在检查更新…" : DesktopUpdates.manualTitle) {
          updates.manual()
        }
        .disabled(updates.checking)
        if let signed = updates.availableSignedVersion {
          HStack {
            Text("已验证 v\(signed)，也可在下次退出时安装")
              .foregroundStyle(.orange)
            Spacer()
            Button(DesktopUpdates.restartTitle) {
              updates.installSignedUpdateNow()
            }
          }
        } else if let release = updates.availableGitHubRelease {
          HStack {
            Text("发现新版本 \(release.tag)")
              .foregroundStyle(.orange)
            Spacer()
            Button("前往下载") {
              updates.openGitHubDownload()
            }
          }
        }
      }
    }
    .formStyle(.grouped)
    .padding()
  }
}
