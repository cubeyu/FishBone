/** 已安装技能副本：主进程扫描 / 更新，渲染层只读展示 */

export interface SkillInstallRootInfo {
  id: string
  label: string
  path: string
}

/** managed：装过且没被动过；modified：装过但内容与凭据不符；foreign：没有侧车，来源未知 */
export type SkillOwnership = 'managed' | 'modified' | 'foreign'

/** current：与内置一致；outdated：落后或内容不同；ahead：比内置新；no-bundled：内置没有同名技能 */
export type SkillState = 'current' | 'outdated' | 'ahead' | 'no-bundled'

export interface InstalledSkillInfo {
  rootId: string
  rootLabel: string
  /** 技能目录名，也是资源 URI 里的 <name> */
  name: string
  dir: string
  file: string
  version: number
  sha256: string
  bundledVersion: number | null
  ownership: SkillOwnership
  state: SkillState
  installedAt: string | null
  appVersion: string | null
  /** 正文已与内置一致且既有安装记录可修复时，绑定原始侧车字节供逐条确认。 */
  repairReceiptSha256: string | null
  /** 一键更新是否安全：只有带侧车且内容不是最新的副本才默认允许 */
  updatable: boolean
}
