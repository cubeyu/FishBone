/**
 * App Store Connect「App 信息 → App Store 本地化」当前支持的可本地化语言。
 * 来源（2026-12-18 抓取）：
 *  - https://developer.apple.com/help/app-store-connect/reference/app-information/app-store-localizations
 *  - https://developer.apple.com/documentation/appstoreconnectapi/managing-metadata-in-your-app-by-using-locale-shortcodes
 * code 用 Apple 的 locale shortcode；中文名取自 Apple 中文文档。
 */
export interface AppleStoreLanguage {
  /** App Store Connect locale shortcode，如 zh-Hans / en-US */
  code: string
  /** Apple 英文文档里的语言名 */
  en: string
  /** Apple 中文文档里的语言名 */
  zh: string
}

export const APPLE_STORE_LANGUAGES: readonly AppleStoreLanguage[] = [
  { code: 'ar-SA', en: 'Arabic', zh: '阿拉伯文' },
  { code: 'bn-BD', en: 'Bengali', zh: '孟加拉语' },
  { code: 'ca', en: 'Catalan', zh: '加泰罗尼亚语' },
  { code: 'zh-Hans', en: 'Chinese (Simplified)', zh: '简体中文' },
  { code: 'zh-Hant', en: 'Chinese (Traditional)', zh: '繁体中文' },
  { code: 'hr', en: 'Croatian', zh: '克罗地亚语' },
  { code: 'cs', en: 'Czech', zh: '捷克语' },
  { code: 'da', en: 'Danish', zh: '丹麦语' },
  { code: 'nl-NL', en: 'Dutch', zh: '荷兰文' },
  { code: 'en-AU', en: 'English (Australia)', zh: '英文（澳大利亚）' },
  { code: 'en-CA', en: 'English (Canada)', zh: '英文（加拿大）' },
  { code: 'en-GB', en: 'English (U.K.)', zh: '英文（英国）' },
  { code: 'en-US', en: 'English (U.S.)', zh: '英文（美国）' },
  { code: 'fi', en: 'Finnish', zh: '芬兰语' },
  { code: 'fr-FR', en: 'French', zh: '法文' },
  { code: 'fr-CA', en: 'French (Canada)', zh: '法文（加拿大）' },
  { code: 'de-DE', en: 'German', zh: '德文' },
  { code: 'el', en: 'Greek', zh: '希腊语' },
  { code: 'gu-IN', en: 'Gujarati', zh: '古吉拉特语' },
  { code: 'he', en: 'Hebrew', zh: '希伯来语' },
  { code: 'hi', en: 'Hindi', zh: '北印度语' },
  { code: 'hu', en: 'Hungarian', zh: '匈牙利语' },
  { code: 'id', en: 'Indonesian', zh: '印度尼西亚语' },
  { code: 'it', en: 'Italian', zh: '意大利语' },
  { code: 'ja', en: 'Japanese', zh: '日语' },
  { code: 'kn-IN', en: 'Kannada', zh: '坎纳达语' },
  { code: 'ko', en: 'Korean', zh: '韩语' },
  { code: 'ms', en: 'Malay', zh: '马来语' },
  { code: 'ml-IN', en: 'Malayalam', zh: '马拉雅拉姆语' },
  { code: 'mr-IN', en: 'Marathi', zh: '马拉地语' },
  { code: 'no', en: 'Norwegian', zh: '挪威语' },
  { code: 'or-IN', en: 'Oriya', zh: '奥里亚语' },
  { code: 'pl', en: 'Polish', zh: '波兰语' },
  { code: 'pt-BR', en: 'Portuguese (Brazil)', zh: '葡萄牙文（巴西）' },
  { code: 'pt-PT', en: 'Portuguese (Portugal)', zh: '葡萄牙文（葡萄牙）' },
  { code: 'pa-IN', en: 'Punjabi', zh: '旁遮普文' },
  { code: 'ro', en: 'Romanian', zh: '罗马尼亚语' },
  { code: 'ru', en: 'Russian', zh: '俄语' },
  { code: 'sk', en: 'Slovak', zh: '斯洛伐克语' },
  { code: 'sl-SI', en: 'Slovenian', zh: '斯洛文尼亚文' },
  { code: 'es-MX', en: 'Spanish (Mexico)', zh: '西班牙语（墨西哥）' },
  { code: 'es-ES', en: 'Spanish (Spain)', zh: '西班牙文（西班牙）' },
  { code: 'sv', en: 'Swedish', zh: '瑞典语' },
  { code: 'ta-IN', en: 'Tamil', zh: '泰米尔文' },
  { code: 'te-IN', en: 'Telugu', zh: '泰卢固文' },
  { code: 'th', en: 'Thai', zh: '泰语' },
  { code: 'tr', en: 'Turkish', zh: '土耳其语' },
  { code: 'uk', en: 'Ukrainian', zh: '乌克兰语' },
  { code: 'ur-PK', en: 'Urdu', zh: '乌尔都文' },
  { code: 'vi', en: 'Vietnamese', zh: '越南语' },
]

export function appleStoreLanguageName(language: AppleStoreLanguage, locale: string): string {
  return locale === 'en' ? language.en : language.zh
}
