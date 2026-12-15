import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  CAPTURE_CLOSE_STATUSES, CAPTURE_KINDS,
  type CaptureApproveResult, type CaptureCloseStatus, type CaptureDraft, type CaptureItem,
  type CaptureKind, type CaptureProposal, type CloseProposal,
} from '../../shared/capture'
import type { CloseTarget } from './capture-actions'
import type { Project } from '../../shared/models'

/** 待办满时拒绝新请求而非丢旧卡；仅已处理的回执会按时间淘汰。 */
const MAX_PENDING = 100
const MAX_RECEIPTS = 200
const FILE_VERSION = 2

/** 不保存摘要和附件；历史回执只含关联标识和最终结果。 */
interface CaptureReceipt {
  clientId?: string
  proposalId: string
  status: 'approved' | 'dismissed' | 'failed'
  taskId?: string
  kind?: CaptureKind
  title?: string
  taskStatus?: string
  projectId?: string
}

interface CaptureFile {
  version: number
  items: CaptureItem[]
  receipts: CaptureReceipt[]
  /** 若上次进程在业务提交与保存回执之间退出，恢复时不能自动重放。 */
  processing: string[]
}

export interface CaptureSubmitMeta {
  clientId?: string
  source?: string
  sessionKey?: string
}

export interface CaptureSubmitResult {
  item: CaptureItem
  duplicate: boolean
}

export type CaptureApprover = (item: CaptureItem) => Promise<CaptureApproveResult>

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function optionalText(value: unknown, max: number): string | undefined {
  const cleaned = text(value, max)
  return cleaned || undefined
}

function normalizeKind(value: unknown): CaptureKind | undefined {
  return CAPTURE_KINDS.includes(value as CaptureKind) ? value as CaptureKind : undefined
}

function normalizeStatus(value: unknown): CaptureCloseStatus {
  return CAPTURE_CLOSE_STATUSES.includes(value as CaptureCloseStatus) ? value as CaptureCloseStatus : 'auto'
}

/**
 * Pending capture proposals. The inbox owns ordering, dedupe and persistence; the
 * actual FishBone write is injected so this module stays independent of the DB.
 */
export class CaptureInbox {
  private readonly file: string
  private items: CaptureItem[] = []
  /** 已处理回执与在途标识随待办原子替换，防止重复提交。 */
  private receipts: CaptureReceipt[] = []
  private readonly processing = new Set<string>()
  /** 无法读取旧文件时不可用空队列覆盖它，待用户修复并重启。 */
  private loadFailed = false
  private lastResult: CaptureApproveResult | undefined
  private readonly listeners = new Set<() => void>()

  constructor(userDataDir: string, private readonly approveItem: CaptureApprover) {
    this.file = path.join(userDataDir, 'capture-inbox.json')
    this.load()
  }

  private load(): void {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<CaptureFile>
      const rows = parsed?.items
      if (!Array.isArray(rows) || (typeof parsed.version === 'number' && parsed.version > FILE_VERSION)) {
        throw new Error('未知的队列文件格式')
      }
      this.items = rows.filter((row): row is CaptureItem => {
        if (!row || typeof row !== 'object') return false
        const candidate = row as Partial<CaptureItem>
        if (typeof candidate.id !== 'string' || typeof candidate.createdAt !== 'number') return false
        if (candidate.action === 'capture') {
          return normalizeKind(candidate.kind) !== undefined
            && typeof candidate.title === 'string' && typeof candidate.summary === 'string'
        }
        return candidate.action === 'close' && typeof candidate.id === 'string' && typeof candidate.createdAt === 'number'
      })
      if (Array.isArray(parsed.receipts)) {
        this.receipts = parsed.receipts.filter(row => row && typeof row.proposalId === 'string' &&
          (row.status === 'approved' || row.status === 'dismissed' || row.status === 'failed')).slice(-MAX_RECEIPTS)
      }
      for (const item of this.items) {
        if (parsed.processing?.includes(item.id)) {
          item.failure = '上次写入中断，请先核对业务记录，再忽略此卡。'
          item.interrupted = true
        } else if (parsed.version !== FILE_VERSION) {
          item.failure = '旧版提议未绑定目标，请忽略此卡并重新提交。'
          item.interrupted = true
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.loadFailed = true
        this.items = []
        console.warn('[capture] 读取待确认队列失败:', (error as Error).message)
      }
    }
  }

  /** 保存整份队列及最近回执。返回失败时调用方不得宣称新提议已入队。 */
  private persist(): boolean {
    const data: CaptureFile = { version: FILE_VERSION, items: this.items, receipts: this.receipts, processing: [...this.processing] }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const temp = `${this.file}.tmp`
      fs.writeFileSync(temp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(temp, this.file)
      return true
    } catch (error) {
      console.warn('[capture] 保存待确认队列失败:', (error as Error).message)
      return false
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try { listener() } catch (error) { console.warn('[capture] listener failed:', (error as Error).message) }
    }
  }

  /** 先查重、再检查容量；已确认接收的卡片永远不会被新卡挤掉。 */
  private enqueue(item: CaptureItem): CaptureSubmitResult {
    if (this.loadFailed) throw new Error('待确认队列读取失败，已停止接收提议，请检查队列文件后重启。')
    const duplicate = this.items.find(row => row.clientId === item.clientId && row.project === item.project && (
      item.action === 'capture'
        ? row.action === 'capture' && row.kind === item.kind && row.title === item.title && row.summary === item.summary && row.docGroup === item.docGroup
        : row.action === 'close' && row.taskId === item.taskId && row.targetStatus === item.targetStatus &&
          row.expectedStatus === item.expectedStatus && row.title === item.title
    ))
    if (duplicate) return { item: duplicate, duplicate: true }
    if (this.items.length >= MAX_PENDING) throw new Error('待确认队列已满，请先处理已有提议后再提交')
    this.items.push(item)
    if (!this.persist()) {
      this.items.pop()
      throw new Error('无法保存待确认队列，提议未提交')
    }
    this.emit()
    return { item, duplicate: false }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  snapshot(): CaptureItem[] {
    return this.items.map((item) => ({ ...item }))
  }

  count(): number {
    return this.items.length
  }

  result(): CaptureApproveResult | undefined {
    return this.lastResult
  }

  clearResult(): void {
    this.lastResult = undefined
    this.emit()
  }

  /** 仅允许按原凭证查单个提议。未找到与不属于该凭证统一返回 undefined。 */
  status(proposalId: string, clientId?: string) {
    const item = this.items.find(row => row.id === proposalId && row.clientId === clientId)
    if (item) return {
      proposalId, status: item.failure ? 'failed' : 'pending', projectId: item.project,
      // 磁盘错误可能含本机路径；详细原因只在桌面确认窗口显示。
      ...(item.failure ? { message: '请在 FishBone 确认卡查看原因，勿重复提交。' } : {}),
    }
    const receipt = this.receipts.find(row => row.proposalId === proposalId && row.clientId === clientId)
    if (!receipt) return undefined
    const { clientId: _owner, ...result } = receipt
    return result.status === 'failed' ? { ...result, message: '上次写入结果未知，请核对记录，勿重复提交。' } : result
  }

  /** 使用已解析项目保存收录草稿，项目 ID 不经过自由文本裁剪。 */
  submitCapture(input: Record<string, unknown>, project: Project, meta: CaptureSubmitMeta = {}): CaptureSubmitResult {
    const kind = normalizeKind(input.kind)
    if (!kind) throw new Error('kind 只能是 requirement / bug / inspiration / document')
    const title = text(input.title, 120)
    if (!title) throw new Error('请提供 title')
    const summary = text(input.summary, 4000)
    if (!summary) throw new Error('请提供 summary')
    const draft: CaptureDraft = {
      kind,
      title,
      summary,
      project: project.id,
      docGroup: optionalText(input.docGroup, 80),
      priority: optionalText(input.priority, 8)?.toUpperCase(),
      severity: optionalText(input.severity, 16)?.toLowerCase(),
      repro: optionalText(input.repro, 4000),
      environment: optionalText(input.environment, 2000),
      acceptance: optionalText(input.acceptance, 4000),
    }
    const item: CaptureProposal = {
      ...draft,
      projectName: project.name,
      clientId: meta.clientId,
      action: 'capture',
      id: randomUUID(),
      createdAt: Date.now(),
      source: meta.source || optionalText(input.source, 80),
      sessionKey: optionalText(input.sessionKey, 200) || meta.sessionKey,
    }
    return this.enqueue(item)
  }

  /** 关闭提议仅采用主进程解析的任务快照，不保留模糊关键词作为后备目标。 */
  submitClose(input: Record<string, unknown>, target: CloseTarget, meta: CaptureSubmitMeta = {}): CaptureSubmitResult {
    const item: CloseProposal = {
      ...target,
      clientId: meta.clientId,
      status: normalizeStatus(input.status),
      summary: optionalText(input.summary, 2000),
      action: 'close',
      id: randomUUID(),
      createdAt: Date.now(),
      source: meta.source || optionalText(input.source, 80),
      sessionKey: optionalText(input.sessionKey, 200) || meta.sessionKey,
    }
    return this.enqueue(item)
  }

  update(id: string, patch: Record<string, unknown>): CaptureItem | undefined {
    const item = this.items.find((row) => row.id === id)
    if (!item || item.interrupted || this.processing.has(id)) return undefined
    // 仅确认前编辑摘要；保存和广播由紧接着的 approve 一次完成。
    if (item.action === 'capture' && patch.summary !== undefined) item.summary = text(patch.summary, 4000) || item.summary
    return { ...item }
  }

  /** 成功或忽略时将待办替换为最小回执。忽略保存失败时保留原卡。 */
  private finish(item: CaptureItem, result?: CaptureApproveResult): boolean {
    const previous = this.items
    const receipts = this.receipts
    const receipt: CaptureReceipt = {
      clientId: item.clientId, proposalId: item.id, projectId: item.project,
      // 忽略中断卡只能清理界面，不能据此断言崩溃前没有写入。
      status: result ? 'approved' : item.interrupted ? 'failed' : 'dismissed', taskId: result?.taskId, kind: result?.kind,
      title: result?.title, taskStatus: result?.status,
    }
    this.items = previous.filter(row => row.id !== item.id)
    this.receipts = [...receipts, receipt].slice(-MAX_RECEIPTS)
    // 业务已写入时不能回滚成待办；磁盘保留的在途标识会阻止重启后重复写入。
    if (!this.persist() && !result) {
      this.items = previous
      this.receipts = receipts
      item.failure = '忽略失败，请检查存储空间后重试。'
      this.emit()
      return false
    }
    this.lastResult = result
    this.emit()
    return true
  }

  async approve(id: string): Promise<CaptureApproveResult> {
    const item = this.items.find((row) => row.id === id)
    if (!item) return { ok: false, message: '这条提议已经不存在' }
    if (item.interrupted) return { ok: false, message: item.failure }
    if (this.processing.has(id)) return { ok: false, message: '正在写入，请勿重复确认' }
    this.processing.add(id)
    let result: CaptureApproveResult
    try {
      if (!this.persist()) throw new Error('无法保存确认状态，请检查存储空间后重试。')
      result = await this.approveItem(item)
    } catch (error) {
      result = { ok: false, message: (error as Error).message }
    } finally {
      this.processing.delete(id)
    }
    if (result.ok) this.finish(item, result)
    else {
      item.failure = result.message || '写入失败'
      this.persist()
      this.emit()
    }
    return result
  }

  dismiss(id: string): boolean {
    const item = this.items.find(row => row.id === id)
    return !!item && !this.processing.has(id) && this.finish(item)
  }
}
