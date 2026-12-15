/**
 * 已安装技能副本的探测与更新。
 * 有侧车（.fishbone-skill.json）才认作 FishBone 装的、允许自动覆盖；没有侧车只提示，覆盖要显式确认。
 */

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { SKILL_SIDECAR_FILE, readSkill, type BundledSkill } from '../mcp/mcp-skills'
import type { InstalledSkillInfo, SkillInstallRootInfo, SkillOwnership, SkillState } from '../../shared/skills'

/** 扫描结果直接沿用共享类型：渲染层展示的字段与主进程一致，避免两处漂移 */
export type InstalledSkill = InstalledSkillInfo
export type SkillInstallRoot = SkillInstallRootInfo
export type { SkillOwnership, SkillState }

/** 各客户端的默认技能目录：扫描与写入都限定在这里，避免误写别处 */
export function skillInstallRoots(homeDir: string): SkillInstallRoot[] {
  return [
    { id: 'claude-code', label: 'Claude Code', path: path.join(homeDir, '.claude', 'skills') },
    { id: 'codex', label: 'Codex', path: path.join(homeDir, '.codex', 'skills') },
    { id: 'agents', label: 'DSH / PI-Desktop', path: path.join(homeDir, '.agents', 'skills') },
    { id: 'cursor', label: 'Cursor', path: path.join(homeDir, '.cursor', 'skills') },
  ]
}

interface Sidecar {
  skill: string
  /** 安装记录必须对应正文声明的版本，不能只核对摘要。 */
  version: number
  sha256: string
  installedAt: string | null
  appVersion: string | null
  /** 保留原始对象中的扩展字段，修复时仅更新已知校验字段。 */
  data: Record<string, unknown>
  /** 侧车原始字节摘要，空白或格式变化也会使确认失效。 */
  rawSha256: string
}

/** 校验目录及祖先均为真实目录；dir 为绝对目录，返回是否能安全访问。 */
function isPrivateDirectory(dir: string): boolean {
  if (!path.isAbsolute(dir)) return false
  for (let current = dir; ; current = path.dirname(current)) { // 逐层排除通过祖先链接访问其它宿主。
    if (!fs.lstatSync(current, { throwIfNoEntry: false })?.isDirectory()) return false
    if (path.dirname(current) === current) return true
  }
}

/** 解析既有侧车原始字节；无效结构返回 null，不为未知来源补造凭据。 */
function parseSidecar(bytes: Buffer): Sidecar | null {
  try {
    const parsed = JSON.parse(bytes.toString('utf8')) as Record<string, unknown> // 只接受 JSON 对象。
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' ||
        typeof parsed.skill !== 'string' || typeof parsed.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(parsed.sha256) || typeof parsed.version !== 'number' ||
        !Number.isSafeInteger(parsed.version) || parsed.version < 1) return null
    return { skill: parsed.skill, version: parsed.version, sha256: parsed.sha256,
      installedAt: typeof parsed.installedAt === 'string' ? parsed.installedAt : null,
      appVersion: typeof parsed.appVersion === 'string' ? parsed.appVersion : null,
      data: parsed, rawSha256: createHash('sha256').update(bytes).digest('hex') }
  } catch { return null }
}

/** 只接受独立普通文件；缺失仅在首次创建安装记录时允许。链接或异常一律不接管。 */
function isPrivateFile(file: string, allowMissing = false): boolean {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false }) // 不沿链接访问外部文件。
  return stat ? stat.isFile() && stat.nlink === 1 : allowMissing
}

/** 读安装凭据；读不到或格式不对都当作没有（按 foreign 处理） */
function readSidecar(dir: string): Sidecar | null {
  try {
    const file = path.join(dir, SKILL_SIDECAR_FILE) // 先排除不存在、共享或特殊文件，避免阻塞设置页。
    if (!isPrivateFile(file)) return null
    return parseSidecar(fs.readFileSync(file))
  } catch {
    return null
  }
}

/** 扫描列表和提交前复查使用同一套归属规则；版本或指纹不符都要单独确认。 */
function ownershipOf(skill: BundledSkill, receipt: Sidecar | null): SkillOwnership {
  if (receipt?.skill !== skill.name) return 'foreign'
  return receipt.version === skill.version && receipt.sha256 === skill.sha256 ? 'managed' : 'modified'
}

/** 扫描各技能目录：只看子目录下的 SKILL.md，其它文件一律忽略 */
export function inspectSkillInstallations(options: {
  roots: ReadonlyArray<SkillInstallRoot>
  bundled: ReadonlyArray<BundledSkill>
  /** 默认只返回与 FishBone 相关的副本（内置技能或带侧车），避免把用户上百个无关技能铺满设置页 */
  includeUnrelated?: boolean
  /** 升级自动检查及单份复核只定点读取内置同名目录，不枚举其它技能。 */
  bundledOnly?: boolean
  /** 区分未安装和已有目录不可读、链接或共享文件，不影响其它宿主。 */
  onSkipped?: (root: SkillInstallRoot) => void
}): InstalledSkill[] {
  const bundledByName = new Map(options.bundled.map((skill) => [skill.name, skill]))
  const items: InstalledSkill[] = []
  for (const root of options.roots) {
    let names: string[]
    try {
      if (!isPrivateDirectory(root.path)) {
        if (fs.lstatSync(root.path, { throwIfNoEntry: false })) options.onSkipped?.(root)
        continue
      }
      names = options.bundledOnly ? [...bundledByName.keys()] : fs.readdirSync(root.path, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() || bundledByName.has(entry.name))
        .map((entry) => entry.name)
    } catch {
      options.onSkipped?.(root)
      continue
    }
    for (const name of names) {
      if (path.basename(name) !== name || name === '.' || name === '..') continue
      const dir = path.join(root.path, name)
      const file = path.join(dir, 'SKILL.md')
      const bundled = bundledByName.get(name) ?? null
      let sidecar: Sidecar | null // 单份访问失败仅跳过该副本，保留其它扫描结果。
      let text: string
      try {
        const directory = fs.lstatSync(dir, { throwIfNoEntry: false }) // 未安装无需报错；内置同名链接需提示。
        if (!directory) continue
        if (!directory.isDirectory()) { options.onSkipped?.(root); continue }
        sidecar = readSidecar(dir)
        // 先筛归属再读入口，默认不加载其它宿主技能的正文。
        if (!options.includeUnrelated && !bundled && !sidecar) continue
        if (!isPrivateFile(file) || !isPrivateFile(path.join(dir, SKILL_SIDECAR_FILE), true)) {
          options.onSkipped?.(root)
          continue
        }
        text = fs.readFileSync(file, 'utf8')
      } catch {
        if (bundled) options.onSkipped?.(root)
        continue
      }
      const skill = readSkill(name, file, text)
      const ownership = ownershipOf(skill, sidecar)
      /* 版本落后，或版本相同但内容不同（被手改 / 装的是旧内容），都算需要更新 */
      const state: SkillState = !bundled
        ? 'no-bundled'
        : skill.version < bundled.version
          || (skill.version === bundled.version && skill.sha256 !== bundled.sha256)
          ? 'outdated'
          : skill.version > bundled.version ? 'ahead' : 'current'
      items.push({
        rootId: root.id,
        rootLabel: root.label,
        name,
        dir,
        file,
        version: skill.version,
        sha256: skill.sha256,
        bundledVersion: bundled?.version ?? null,
        ownership,
        state,
        installedAt: sidecar?.installedAt ?? null,
        appVersion: sidecar?.appVersion ?? null,
        repairReceiptSha256: ownership === 'modified' && state === 'current' && bundled && skill.version > 0 &&
          skill.sha256 === bundled.sha256 ? sidecar?.rawSha256 ?? null : null,
        updatable: ownership === 'managed' && state === 'outdated',
      })
    }
  }
  return items.sort((left, right) => left.rootId.localeCompare(right.rootId) || left.name.localeCompare(right.name))
}

export interface SkillUpdateResult {
  ok: boolean
  error?: string
  /** 更新后的副本记录，便于界面立即刷新 */
  item?: InstalledSkill
}

/**
 * 修复已确认的既有安装记录：正文必须已是内置当前内容，仅写侧车并回读。
 * 两个确认摘要分别绑定正文和原始侧车；appVersion 记录本次校验所用 App 版本。
 */
export function repairSkillReceipt(options: {
  target: InstalledSkill
  bundled: BundledSkill
  appVersion: string
  /** 用户确认时看到的正文字节摘要；缺失时拒绝修复。 */
  confirmedSha256: string
  /** 用户确认时看到的侧车原始字节摘要；缺失时拒绝修复。 */
  confirmedReceiptSha256: string
  now?: string
}): SkillUpdateResult {
  const { target, bundled, appVersion, confirmedSha256, confirmedReceiptSha256 } = options
  let receiptFd: number | undefined // 保持既有侧车句柄，避免路径替换后覆盖其它文件。
  try {
    const receiptFile = path.join(target.dir, SKILL_SIDECAR_FILE) // 只允许修改已有侧车。
    if (!confirmedSha256 || !confirmedReceiptSha256 || target.ownership !== 'modified' ||
        confirmedSha256 !== target.sha256 || confirmedReceiptSha256 !== target.repairReceiptSha256 ||
        target.name !== bundled.name || path.basename(target.dir) !== target.name ||
        target.file !== path.join(target.dir, 'SKILL.md') || !isPrivateDirectory(target.dir) ||
        !isPrivateFile(target.file) || !isPrivateFile(receiptFile) || !isPrivateFile(bundled.file)) {
      return { ok: false, error: '安装记录无法安全修复，请刷新后逐条确认' }
    }
    const current = readSkill(target.name, target.file, fs.readFileSync(target.file, 'utf8')) // 写前重新核对正文。
    const builtIn = readSkill(bundled.name, bundled.file, fs.readFileSync(bundled.file, 'utf8')) // 不信任过期内置清单。
    const sidecar = readSidecar(target.dir) // 同名且可解析的既有记录才有来源依据。
    if (current.sha256 !== confirmedSha256 || current.version !== bundled.version || current.sha256 !== bundled.sha256 ||
        builtIn.version !== bundled.version || builtIn.sha256 !== bundled.sha256 ||
        !sidecar || sidecar.rawSha256 !== confirmedReceiptSha256 || ownershipOf(current, sidecar) !== 'modified') {
      return { ok: false, error: '正文、内置技能或安装记录已经变化，请刷新后重新确认' }
    }
    const installedAt = sidecar.installedAt && Number.isFinite(Date.parse(sidecar.installedAt))
      ? sidecar.installedAt : options.now ?? new Date().toISOString() // 有效原始安装时间优先保留。
    const bytes = Buffer.from(`${JSON.stringify({ ...sidecar.data, skill: bundled.name, version: bundled.version,
      sha256: bundled.sha256, installedAt, appVersion }, null, 2)}\n`) // 未知扩展字段原样保留。
    receiptFd = fs.openSync(receiptFile, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW) // 不创建、不截断、不跟随链接。
    const stat = fs.fstatSync(receiptFd) // 句柄和目录项必须指向同一个独立普通文件。
    const entry = fs.lstatSync(receiptFile)
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== entry.dev || stat.ino !== entry.ino ||
        !isPrivateDirectory(target.dir) || !isPrivateFile(target.file) || !isPrivateFile(bundled.file) ||
        parseSidecar(fs.readFileSync(receiptFd))?.rawSha256 !== confirmedReceiptSha256 ||
        readSkill(target.name, target.file, fs.readFileSync(target.file, 'utf8')).sha256 !== confirmedSha256 ||
        readSkill(bundled.name, bundled.file, fs.readFileSync(bundled.file, 'utf8')).sha256 !== bundled.sha256) {
      return { ok: false, error: '写入前副本或安装记录已变化，请重新确认' }
    }
    // 正文和内置复核期间侧车仍可能被改动；实际写入前再次绑定原始字节及独立文件身份。
    const finalReceipt = readSidecar(target.dir) // 重新读取路径，不能复用此前的解析对象。
    const finalStat = fs.fstatSync(receiptFd) // 重新检查硬链接数，防止打开后才变成共享文件。
    const finalEntry = fs.lstatSync(receiptFile) // 目录项不得在读取期间换成另一份文件。
    if (finalReceipt?.rawSha256 !== confirmedReceiptSha256 || finalStat.nlink !== 1 ||
        !finalEntry.isFile() || finalStat.dev !== finalEntry.dev || finalStat.ino !== finalEntry.ino ||
        !isPrivateDirectory(target.dir)) {
      return { ok: false, error: '安装记录在复核期间已经变化，请重新确认' }
    }
    // 通过已校验的句柄覆盖原记录，短写时报错，禁止误报修复成功。
    if (fs.writeSync(receiptFd, bytes, 0, bytes.length, 0) !== bytes.length) throw new Error('安装记录写入不完整')
    fs.ftruncateSync(receiptFd, bytes.length)
    const receipt = readSidecar(target.dir) // 回读整个目标记录，包含扩展字段的序列化结果。
    const written = readSkill(target.name, target.file, fs.readFileSync(target.file, 'utf8')) // 正文只能读，不能写。
    if (!isPrivateDirectory(target.dir) || !isPrivateFile(target.file) ||
        receipt?.rawSha256 !== createHash('sha256').update(bytes).digest('hex') ||
        written.sha256 !== confirmedSha256 || ownershipOf(written, receipt) !== 'managed') {
      return { ok: false, error: '安装记录回读校验失败，请刷新后重试' }
    }
    return { ok: true, item: { ...target, version: written.version, sha256: written.sha256,
      bundledVersion: bundled.version, installedAt: receipt.installedAt, appVersion: receipt.appVersion,
      ownership: 'managed', state: 'current', updatable: false, repairReceiptSha256: null } }
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  } finally {
    if (receiptFd !== undefined) fs.closeSync(receiptFd)
  }
}

/**
 * 覆盖一份副本：写 SKILL.md + 侧车，写完回读校验。
 * 写坏比不写更糟，所以校验不一致直接报错，不谎报成功。
 */
export function applySkillUpdate(options: {
  target: InstalledSkill
  bundled: BundledSkill
  appVersion: string
  /** 仅桌面端逐条确认覆盖时传入用户看到的指纹，不接受对变动后的副本继续覆盖。 */
  confirmedSha256?: string
  now?: string
}): SkillUpdateResult {
  const { target, bundled, appVersion } = options
  try {
    const receiptFile = path.join(target.dir, SKILL_SIDECAR_FILE) // 记录也可能在扫描后变为链接。
    if (!isPrivateDirectory(target.dir) ||
        target.file !== path.join(target.dir, 'SKILL.md') || !isPrivateFile(target.file) || !isPrivateFile(receiptFile, true)) {
      return { ok: false, error: '技能目录或文件已变化，不能覆盖共享副本' }
    }
    // 扫描结果可能已过期：写入前重新读取侧车及入口，不能替换用户刚刚修改的内容。
    const current = readSkill(target.name, target.file, fs.readFileSync(target.file, 'utf8'))
    const sidecar = readSidecar(target.dir)
    if (target.name !== bundled.name || current.sha256 !== target.sha256 ||
        (options.confirmedSha256 !== undefined && options.confirmedSha256 !== current.sha256)) {
      return { ok: false, error: '技能副本已经变化，请刷新后重新确认' }
    }
    if (!options.confirmedSha256 && (!target.updatable || ownershipOf(current, sidecar) !== 'managed')) {
      return { ok: false, error: '技能已手改或没有匹配的侧车，请保留本地副本并手动确认更新' }
    }
    const text = fs.readFileSync(bundled.file, 'utf8')
    if (readSkill(bundled.name, bundled.file, text).sha256 !== bundled.sha256) {
      return { ok: false, error: '内置技能指纹已变化，请重新读取技能清单' }
    }
    fs.writeFileSync(target.file, text, 'utf8')
    fs.writeFileSync(
      receiptFile,
      `${JSON.stringify({
        skill: bundled.name,
        version: bundled.version,
        sha256: bundled.sha256,
        installedAt: options.now ?? new Date().toISOString(),
        appVersion,
      }, null, 2)}\n`,
      'utf8',
    )
    const written = readSkill(bundled.name, target.file, fs.readFileSync(target.file, 'utf8'))
    if (written.sha256 !== bundled.sha256) return { ok: false, error: '写入后校验不一致，请重试' }
    const receipt = readSidecar(target.dir) // 只回读目标，不重复扫描整个宿主目录。
    if (!receipt || ownershipOf(written, receipt) !== 'managed') return { ok: false, error: '安装记录校验失败，请刷新后重试' }
    return { ok: true, item: { ...target, version: written.version, sha256: written.sha256, bundledVersion: bundled.version,
      installedAt: receipt.installedAt, appVersion: receipt.appVersion, ownership: 'managed', state: 'current', updatable: false,
      repairReceiptSha256: null } }
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  }
}
