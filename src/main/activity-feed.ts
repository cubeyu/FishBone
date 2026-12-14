import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { petVersionLabel, type PetVersionCreated } from '../shared/pet-version'
import type {
  ActivityAction,
  ActivityDomain,
  ActivityItem,
  ActivityPhase,
  ActivitySnapshot,
  ActivitySubject,
  CallRecord,
  CallRecordDetails,
  CallRecordQuery,
  CallStats,
  CallStatsQuery,
  CallStatsTotals,
} from '../shared/activity'

export interface ActivityDescriptor {
  domain: ActivityDomain
  subject: ActivitySubject
  action: ActivityAction
  projectId?: string | null
  /** Trusted resource identity used to compute the opaque activity key. */
  resource?: string
  /** 发起这次操作的客户端名（MCP 凭证名或「桌面端」），用于调用记录筛选 */
  client?: string | null
}
export type ActivityOutcome = Exclude<ActivityPhase, 'started' | 'unknown'>
const LEASE_MS = 60_000

/** 本地日历日的 YYYY-MM-DD（统计按本地天分桶，不是 UTC） */
/** 本地小时的 YYYY-MM-DD HH（两位小时，便于字符串排序） */
export function hourKey(time: number): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${dayKey(time)} ${pad(new Date(time).getHours())}`
}

export function dayKey(time: number): string {
  const date = new Date(time)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
const RECENT_LIMIT = 200
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const itemColumns =
  'id, source, sessionId, projectId, resourceKey, domain, subject, action, phase, startedAt, updatedAt, client'
export const emptyActivitySnapshot = (): ActivitySnapshot => ({
  cursor: 0,
  active: [],
  recent: [],
  activeSessions: 0,
})

/** A profile-local SQLite feed. Changes coalesce by operation id. seq is monotonic even after pruning. */
export class ActivityFeed {
  private readonly db: Database.Database
  private readonly key: Buffer
  readonly sessionId = randomUUID()
  constructor(
    directory: string,
    readonly source: ActivityItem['source'],
  ) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const Sqlite = require('better-sqlite3') as typeof Database
    const filename = path.join(directory, 'activity.sqlite')
    closeSync(openSync(filename, 'a', 0o600))
    this.db = new Sqlite(filename, { timeout: 400 })
    this.db.pragma('journal_mode = WAL')
    this.db
      .exec(`CREATE TABLE IF NOT EXISTS feed_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), cursor INTEGER NOT NULL, secret BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, source TEXT NOT NULL,
        sessionId TEXT NOT NULL, projectId TEXT, resourceKey TEXT, domain TEXT NOT NULL, subject TEXT NOT NULL, action TEXT NOT NULL,
        phase TEXT NOT NULL, startedAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, leaseUntil INTEGER NOT NULL, client TEXT,
        resourceId TEXT);
      CREATE INDEX IF NOT EXISTS operations_lease ON operations(phase,leaseUntil);
      CREATE TABLE IF NOT EXISTS activity_changes AS SELECT seq,${itemColumns} FROM operations WHERE 0;
      CREATE UNIQUE INDEX IF NOT EXISTS changes_cursor ON activity_changes(seq);
      CREATE TABLE IF NOT EXISTS version_notices(seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, version TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS call_record_details(id TEXT PRIMARY KEY NOT NULL, knowledgeOperation TEXT NOT NULL, documentPath TEXT);
      CREATE TABLE IF NOT EXISTS activity_daily_stats(
        day TEXT NOT NULL, source TEXT NOT NULL, client TEXT, projectId TEXT,
        domain TEXT NOT NULL, action TEXT NOT NULL,
        total INTEGER NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, partial INTEGER NOT NULL DEFAULT 0,
        durationMs INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(day, source, client, projectId, domain, action));
      CREATE INDEX IF NOT EXISTS activity_daily_stats_day ON activity_daily_stats(day);
      CREATE TABLE IF NOT EXISTS activity_hourly_stats(
        hour TEXT NOT NULL, source TEXT NOT NULL, client TEXT, projectId TEXT,
        domain TEXT NOT NULL, action TEXT NOT NULL,
        total INTEGER NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, partial INTEGER NOT NULL DEFAULT 0,
        durationMs INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(hour, source, client, projectId, domain, action));
      CREATE INDEX IF NOT EXISTS activity_hourly_stats_hour ON activity_hourly_stats(hour);
      CREATE TRIGGER IF NOT EXISTS purge_call_record_details AFTER DELETE ON operations BEGIN
        DELETE FROM call_record_details WHERE id=OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS purge_version_notice AFTER DELETE ON operations BEGIN
        DELETE FROM version_notices WHERE id=OLD.id;
      END;`)
    // 旧库补 client 列，并按最新列集重建触发器（changes 表也要补列，否则 SELECT 会缺字段）
    const columns = this.db.prepare('PRAGMA table_info(operations)').all() as Array<{ name: string }>
    if (!columns.some((column) => column.name === 'client')) {
      this.db.exec('ALTER TABLE operations ADD COLUMN client TEXT')
    }
    if (!columns.some((column) => column.name === 'resourceId')) {
      this.db.exec('ALTER TABLE operations ADD COLUMN resourceId TEXT')
    }
    /* statsed：这条明细是否已计入天 / 小时统计。记在明细上比记「回填水位」可靠：
       两个进程并发 bump / 回填都靠 SQLite 写锁串行，同一行不会被计两次。 */
    if (!columns.some((column) => column.name === 'statsed')) {
      this.db.exec('ALTER TABLE operations ADD COLUMN statsed INTEGER NOT NULL DEFAULT 0')
      this.db.exec('CREATE INDEX IF NOT EXISTS operations_statsed ON operations(statsed)')
    }
    const changeColumns = this.db.prepare('PRAGMA table_info(activity_changes)').all() as Array<{ name: string }>
    if (!changeColumns.some((column) => column.name === 'client')) {
      this.db.exec('ALTER TABLE activity_changes ADD COLUMN client TEXT')
    }
    this.db.exec(`DROP TRIGGER IF EXISTS track_start;
      DROP TRIGGER IF EXISTS track_finish;
      CREATE TRIGGER track_start AFTER INSERT ON operations BEGIN
        INSERT INTO activity_changes SELECT seq,${itemColumns} FROM operations WHERE id=NEW.id;
      END;
      CREATE TRIGGER track_finish AFTER UPDATE OF seq ON operations BEGIN
        INSERT INTO activity_changes SELECT seq,${itemColumns} FROM operations WHERE id=NEW.id;
      END;`)
    this.db.prepare('INSERT OR IGNORE INTO feed_meta VALUES(1,0,?)').run(randomBytes(32))
    this.key = (this.db.prepare('SELECT secret FROM feed_meta').get() as { secret: Buffer }).secret
    this.repairStats()
    this.backfillStats()
  }
  /**
   * v0.14.0～v0.18.1 的 bump 语句列数不匹配（11 列 10 值），finish() 每次都整事务回滚：
   * 明细卡在 unknown，天 / 小时统计再没写入过；而回填没有一次性标记，又被每个 MCP 请求重跑，
   * 小时表里堆了大量重复行。这里做一次带标记的修复：
   * - 只清理「明细还留着」的日期范围，更早的历史统计保留（明细已滚掉的区间无法重建）
   * - 用现存明细重建两张表；当时的 unknown 都是 bump 抛错的已完成调用，计入成功
   * - 全部现存明细标记 statsed=1，之后交给增量回填与实时 bump
   */
  private repairStats(): void {
    this.db.exec(`CREATE TABLE IF NOT EXISTS stats_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), backfilled INTEGER NOT NULL DEFAULT 0, repaired INTEGER NOT NULL DEFAULT 0)`)
    const metaColumns = this.db.prepare('PRAGMA table_info(stats_meta)').all() as Array<{ name: string }>
    if (!metaColumns.some((column) => column.name === 'repaired')) {
      this.db.exec('ALTER TABLE stats_meta ADD COLUMN repaired INTEGER NOT NULL DEFAULT 0')
    }
    if (!this.db.prepare('SELECT 1 FROM stats_meta WHERE singleton=1').get()) {
      this.db.prepare('INSERT INTO stats_meta(singleton,backfilled,repaired) VALUES(1,0,0)').run()
    }
    const pending = () => !(this.db.prepare('SELECT repaired FROM stats_meta WHERE singleton=1').get() as { repaired: number }).repaired
    if (!pending()) return
    this.db
      .transaction(() => {
        /* 并发进程可能已经修完，事务内再确认一次 */
        if (!pending()) return
        const first = this.db
          .prepare("SELECT MIN(date(updatedAt/1000,'unixepoch','localtime')) AS day FROM operations WHERE phase<>'started'")
          .get() as { day: string | null }
        if (first.day) {
          /* 最早那天明细可能已被 7 天滚动删掉一部分，重建会低估——保留它的旧统计，只重建完整覆盖的日子 */
          this.db.prepare('DELETE FROM activity_daily_stats WHERE day > ?').run(first.day)
          this.db.prepare('DELETE FROM activity_hourly_stats WHERE hour >= ?').run(first.day)
          /* unknown 是本 bug 造成的「已完成但结果丢失」，统一计入成功 */
          this.db
            .prepare(
              `INSERT INTO activity_daily_stats
                (day,source,client,projectId,domain,action,total,ok,failed,partial,durationMs)
               SELECT strftime('%Y-%m-%d', updatedAt/1000, 'unixepoch', 'localtime'), source, COALESCE(client,''), COALESCE(projectId,''), domain, action,
                 COUNT(*), SUM(phase IN ('succeeded','unknown')), SUM(phase='failed'), SUM(phase='partial'), SUM(MAX(0, updatedAt-startedAt))
               FROM operations WHERE phase<>'started' AND date(updatedAt/1000,'unixepoch','localtime') > ?
               GROUP BY 1,2,3,4,5,6`,
            )
            .run(first.day)
          this.db
            .prepare(
              `INSERT INTO activity_hourly_stats
                (hour,source,client,projectId,domain,action,total,ok,failed,partial,durationMs)
               SELECT strftime('%Y-%m-%d %H', updatedAt/1000, 'unixepoch', 'localtime'), source, COALESCE(client,''), COALESCE(projectId,''), domain, action,
                 COUNT(*), SUM(phase IN ('succeeded','unknown')), SUM(phase='failed'), SUM(phase='partial'), SUM(MAX(0, updatedAt-startedAt))
               FROM operations WHERE phase<>'started'
               GROUP BY 1,2,3,4,5,6`,
            )
            .run()
          this.db.prepare("UPDATE operations SET statsed=1 WHERE phase<>'started'").run()
        }
        this.db.prepare('UPDATE stats_meta SET repaired=1, backfilled=1 WHERE singleton=1').run()
      })
      .immediate()
  }
  /**
   * 把还没计入统计的明细补进天 / 小时表。
   * 靠明细上的 statsed 标记去重：finish() 实时 bump 时同一事务里置 1，
   * 这里只捞 statsed=0 的行，多进程 / 每请求新建实例都重复执行也不会重复计。
   */
  private backfillStats(): void {
    const pending = (this.db.prepare("SELECT COUNT(*) AS n FROM operations WHERE phase<>'started' AND statsed=0").get() as { n: number }).n
    if (pending === 0) return
    this.db
      .transaction(() => {
        const ids = this.db
          .prepare("SELECT id FROM operations WHERE phase<>'started' AND statsed=0")
          .all() as Array<{ id: string }>
        if (!ids.length) return
        const placeholders = ids.map(() => '?').join(',')
        const mark = () => this.db.prepare(`UPDATE operations SET statsed=1 WHERE id IN (${placeholders})`).run(...ids.map((row) => row.id))
        this.db
          .prepare(`INSERT INTO activity_daily_stats(day,source,client,projectId,domain,action,total,ok,failed,partial,durationMs)
             SELECT strftime('%Y-%m-%d', updatedAt/1000, 'unixepoch', 'localtime'), source, COALESCE(client,''), COALESCE(projectId,''), domain, action,
               COUNT(*), SUM(phase='succeeded'), SUM(phase='failed'), SUM(phase='partial'), SUM(MAX(0, updatedAt-startedAt))
             FROM operations WHERE id IN (${placeholders})
             GROUP BY 1,2,3,4,5,6
             ON CONFLICT(day,source,client,projectId,domain,action) DO UPDATE SET
               total=total+excluded.total, ok=ok+excluded.ok, failed=failed+excluded.failed,
               partial=partial+excluded.partial, durationMs=durationMs+excluded.durationMs`)
          .run(...ids.map((row) => row.id))
        this.db
          .prepare(`INSERT INTO activity_hourly_stats(hour,source,client,projectId,domain,action,total,ok,failed,partial,durationMs)
             SELECT strftime('%Y-%m-%d %H', updatedAt/1000, 'unixepoch', 'localtime'), source, COALESCE(client,''), COALESCE(projectId,''), domain, action,
               COUNT(*), SUM(phase='succeeded'), SUM(phase='failed'), SUM(phase='partial'), SUM(MAX(0, updatedAt-startedAt))
             FROM operations WHERE id IN (${placeholders})
             GROUP BY 1,2,3,4,5,6
             ON CONFLICT(hour,source,client,projectId,domain,action) DO UPDATE SET
               total=total+excluded.total, ok=ok+excluded.ok, failed=failed+excluded.failed,
               partial=partial+excluded.partial, durationMs=durationMs+excluded.durationMs`)
          .run(...ids.map((row) => row.id))
        mark()
      })
      .immediate()
  }
  private seq(): number {
    return (
      this.db.prepare('UPDATE feed_meta SET cursor=cursor+1 RETURNING cursor').get() as {
        cursor: number
      }
    ).cursor
  }
  private resource(
    key: string | undefined,
    projectId: string | null,
    subject: ActivitySubject,
  ): string | null {
    return key
      ? createHmac('sha256', this.key)
          .update(JSON.stringify([projectId, subject, key]))
          .digest('hex')
      : null
  }
  start(descriptor: ActivityDescriptor, now = Date.now()): string {
    const id = randomUUID()
    const projectId =
      descriptor.projectId && UUID.test(descriptor.projectId) ? descriptor.projectId : null
    this.db
      .transaction(() => {
        const seq = this.seq()
        this.db
          .prepare(`INSERT INTO operations
            (id,seq,source,sessionId,projectId,resourceKey,domain,subject,action,phase,startedAt,updatedAt,leaseUntil,client,resourceId)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(
            id,
            seq,
            this.source,
            this.sessionId,
            projectId,
            this.resource(descriptor.resource, projectId, descriptor.subject),
            descriptor.domain,
            descriptor.subject,
            descriptor.action,
            'started',
            now,
            now,
            now + LEASE_MS,
            descriptor.client ?? null,
            descriptor.resource ?? null,
          )
        if (seq % 64 < 2) {
          this.db
            .prepare(
              `DELETE FROM operations WHERE phase<>'started' AND (updatedAt<? OR seq < (SELECT seq FROM operations ORDER BY seq DESC LIMIT 1 OFFSET 4095))`,
            )
            .run(now - 7 * 86400000)
          this.db
            .prepare('DELETE FROM activity_changes WHERE updatedAt<? OR seq<?')
            .run(now - 7 * 86400000, seq - 8192)
        }
      })
      .immediate()
    return id
  }
  renew(id: string, now = Date.now()): void {
    this.db
      .prepare("UPDATE operations SET leaseUntil=? WHERE id=? AND sessionId=? AND phase='started'")
      .run(now + LEASE_MS, id, this.sessionId)
  }
  finish(
    id: string,
    phase: ActivityOutcome,
    resource?: string,
    now = Date.now(),
    project?: string,
    committedVersion?: unknown,
    details?: CallRecordDetails,
  ): void {
    this.db
      .transaction(() => {
        const row = this.db
          .prepare(
            "SELECT projectId,domain,subject,action,startedAt,client FROM operations WHERE id=? AND sessionId=? AND phase IN ('started','unknown')",
          )
          .get(id, this.sessionId) as
            | (Pick<ActivityItem, 'projectId' | 'domain' | 'subject' | 'action'> & { startedAt: number; client: string | null })
            | undefined
        if (!row) return
        const projectId = project && UUID.test(project) ? project : row.projectId
        const seq = this.seq()
        this.db
          .prepare(
            `UPDATE operations SET seq=?,phase=?,updatedAt=?,leaseUntil=0,projectId=?,resourceKey=COALESCE(?,resourceKey),resourceId=COALESCE(?,resourceId) WHERE id=?`,
          )
          .run(seq, phase, now, projectId, this.resource(resource, projectId, row.subject), resource ?? null, id)
        if (details) {
          const documentPath = phase === 'succeeded' && details.knowledgeOperation === 'read_document'
            ? details.documentPath ?? null
            : null
          this.db.prepare('INSERT INTO call_record_details (id, knowledgeOperation, documentPath) VALUES (?, ?, ?)')
            .run(id, details.knowledgeOperation, documentPath)
        }
        if (phase === 'succeeded' && row.domain === 'version' && row.subject === 'version' && row.action === 'create') {
          const version = petVersionLabel(committedVersion)
          if (version) this.db.prepare('INSERT INTO version_notices(seq,id,version) VALUES(?,?,?)').run(seq, id, version)
        }
        /* 预聚合进日统计：和明细同一事务写入，但明细被清理 / 滚动删除时统计不受影响 */
        this.bumpDailyStats({
          at: now,
          projectId,
          domain: row.domain,
          action: row.action,
          phase,
          durationMs: Math.max(0, now - row.startedAt),
          client: row.client,
        })
        /* 同一事务里标记已计入，避免任何回填路径再把这条计一遍 */
        this.db.prepare('UPDATE operations SET statsed=1 WHERE id=?').run(id)
      })
      .immediate()
  }
  /**
   * 一行 upsert，MCP / 桌面端两个进程并发写也不会丢数。
   * 同时写天与小时两张表：天表给 7 天 / 全部视图，小时表给「今天」的 24 小时曲线。
   */
  private bumpDailyStats(input: {
    at: number; projectId: string | null; domain: string; action: string; phase: string; durationMs: number; client: string | null
  }): void {
    const ok = input.phase === 'succeeded' ? 1 : 0
    const failed = input.phase === 'failed' ? 1 : 0
    const partial = input.phase === 'partial' ? 1 : 0
    /* 主键含可空列：SQLite 里 NULL 互不相等，ON CONFLICT 永远不命中，
       空值必须归一成空串，否则同桶每次调用都新增一行（行数膨胀但总数仍对） */
    const client = input.client ?? ''
    const projectId = input.projectId ?? ''
    const columns = 'source,client,projectId,domain,action,total,ok,failed,partial,durationMs'
    const bump = (table: 'activity_daily_stats' | 'activity_hourly_stats', bucket: string, column: 'day' | 'hour') =>
      this.db
        .prepare(
          `INSERT INTO ${table}(${column},${columns})
           VALUES(?,?,?,?,?,?,1,?,?,?,?)
           ON CONFLICT(${column},source,client,projectId,domain,action) DO UPDATE SET
             total=total+1, ok=ok+excluded.ok, failed=failed+excluded.failed, partial=partial+excluded.partial, durationMs=durationMs+excluded.durationMs`,
        )
        .run(bucket, this.source, client, projectId, input.domain, input.action, ok, failed, partial, input.durationMs)
    bump('activity_daily_stats', dayKey(input.at), 'day')
    bump('activity_hourly_stats', hourKey(input.at), 'hour')
  }
  private expire(now: number): void {
    const stale = this.db
      .prepare("SELECT id FROM operations WHERE phase='started' AND leaseUntil<?")
      .all(now) as { id: string }[]
    if (!stale.length) return
    this.db
      .transaction(() => {
        const update = this.db.prepare(
          "UPDATE operations SET phase='unknown',seq=?,updatedAt=? WHERE id=? AND phase='started' AND leaseUntil<?",
        )
        for (const { id } of stale) update.run(this.seq(), now, id, now)
      })
      .immediate()
  }
  /** Atomic snapshot. Polling consumers skip payload generation when their cursor is current. */
  snapshot(after?: number, now = Date.now()): ActivitySnapshot | null {
    this.expire(now)
    return this.db.transaction(() => {
      const { cursor } = this.db.prepare('SELECT cursor FROM feed_meta').get() as { cursor: number }
      if (after === cursor) return null
      const active = this.db
        .prepare(`SELECT ${itemColumns} FROM operations WHERE phase='started' ORDER BY seq DESC`)
        .all() as ActivityItem[]
      const recent = this.db
        .prepare(
          `SELECT ${itemColumns} FROM operations WHERE phase<>'started' ORDER BY seq DESC LIMIT ?`,
        )
        .all(RECENT_LIMIT) as ActivityItem[]
      return {
        cursor,
        active,
        recent,
        activeSessions: new Set(active.filter((a) => a.source === 'mcp').map((a) => a.sessionId)).size,
      }
    })()
  }
  /** For incremental local readers, including short-lived independent clients. */
  since(cursor: number, limit = 256): Array<ActivityItem & { seq: number }> {
    return this.db
      .prepare(`SELECT seq,${itemColumns} FROM activity_changes WHERE seq>? ORDER BY seq LIMIT ?`)
      .all(cursor, Math.min(1024, Math.max(1, limit))) as Array<ActivityItem & { seq: number }>
  }
  versionWatermark(): number {
    return (this.db.prepare('SELECT cursor FROM feed_meta').get() as { cursor: number }).cursor
  }
  versionNoticesAfter(after: number, through: number): PetVersionCreated[] {
    return this.db.prepare('SELECT id,version FROM version_notices WHERE seq>? AND seq<=? ORDER BY seq')
      .all(after, through) as PetVersionCreated[]
  }
  /** 调用记录列表：先按项目、凭证和起始时间筛选，再取最新的已结束操作。 */
  /**
   * 调用统计：读预聚合的日统计表，不依赖明细是否还在。
   * 可按时间（since/until）、项目、凭证筛；返回总量、成功率、耗时和按领域 / 动作 / 日期的分布。
   */
  stats(options: CallStatsQuery = {}): CallStats {
    /* hourly：查小时表（「今天」的 24 小时曲线）；否则查天表 */
    const byHour = options.granularity === 'hour'
    const table = byHour ? 'activity_hourly_stats' : 'activity_daily_stats'
    const bucket = byHour ? 'hour' : 'day'
    const where: string[] = []
    const params: Array<string | number> = []
    const { since, until, projectId, client } = options
    if (since !== undefined) { where.push(`${bucket} >= ?`); params.push(byHour ? hourKey(since) : dayKey(since)) }
    if (until !== undefined) { where.push(`${bucket} <= ?`); params.push(byHour ? `${hourKey(until)}~` : dayKey(until)) }
    if (projectId === null) where.push("COALESCE(projectId,'') = ''")
    else if (projectId !== undefined) { where.push("COALESCE(projectId,'') = ?"); params.push(projectId) }
    if (client) { where.push("COALESCE(client,'') = ?"); params.push(client) }
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const sum = (rows: Array<Record<string, number>>) => rows.reduce<CallStatsTotals>((acc, row) => ({
      total: acc.total + row.total,
      ok: acc.ok + row.ok,
      failed: acc.failed + row.failed,
      partial: acc.partial + row.partial,
      durationMs: acc.durationMs + row.durationMs,
    }), { total: 0, ok: 0, failed: 0, partial: 0, durationMs: 0 })
    /* GROUP BY 的列必须用聚合函数求和，否则 SQLite 只返回组内任意一行 */
    const aggregate = 'SUM(total) AS total, SUM(ok) AS ok, SUM(failed) AS failed, SUM(partial) AS partial, SUM(durationMs) AS durationMs'
    const byDimension = (column: 'domain' | 'action' | 'day' | 'hour') =>
      (this.db
        .prepare(`SELECT ${column} AS key, ${aggregate} FROM ${table} ${filter} GROUP BY ${column} ORDER BY total DESC`)
        .all(...params) as Array<Record<string, number>>)
      .map((row) => ({ key: String(row.key), ...sum([row]) }))
    const clients = (this.db
      .prepare(`SELECT DISTINCT client FROM ${table} ${filter ? `${filter} AND` : 'WHERE'} COALESCE(client,'') <> ''`)
      .all(...params) as Array<{ client: string }>).length
    const total = sum(this.db
      .prepare(`SELECT total, ok, failed, partial, durationMs FROM ${table} ${filter}`)
      .all(...params) as Array<Record<string, number>>)
    return {
      ...total,
      clients,
      byDomain: byDimension('domain'),
      byAction: byDimension('action'),
      byDay: byDimension(byHour ? 'hour' : 'day').sort((a, b) => a.key.localeCompare(b.key)),
      byDayDomain: (this.db
        .prepare(`SELECT ${bucket} AS key, domain, ${aggregate} FROM ${table} ${filter} GROUP BY ${bucket}, domain ORDER BY ${bucket}`)
        .all(...params) as Array<Record<string, string | number>>)
        .map((row) => ({ key: String(row.key), domain: String(row.domain), ...sum([row as Record<string, number>]) })),
      byDayAction: (this.db
        .prepare(`SELECT ${bucket} AS key, action, ${aggregate} FROM ${table} ${filter} GROUP BY ${bucket}, action ORDER BY ${bucket}`)
        .all(...params) as Array<Record<string, string | number>>)
        .map((row) => ({ key: String(row.key), action: String(row.action), ...sum([row as Record<string, number>]) })),
      byProjectDomain: (this.db
        .prepare(`SELECT COALESCE(projectId,'') AS key, domain, ${aggregate} FROM ${table} ${filter} GROUP BY COALESCE(projectId,''), domain`)
        .all(...params) as Array<Record<string, string | number>>)
        .map((row) => ({ key: String(row.key), domain: String(row.domain), ...sum([row as Record<string, number>]) })),
      byProjectAction: (this.db
        .prepare(`SELECT COALESCE(projectId,'') AS key, action, ${aggregate} FROM ${table} ${filter} GROUP BY COALESCE(projectId,''), action`)
        .all(...params) as Array<Record<string, string | number>>)
        .map((row) => ({ key: String(row.key), action: String(row.action), ...sum([row as Record<string, number>]) })),
      byProject: (this.db
        .prepare(`SELECT COALESCE(projectId,'') AS key, ${aggregate} FROM ${table} ${filter} GROUP BY COALESCE(projectId,'') ORDER BY total DESC`)
        .all(...params) as Array<Record<string, number | string>>)
        .map((row) => ({ key: String(row.key), ...sum([row as Record<string, number>]) })),
    }
  }

  /** 统计表里出现过的凭证名，按最近使用排序 */
  statsClients(): string[] {
    return (this.db
      .prepare("SELECT client FROM activity_daily_stats WHERE COALESCE(client,'') <> '' GROUP BY client ORDER BY MAX(day) DESC")
      .all() as Array<{ client: string }>).map((row) => row.client)
  }

  list(options: CallRecordQuery & { limit?: number; offset?: number } = {}): { items: CallRecord[]; total: number } {
    const where = ["phase <> 'started'"]
    const params: Array<string | number> = []
    if (options.client) { where.push('client = ?'); params.push(options.client) }
    if (options.since) { where.push('updatedAt >= ?'); params.push(options.since) }
    if (options.action) { where.push('action = ?'); params.push(options.action) }
    const { projectId } = options
    if (projectId === null) {
      where.push('projectId IS NULL')
    } else if (projectId !== undefined) {
      where.push('projectId = ?')
      params.push(projectId)
    }
    const whereSql = where.join(' AND ')
    const limit = Math.min(500, Math.max(1, options.limit ?? 200))
    const offset = Math.min(100_000, Math.max(0, options.offset ?? 0))
    /* 总数只用同条件的轻量 COUNT，保证分页进度条准确 */
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM operations WHERE ${whereSql}`).get(...params) as { n: number }).n
    const items = this.db
      .prepare(`SELECT ${itemColumns}, knowledgeOperation, documentPath, resourceId
        FROM operations LEFT JOIN call_record_details USING (id)
        WHERE ${whereSql} ORDER BY updatedAt DESC, seq DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as CallRecord[]
    return { items, total }
  }

  /** 出现过的凭证名（含桌面端），按最近使用排序 */
  clients(): string[] {
    return (this.db
      .prepare("SELECT client FROM operations WHERE client IS NOT NULL AND client <> '' GROUP BY client ORDER BY MAX(updatedAt) DESC")
      .all() as Array<{ client: string }>).map((row) => row.client)
  }

  /** 清理调用记录：before 为空则清空全部，返回删除条数 */
  clear(before?: number): number {
    const result = before
      ? this.db.prepare('DELETE FROM operations WHERE updatedAt < ?').run(before)
      : this.db.prepare('DELETE FROM operations').run()
    return result.changes
  }

  close(): void {
    this.db.close()
  }
}

/** Observability failures must not turn a committed business operation into a failure. */
export class ActivityRecorder {
  private feed?: ActivityFeed
  private retryAfter = 0
  constructor(
    private directory: string,
    private source: ActivityItem['source'],
  ) {}
  store(): ActivityFeed | undefined {
    if (!this.feed && Date.now() >= this.retryAfter) {
      try {
        this.feed = new ActivityFeed(this.directory, this.source)
      } catch {
        this.retryAfter = Date.now() + 5000
      }
    }
    return this.feed
  }
  begin(descriptor: ActivityDescriptor) {
    const feed = this.store()
    let id: string | undefined
    try {
      id = feed?.start(descriptor)
    } catch {
      /* business operation proceeds */
    }
    const timer =
      feed && id
        ? setInterval(() => {
            try {
              feed.renew(id!)
            } catch {
              /* lease will expire if writer stops */
            }
          }, LEASE_MS / 3)
        : undefined
    timer?.unref()
    return (
      phase: ActivityOutcome,
      resource?: string,
      projectId?: string,
      committedVersion?: unknown,
      details?: CallRecordDetails,
    ) => {
      clearInterval(timer)
      if (feed && id)
        try {
          feed.finish(id, phase, resource, Date.now(), projectId, committedVersion, details)
        } catch {
          /* abandoned start becomes unknown */
        }
    }
  }
  snapshot(after?: number): ActivitySnapshot | null {
    try {
      return this.store()?.snapshot(after) ?? null
    } catch {
      return null
    }
  }
  list(options: Parameters<ActivityFeed['list']>[0] = {}): { items: CallRecord[]; total: number } {
    try {
      return this.store()?.list(options) ?? { items: [], total: 0 }
    } catch {
      return { items: [], total: 0 }
    }
  }
  stats(options: CallStatsQuery = {}): CallStats | null {
    try {
      return this.store()?.stats(options) ?? null
    } catch {
      return null
    }
  }
  statsClients(): string[] {
    try {
      return this.store()?.statsClients() ?? []
    } catch {
      return []
    }
  }
  clients(): string[] {
    try {
      return this.store()?.clients() ?? []
    } catch {
      return []
    }
  }
  clear(before?: number): number {
    try {
      return this.store()?.clear(before) ?? 0
    } catch {
      return 0
    }
  }
  close(): void {
    this.feed?.close()
    this.feed = undefined
  }
}
