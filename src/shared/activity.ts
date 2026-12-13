export type ActivityDomain = 'knowledge' | 'version' | 'task' | 'inspiration' | 'project' | 'materials' | 'other'
export type ActivitySubject =
  | 'vault'
  | 'folder'
  | 'document'
  | 'version'
  | 'build'
  | 'task'
  | 'inspiration'
  | 'project'
  | 'material'
  | 'other'
export type ActivityAction = 'read' | 'create' | 'bind' | 'update' | 'append' | 'move' | 'delete' | 'import'
export type ActivityPhase = 'started' | 'succeeded' | 'failed' | 'partial' | 'unknown'
export interface ActivityItem {
  id: string
  source: 'mcp' | 'gui'
  sessionId: string
  projectId: string | null
  resourceKey: string | null
  domain: ActivityDomain
  subject: ActivitySubject
  action: ActivityAction
  phase: ActivityPhase
  startedAt: number
  updatedAt: number
  /** 发起方：MCP 凭证名或「桌面端」 */
  client: string | null
}
/** Details available only to the desktop call-records list. */
export type KnowledgeOperation = 'read_document' | 'list_documents' | 'search_documents'
export interface CallRecordDetails {
  knowledgeOperation: KnowledgeOperation
  documentPath?: string
}
export interface CallRecord extends ActivityItem {
  knowledgeOperation: KnowledgeOperation | null
  documentPath: string | null
  /** Raw resource id/path used by the call-records page to open the target; null for old records. */
  resourceId: string | null
}

export interface CallRecordQuery {
  client?: string | null
  since?: number
  /** 省略时查询全部项目，null 查询没有关联项目的记录。 */
  projectId?: string | null
  /** 按动作类型筛选（read / create / update / delete 等），省略查全部 */
  action?: string
  /** 分页：每页条数（默认 200，上限 500）与偏移量；省略 offset = 从头取 */
  limit?: number
  offset?: number
}

/** 明细分页查询结果：items 为当前页，total 为同条件总条数（用于滚动加载判断） */
export interface CallRecordPage {
  items: CallRecord[]
  total: number
}

/** 调用统计的筛选条件；都省略 = 全部 */
export interface CallStatsQuery {
  /** 起止时间（毫秒时间戳），按本地日历日包含 */
  since?: number
  until?: number
  /** 省略查全部；null 只查没关联项目的 */
  projectId?: string | null
  client?: string
  /** day（默认）= 天表；hour = 小时表，用于「今天」的 24 小时曲线 */
  granularity?: 'day' | 'hour'
}

export interface CallStatsTotals {
  total: number
  ok: number
  failed: number
  partial: number
  durationMs: number
}

export interface CallStats extends CallStatsTotals {
  /** 出现过几个不同凭证（不含桌面端空值） */
  clients: number
  byDomain: Array<CallStatsTotals & { key: string }>
  byAction: Array<CallStatsTotals & { key: string }>
  /** 按本地日，key = YYYY-MM-DD，升序 */
  byDay: Array<CallStatsTotals & { key: string }>
  /** 按「日 × 领域」，用于曲线图；key = YYYY-MM-DD */
  byDayDomain: Array<CallStatsTotals & { key: string; domain: string }>
  /** 按「日 × 动作」，用于曲线图；key = YYYY-MM-DD */
  byDayAction: Array<CallStatsTotals & { key: string; action: string }>
  /** 按项目，key = projectId（空串表示没关联项目的记录），按次数降序 */
  byProject: Array<CallStatsTotals & { key: string }>
  /** 按「项目 × 领域」，用于项目表的领域列；key = projectId */
  byProjectDomain: Array<CallStatsTotals & { key: string; domain: string }>
  /** 按「项目 × 动作」，用于项目表的动作列；key = projectId */
  byProjectAction: Array<CallStatsTotals & { key: string; action: string }>
}

export interface ActivitySnapshot {
  cursor: number
  active: ActivityItem[]
  recent: ActivityItem[]
  activeSessions: number
}
