import Combine
import Foundation
import SwiftUI

enum ReaderWidthPreset: String, CaseIterable, Identifiable, Sendable {
  case narrow
  case comfortable
  case wide
  case full

  var id: String { rawValue }

  var title: String {
    switch self {
    case .narrow: return "标准"
    case .comfortable: return "适中"
    case .wide: return "较宽"
    case .full: return "撑满"
    }
  }

  var maxWidth: CGFloat {
    switch self {
    case .narrow: return 640
    case .comfortable: return 780
    case .wide: return 980
    case .full: return .infinity
    }
  }

  var horizontalPadding: CGFloat {
    switch self {
    case .full: return 36
    default: return 24
    }
  }
}

enum ReaderFontStyle: String, CaseIterable, Identifiable, Sendable {
  case sans
  case serif
  case rounded

  var id: String { rawValue }

  var title: String {
    switch self {
    case .sans: return "无衬线"
    case .serif: return "衬线体"
    case .rounded: return "圆体"
    }
  }

  var design: Font.Design {
    switch self {
    case .sans: return .default
    case .serif: return .serif
    case .rounded: return .rounded
    }
  }
}

enum AppearanceMode: String, CaseIterable, Identifiable, Sendable {
  case system
  case light
  case dark

  var id: String { rawValue }

  var title: String {
    switch self {
    case .system: return "跟随系统"
    case .light: return "浅色"
    case .dark: return "深色"
    }
  }

  var colorScheme: ColorScheme? {
    switch self {
    case .system: return nil
    case .light: return .light
    case .dark: return .dark
    }
  }
}

@MainActor
final class ReaderSettings: ObservableObject {
  static let minContentWidth: Double = 440
  static let maxContentWidth: Double = 1600

  private let defaults = UserDefaults.standard

  private enum Keys {
    static let widthPreset = "reader.widthPreset"
    static let customContentWidth = "reader.customContentWidth"
    static let fontSize = "reader.fontSize"
    static let lineSpacing = "reader.lineSpacing"
    static let fontStyle = "reader.fontStyle"
    static let appearance = "reader.appearance"
    static let autoMarkRead = "reader.autoMarkRead"
    static let showUnreadOnly = "reader.showUnreadOnly"
  }

  @Published var widthPreset: ReaderWidthPreset {
    didSet {
      defaults.set(widthPreset.rawValue, forKey: Keys.widthPreset)
      if customContentWidth != nil {
        customContentWidth = nil
      }
    }
  }

  @Published var customContentWidth: Double? {
    didSet {
      if let value = customContentWidth {
        let clamped = min(Self.maxContentWidth, max(Self.minContentWidth, value.rounded()))
        if value != clamped {
          customContentWidth = clamped
          return
        }
        defaults.set(clamped, forKey: Keys.customContentWidth)
      } else {
        defaults.removeObject(forKey: Keys.customContentWidth)
      }
    }
  }

  var effectiveMaxWidth: CGFloat {
    customContentWidth.map { CGFloat($0) } ?? widthPreset.maxWidth
  }

  var effectiveHorizontalPadding: CGFloat {
    (customContentWidth == nil && widthPreset == .full) ? 36 : 24
  }

  var widthDisplayText: String {
    if let custom = customContentWidth {
      return "\(Int(custom.rounded())) pt"
    }
    return widthPreset == .full ? "撑满" : "\(Int(widthPreset.maxWidth)) pt"
  }

  @Published var fontSize: Double {
    didSet {
      let clamped = min(24, max(13, fontSize))
      if fontSize != clamped {
        fontSize = clamped
        return
      }
      defaults.set(clamped, forKey: Keys.fontSize)
    }
  }

  @Published var lineSpacing: Double {
    didSet {
      let clamped = min(16, max(4, lineSpacing))
      if lineSpacing != clamped {
        lineSpacing = clamped
        return
      }
      defaults.set(clamped, forKey: Keys.lineSpacing)
    }
  }

  @Published var fontStyle: ReaderFontStyle {
    didSet { defaults.set(fontStyle.rawValue, forKey: Keys.fontStyle) }
  }

  @Published var appearance: AppearanceMode {
    didSet { defaults.set(appearance.rawValue, forKey: Keys.appearance) }
  }

  @Published var autoMarkRead: Bool {
    didSet { defaults.set(autoMarkRead, forKey: Keys.autoMarkRead) }
  }

  @Published var showUnreadOnly: Bool {
    didSet { defaults.set(showUnreadOnly, forKey: Keys.showUnreadOnly) }
  }

  init() {
    let rawWidth = defaults.string(forKey: Keys.widthPreset) ?? ""
    self.widthPreset = ReaderWidthPreset(rawValue: rawWidth) ?? .comfortable

    if let storedCustomWidth = defaults.object(forKey: Keys.customContentWidth) as? Double {
      self.customContentWidth = min(
        Self.maxContentWidth, max(Self.minContentWidth, storedCustomWidth.rounded()))
    } else {
      self.customContentWidth = nil
    }

    let storedFontSize = defaults.object(forKey: Keys.fontSize) as? Double ?? 16
    self.fontSize = min(24, max(13, storedFontSize))

    let storedLineSpacing = defaults.object(forKey: Keys.lineSpacing) as? Double ?? 8
    self.lineSpacing = min(16, max(4, storedLineSpacing))

    let rawFont = defaults.string(forKey: Keys.fontStyle) ?? ""
    self.fontStyle = ReaderFontStyle(rawValue: rawFont) ?? .sans

    let rawAppearance = defaults.string(forKey: Keys.appearance) ?? ""
    self.appearance = AppearanceMode(rawValue: rawAppearance) ?? .system

    self.autoMarkRead = defaults.object(forKey: Keys.autoMarkRead) as? Bool ?? true
    self.showUnreadOnly = defaults.object(forKey: Keys.showUnreadOnly) as? Bool ?? false
  }

  func setCustomWidth(_ value: Double) {
    customContentWidth = min(Self.maxContentWidth, max(Self.minContentWidth, value.rounded()))
  }

  func resetWidth() {
    customContentWidth = nil
    widthPreset = .comfortable
  }

  func increaseFontSize() { fontSize = min(24, fontSize + 1) }
  func decreaseFontSize() { fontSize = max(13, fontSize - 1) }
  func resetFontSize() { fontSize = 16 }
}
