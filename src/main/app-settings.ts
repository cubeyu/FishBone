import { app } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { WindowMaterial } from '../shared/desktop-api'
import { isPreference, type LanguagePreference } from '../shared/i18n/locale'

interface AppSettingsData {
  /** 所有项目共用的界面语言。 */
  language?: LanguagePreference
  /** 新建项目默认保存根目录；空/缺失时使用 文档/FishBoneLib */
  defaultProjectDir?: string
  /** Windows 11 窗口材质（mica / acrylic / none）；未设置时由主进程按系统能力取默认值 */
  windowMaterial?: WindowMaterial
  /** Agent 收录浮窗：倒计时结束自动确认；缺省开启 */
  captureAutoConfirm?: boolean
  /** 自动确认秒数；缺省 5 秒 */
  captureAutoConfirmSeconds?: number
}

/** 应用级设置：保存在 userData/settings.json，避免跟随渲染层 localStorage 丢失 */
export class AppSettings {
  private readonly file: string
  private data: AppSettingsData = {}

  constructor(userData: string) {
    this.file = path.join(userData, 'settings.json')
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (parsed && typeof parsed === 'object') this.data = parsed as AppSettingsData
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[settings] 读取设置失败:', (error as Error).message)
      }
    }
  }

  /** 用户是否显式配置过默认存储目录（MAS 下未配置时默认路径在沙箱容器里，需引导选择） */
  hasDefaultProjectDir(): boolean {
    return typeof this.data.defaultProjectDir === 'string' && this.data.defaultProjectDir.trim().length > 0
  }

  /** 未配置时返回 文档/FishBoneLib；只计算路径，不主动创建目录 */
  defaultProjectDir(): string {
    const configured = typeof this.data.defaultProjectDir === 'string' ? this.data.defaultProjectDir.trim() : ''
    return configured || path.join(app.getPath('documents'), 'FishBoneLib')
  }

  /** 已保存的窗口材质；未设置返回 undefined */
  windowMaterial(): WindowMaterial | undefined {
    const value = this.data.windowMaterial
    return value === 'none' || value === 'mica' || value === 'acrylic' || value === 'tabbed' ? value : undefined
  }

  setWindowMaterial(value: WindowMaterial): WindowMaterial {
    this.data.windowMaterial = value
    this.persist()
    return value
  }

  /** 保存并创建目录；返回规范化后的绝对路径 */
  setDefaultProjectDir(value: string): string {
    const raw = String(value ?? '').trim()
    if (!raw) throw new Error('存储目录不能为空')
    const expanded = raw.replace(/^~(?=$|[\\/])/, os.homedir())
    const target = path.resolve(expanded)
    fs.mkdirSync(target, { recursive: true })
    if (!fs.statSync(target).isDirectory()) throw new Error('目标路径不是文件夹')
    this.data.defaultProjectDir = target
    this.persist()
    return target
  }

  /** 自动确认是否开启；未设置时默认开启 */
  captureAutoConfirm(): boolean {
    return this.data.captureAutoConfirm !== false
  }

  /** 自动确认秒数，归一化到 1-60，默认 5 */
  captureAutoConfirmSeconds(): number {
    const value = Number(this.data.captureAutoConfirmSeconds)
    return Number.isFinite(value) ? Math.min(60, Math.max(1, Math.round(value))) : 5
  }

  setCaptureAutoConfirm(value: boolean): boolean {
    this.data.captureAutoConfirm = value === true
    this.persist()
    return this.captureAutoConfirm()
  }

  setCaptureAutoConfirmSeconds(value: number): number {
    const seconds = Math.min(60, Math.max(1, Math.round(Number(value) || 5)))
    this.data.captureAutoConfirmSeconds = seconds
    this.persist()
    return this.captureAutoConfirmSeconds()
  }

  /** 旧版本、非法偏好均按跟随系统处理，不主动改写原文件。 */
  language(): LanguagePreference {
    return isPreference(this.data.language) ? this.data.language : 'system'
  }

  /** 原子替换成功后才更新当前偏好，避免磁盘失败时内存和界面不一致。 */
  setLanguage(language: LanguagePreference): void {
    if (!isPreference(language)) throw new TypeError('Invalid language')
    const next = { ...this.data, language }
    this.persist(next)
    this.data = next
  }

  private persist(data = this.data): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const temp = `${this.file}.tmp`
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', 'utf8')
    fs.renameSync(temp, this.file)
  }
}
