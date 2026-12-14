import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'

/**
 * Git 仓库小时快照：每小时把每个仓库的累计值扎账一次（commits/additions/deletions 总量 +
 * 工作区状态），需要历史曲线时用相邻快照相减得出每小时的增量。
 * 不存逐 commit 数据（那属于 git 本身），只存「某时刻的读数」——体量极小且可从 git 重算校正。
 */
export interface GitSnapshotRow {
  /** 扎账小时，本地时区 YYYY-MM-DDTHH（如 2026-12-12T08），每仓每小时最多一行 */
  hour: string
  repoPath: string
  /** 当前分支（detached 为短 hash） */
  branch: string | null
  /** 截至该时刻的累计提交数（git rev-list --count HEAD，全历史） */
  totalCommits: number
  additions30d: number
  deletions30d: number
  uncommittedFiles: number
  uncommittedAdditions: number
  uncommittedDeletions: number
  lastCommitAt: number | null
  ahead: number | null
  behind: number | null
  /** 扎账时刻（毫秒） */
  recordedAt: number
  /* 页面直读字段（扎账时算好，进页面零 git 依赖） */
  todayCommits: number
  todayAdditions: number
  todayDeletions: number
  commits30d: number
  /** 近 7 天每日数据，JSON 存档 */
  days7Json: string
}

/** 每小时增量的派生行：图表/表格直接用 */
export interface GitHourlyDelta {
  /** 本地小时 YYYY-MM-DDTHH */
  hour: string
  /** 该小时新增的提交数（相邻快照 totalCommits 差） */
  commits: number
  /** 该小时新增/删除行（additions30d 差；rebase 会造成负值，clamp 到 0） */
  additions: number
  deletions: number
}

/** git 直算（numstat 口径）的按日聚合 entry */
export interface GitDailyAgg {
  commits: number
  additions: number
  deletions: number
}

/** 持久化的 git 直算日聚合缓存：[earliestDay, latestFullDay] 连续覆盖 */
export interface GitHeatmapCacheEntry {
  earliestDay: string | null
  latestFullDay: string | null
  daily: Map<string, GitDailyAgg>
}

export interface GitSnapshotStore {
  /** 扎账：同 hour 同 repo 覆盖写（幂等，每小时多次调用只留最新读数） */
  record(rows: GitSnapshotRow[]): void
  /** 某仓自某时刻起的快照（升序），用于派生增量 */
  listSince(repoPath: string, sinceHour: string): GitSnapshotRow[]
  /** 最近一次成功扎账的小时（全仓最大值）；没有则为 null */
  latestHour(): string | null
  /** 某仓最近一条快照；没有则为 null */
  latest(repoPath: string): GitSnapshotRow | null
  /** 读 git 直算日聚合缓存（热力图/趋势回退路径用）；没有则为 null */
  getHeatmapCache(repoPath: string): GitHeatmapCacheEntry | null
  /** 写回 git 直算日聚合缓存 */
  putHeatmapCache(repoPath: string, earliestDay: string | null, latestFullDay: string | null, daily: Map<string, GitDailyAgg>): void
}

const DB_FILE = 'git-stats.sqlite'

/** 本地时区的小时 key */
export function localHourKey(ts: number): string {
  const d = new Date(ts)
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}`
}

/** 本地时区的日 key */
export function localDayKey(ts: number): string {
  const d = new Date(ts)
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function openGitSnapshotStore(directory: string): GitSnapshotStore {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const Sqlite = require('better-sqlite3')
  const db = new Sqlite(path.join(directory, DB_FILE), { timeout: 400 }) as {
    pragma(s: string): unknown
    exec(sql: string): void
    prepare(sql: string): { run(...args: unknown[]): unknown; get(...args: unknown[]): unknown; all(...args: unknown[]): unknown[] }
    transaction<T>(fn: () => T): () => T
    close(): void
  }
  db.pragma('journal_mode = WAL')
  db.exec(`CREATE TABLE IF NOT EXISTS git_repo_snapshots(
    hour TEXT NOT NULL,
    repoPath TEXT NOT NULL,
    branch TEXT,
    totalCommits INTEGER NOT NULL DEFAULT 0,
    additions30d INTEGER NOT NULL DEFAULT 0,
    deletions30d INTEGER NOT NULL DEFAULT 0,
    uncommittedFiles INTEGER NOT NULL DEFAULT 0,
    uncommittedAdditions INTEGER NOT NULL DEFAULT 0,
    uncommittedDeletions INTEGER NOT NULL DEFAULT 0,
    lastCommitAt INTEGER,
    ahead INTEGER,
    behind INTEGER,
    todayCommits INTEGER NOT NULL DEFAULT 0,
    todayAdditions INTEGER NOT NULL DEFAULT 0,
    todayDeletions INTEGER NOT NULL DEFAULT 0,
    commits30d INTEGER NOT NULL DEFAULT 0,
    days7Json TEXT NOT NULL DEFAULT '[]',
    recordedAt INTEGER NOT NULL,
    PRIMARY KEY(hour, repoPath)
  );
  CREATE INDEX IF NOT EXISTS git_snapshots_repo ON git_repo_snapshots(repoPath, hour);
  CREATE TABLE IF NOT EXISTS git_heatmap_cache(
    repoPath TEXT PRIMARY KEY,
    earliestDay TEXT,
    latestFullDay TEXT,
    dailyJson TEXT NOT NULL DEFAULT '{}',
    updatedAt INTEGER NOT NULL DEFAULT 0
  );`)

  /* 旧库补列：页面直读字段是后加的 */
  const cols = db.prepare('PRAGMA table_info(git_repo_snapshots)').all() as Array<{ name: string }>
  const colNames = new Set(cols.map((c) => c.name))
  for (const [name, decl] of [
    ['todayCommits', 'INTEGER NOT NULL DEFAULT 0'],
    ['todayAdditions', 'INTEGER NOT NULL DEFAULT 0'],
    ['todayDeletions', 'INTEGER NOT NULL DEFAULT 0'],
    ['commits30d', 'INTEGER NOT NULL DEFAULT 0'],
    ['days7Json', "TEXT NOT NULL DEFAULT '[]'"],
  ] as const) {
    if (!colNames.has(name)) db.exec(`ALTER TABLE git_repo_snapshots ADD COLUMN ${name} ${decl}`)
  }

  const insert = db.prepare(`INSERT OR REPLACE INTO git_repo_snapshots
    (hour, repoPath, branch, totalCommits, additions30d, deletions30d,
     uncommittedFiles, uncommittedAdditions, uncommittedDeletions, lastCommitAt, ahead, behind,
     todayCommits, todayAdditions, todayDeletions, commits30d, days7Json, recordedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)

  return {
    record(rows) {
      const now = Date.now()
      db.transaction(() => {
        for (const row of rows) {
          insert.run(
            row.hour, row.repoPath, row.branch, row.totalCommits, row.additions30d, row.deletions30d,
            row.uncommittedFiles, row.uncommittedAdditions, row.uncommittedDeletions,
            row.lastCommitAt, row.ahead, row.behind,
            row.todayCommits, row.todayAdditions, row.todayDeletions, row.commits30d, row.days7Json, now,
          )
        }
      })()
    },
    listSince(repoPath, sinceHour) {
      return db.prepare(
        'SELECT * FROM git_repo_snapshots WHERE repoPath = ? AND hour >= ? ORDER BY hour',
      ).all(repoPath, sinceHour) as GitSnapshotRow[]
    },
    latestHour() {
      const row = db.prepare('SELECT MAX(hour) AS h FROM git_repo_snapshots').get() as { h: string | null } | undefined
      return row?.h ?? null
    },
    latest(repoPath) {
      return db.prepare(
        'SELECT * FROM git_repo_snapshots WHERE repoPath = ? ORDER BY hour DESC LIMIT 1',
      ).get(repoPath) as GitSnapshotRow | undefined ?? null
    },
    getHeatmapCache(repoPath) {
      const row = db.prepare(
        'SELECT earliestDay, latestFullDay, dailyJson FROM git_heatmap_cache WHERE repoPath = ?',
      ).get(repoPath) as { earliestDay: string | null; latestFullDay: string | null; dailyJson: string } | undefined
      if (!row) return null
      const daily = new Map<string, GitDailyAgg>()
      try {
        for (const [day, entry] of Object.entries(JSON.parse(row.dailyJson || '{}') as Record<string, Partial<GitDailyAgg>>)) {
          daily.set(day, { commits: entry.commits ?? 0, additions: entry.additions ?? 0, deletions: entry.deletions ?? 0 })
        }
      } catch { /* 缓存损坏视为无缓存 */ }
      return { earliestDay: row.earliestDay, latestFullDay: row.latestFullDay, daily }
    },
    putHeatmapCache(repoPath, earliestDay, latestFullDay, daily) {
      db.prepare(
        'INSERT OR REPLACE INTO git_heatmap_cache(repoPath, earliestDay, latestFullDay, dailyJson, updatedAt) VALUES (?, ?, ?, ?, ?)',
      ).run(repoPath, earliestDay, latestFullDay, JSON.stringify(Object.fromEntries(daily)), Date.now())
    },
  }
}

/**
 * 从快照序列派生每小时增量：相邻读数相减。
 * additions 用 additions30d 的差——窗口滚动会让老提交掉出 30 天，
 * 因此负差 clamp 到 0（宁可少算不多算）。
 */
export function deriveHourlyDeltas(snapshots: GitSnapshotRow[]): GitHourlyDelta[] {
  const out: GitHourlyDelta[] = []
  for (let i = 1; i < snapshots.length; i += 1) {
    const prev = snapshots[i - 1]
    const cur = snapshots[i]
    out.push({
      hour: cur.hour,
      commits: Math.max(0, cur.totalCommits - prev.totalCommits),
      additions: Math.max(0, cur.additions30d - prev.additions30d),
      deletions: Math.max(0, cur.deletions30d - prev.deletions30d),
    })
  }
  return out
}

/* ── 扎账调度 + 历史查询 ────────────────────────────────────────────── */

export interface GitHistoryOptions {
  /** 1 | 7 | 30（天） */
  days: 1 | 7 | 30
}

export interface GitHistoryResult {
  ok: boolean
  error?: string
  /** 粒度：1 天 = hour，其余 = day */
  granularity: 'hour' | 'day'
  /** 曲线数据点（升序）；1 天 = 24 个小时点，其余 = N 个日点 */
  points: Array<{ key: string; label: string; weekday?: string; commits: number; additions: number; deletions: number }>
  /** 最后一次扎账的小时；null = 从未扎账 */
  lastSnapshotHour: string | null
}

/** 扎账进度（渲染层同步按钮显示「同步中 n/m」用） */
export interface GitSnapshotProgress {
  done: number
  total: number
  /** 刚完成的仓库路径（null = 刚开始） */
  current: string | null
}

/**
 * 扎账：对一组仓库各采一次快照读数并落库（同小时幂等覆盖）。
 * 返回成功扎账的仓库数；采集失败的仓库跳过（下次再试）。
 * 并发 3（async spawn 不阻塞主进程，但避免同时拉起过多 git 进程）；
 * 每仓完成都回调 onProgress，渲染层拿去显示进度。
 */
export async function takeGitSnapshots(
  store: GitSnapshotStore,
  repoPaths: string[],
  readReading: (repoPath: string) => Promise<import('./git-repo').GitRepoSnapshotReading | null>,
  onProgress?: (progress: GitSnapshotProgress) => void,
): Promise<number> {
  const now = Date.now()
  const hour = localHourKey(now)
  const rows: GitSnapshotRow[] = []
  const total = repoPaths.length
  let done = 0
  onProgress?.({ done: 0, total, current: null })

  const CONCURRENCY = 3
  let cursor = 0
  const worker = async () => {
    while (cursor < repoPaths.length) {
      const repoPath = repoPaths[cursor]
      cursor += 1
      const reading = await readReading(repoPath).catch(() => null)
      done += 1
      if (reading) {
        rows.push({
          hour,
          repoPath: reading.repoPath,
          recordedAt: now,
          branch: reading.branch,
          totalCommits: reading.totalCommits,
          additions30d: reading.additions30d,
          deletions30d: reading.deletions30d,
          uncommittedFiles: reading.uncommittedFiles,
          uncommittedAdditions: reading.uncommittedAdditions,
          uncommittedDeletions: reading.uncommittedDeletions,
          lastCommitAt: reading.lastCommitAt,
          ahead: reading.ahead,
          behind: reading.behind,
          todayCommits: reading.todayCommits,
          todayAdditions: reading.todayAdditions,
          todayDeletions: reading.todayDeletions,
          commits30d: reading.commits30d,
          days7Json: JSON.stringify(reading.days7),
        })
      }
      onProgress?.({ done, total, current: repoPath })
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker()))

  if (rows.length > 0) store.record(rows)
  return rows.length
}

const DAY_LABEL = ['日', '一', '二', '三', '四', '五', '六']

/**
 * 历史曲线：优先用快照差值；快照覆盖不到的时段（从未扎账/应用没开）
 * 自动回退 git log 直算，保证选任何窗口都有完整曲线。
 * 1 天 → 24 小时点；7/30 天 → 日点。
 */
export async function queryGitHistory(
  store: GitSnapshotStore,
  repoPaths: string[],
  options: GitHistoryOptions,
): Promise<GitHistoryResult> {
  if (repoPaths.length === 0) return { ok: false, error: '没有绑定仓库', granularity: 'day', points: [], lastSnapshotHour: null }
  const { days } = options
  const granularity: 'hour' | 'day' = days === 1 ? 'hour' : 'day'
  const lastSnapshotHour = store.latestHour()

  /* 逐仓取快照序列 → 派生增量 → 按 key 合并 */
  const since = new Date()
  since.setHours(since.getHours() - (days === 1 ? 24 : days * 24))
  const sinceHour = localHourKey(since.getTime())
  const merged = new Map<string, { commits: number; additions: number; deletions: number }>()
  let anySnapshot = false
  for (const repoPath of repoPaths) {
    const snapshots = store.listSince(repoPath, sinceHour)
    if (snapshots.length < 2) continue
    anySnapshot = true
    for (const delta of deriveHourlyDeltas(snapshots)) {
      const key = granularity === 'hour' ? delta.hour : delta.hour.slice(0, 10)
      const entry = merged.get(key) ?? { commits: 0, additions: 0, deletions: 0 }
      entry.commits += delta.commits
      entry.additions += delta.additions
      entry.deletions += delta.deletions
      merged.set(key, entry)
    }
  }

  /* 快照不足（刚启用/应用长期没开）：回退 git log 直算，不让你看到空图 */
  if (!anySnapshot) {
    return { ...await historyFromGit(store, repoPaths, days), granularity, lastSnapshotHour }
  }

  /* 补齐时间轴空位 */
  const points: GitHistoryResult['points'] = []
  const now = new Date()
  if (granularity === 'hour') {
    for (let i = 23; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() - i)
      const key = localHourKey(d.getTime())
      const entry = merged.get(key)
      points.push({
        key,
        label: `${String(d.getHours()).padStart(2, '0')}:00`,
        commits: entry?.commits ?? 0,
        additions: entry?.additions ?? 0,
        deletions: entry?.deletions ?? 0,
      })
    }
  } else {
    for (let i = days - 1; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
      const key = localDayKey(d.getTime())
      const entry = merged.get(key)
      points.push({
        key,
        label: `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`,
        weekday: `周${DAY_LABEL[d.getDay()]}`,
        commits: entry?.commits ?? 0,
        additions: entry?.additions ?? 0,
        deletions: entry?.deletions ?? 0,
      })
    }
  }
  return { ok: true, granularity, points, lastSnapshotHour }
}

/* ── 热力图（GitHub 风贡献格子）：快照优先，回退 git log ─────────────────── */

export interface GitHeatmapOptions {
  /** 90 | 365（天） */
  days: 90 | 365
}

export interface GitHeatmapPoint {
  day: string
  commits: number
  additions: number
  deletions: number
}

export interface GitHeatmapResult {
  ok: boolean
  error?: string
  /** 窗口内总提交数 */
  total: number
  days: 90 | 365
  /** 数据来源：snapshot（快照差值）| git（直算） */
  source: 'snapshot' | 'git'
  /** 按日聚合（升序，含空日） */
  daily: GitHeatmapPoint[]
  /** 每仓每日提交数（与 daily 同轴同序），hover 按仓库拆分显示用 */
  repos: GitHeatmapRepoDaily[]
  /** true = 库里数据不全（首次/新仓库/久未打开），已开始后台补算；daily 只是已有部分，前端轮询等补齐 */
  pending?: boolean
}

/** 单仓与 daily 同轴的提交数序列（index 对齐 daily，hover 按天取值） */
export interface GitHeatmapRepoDaily {
  path: string
  name: string
  daily: number[]
}

/* git 直算结果持久缓存（sqlite），内存 only-in-flight 去重；详见 readThroughDailyMap */

/**
 * 热力图数据：快照差值按日聚合（毫秒级），快照覆盖不足时回退 git log 直算（读穿持久缓存）。
 * 快照模式的时间轴对齐到「最早快照日」，更早的日子快照永远补不上 → 让 git 兜底。
 */
export async function queryGitHeatmap(
  store: GitSnapshotStore,
  repoPaths: string[],
  options: GitHeatmapOptions,
): Promise<GitHeatmapResult> {
  const { days } = options
  if (repoPaths.length === 0) {
    return { ok: false, error: '没有绑定仓库', total: 0, days, source: 'snapshot', daily: [], repos: [] }
  }

  const merged = new Map<string, GitHeatmapPoint>()
  const snapshotByRepo = new Map<string, Map<string, GitHeatmapPoint>>()
  let anySnapshot = false
  let earliestDay: string | null = null
  for (const repoPath of repoPaths) {
    const snapshots = store.listSince(repoPath, '2000-01-01 00:00')
    if (snapshots.length < 2) continue
    anySnapshot = true
    const perRepo = new Map<string, GitHeatmapPoint>()
    for (const delta of deriveHourlyDeltas(snapshots)) {
      const day = delta.hour.slice(0, 10)
      if (earliestDay === null || day < earliestDay) earliestDay = day
      const entry = perRepo.get(day) ?? { day, commits: 0, additions: 0, deletions: 0 }
      entry.commits += delta.commits
      entry.additions += delta.additions
      entry.deletions += delta.deletions
      perRepo.set(day, entry)
      const mergedEntry = merged.get(day) ?? { day, commits: 0, additions: 0, deletions: 0 }
      mergedEntry.commits += delta.commits
      mergedEntry.additions += delta.additions
      mergedEntry.deletions += delta.deletions
      merged.set(day, mergedEntry)
    }
    snapshotByRepo.set(repoPath, perRepo)
  }

  /* 快照覆盖不到窗口大头（刚启用/应用没开）→ git log 直算兜底 */
  const windowStartDay = localDayKey(Date.now() - (days - 1) * 86400000)
  const coverageOk = anySnapshot && earliestDay !== null && earliestDay <= windowStartDay
  if (!coverageOk) {
    const caches = repoPaths.map((p) => store.getHeatmapCache(p))
    const allCovered = caches.every((c) => cacheCoversWindow(c, days))
    if (!allCovered) {
      /* 缺口（首次绑定/新仓库/久未打开）：立刻回库里已有的（已缓存仓的日聚合 +
         未缓存仓的快照差值）先渲染，后台补算落库（inflight 去重），前端轮询等补齐。
         进页面永不等待 git 直算——与 git:summary 同一原则 */
      void heatmapFromGit(store, repoPaths, days).catch(() => undefined)
      const points = partialHeatmapPoints(days, repoPaths, caches, snapshotByRepo)
      const total = points.reduce((sum, p) => sum + p.commits, 0)
      /* 部分数据也要带每仓序列（已缓存仓用日聚合，未缓存仓用快照差值），hover 拆分不缺席 */
      const repos = repoPaths.map((repoPath, i) => ({
        path: repoPath,
        name: repoPath.split('/').pop() || repoPath,
        daily: points.map((p) => caches[i]?.daily.get(p.day)?.commits
          ?? snapshotByRepo.get(repoPath)?.get(p.day)?.commits ?? 0),
      }))
      return { ok: true, total, days, source: 'snapshot', daily: points, repos, pending: true }
    }
    /* 持久缓存已覆盖窗口：只剩尾部 3 天热身重算，百毫秒级 */
    return await heatmapFromGit(store, repoPaths, days)
  }

  /* 补齐时间轴：起点外扩到本周周一（首列补位格也在统计窗口内） */
  const points: GitHeatmapPoint[] = []
  let total = 0
  for (const entry of merged.values()) total += entry.commits
  const start = weekAlignedStart(days)
  const end = new Date()
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const key = localDayKey(d.getTime())
    const entry = merged.get(key)
    points.push(entry ?? { day: key, commits: 0, additions: 0, deletions: 0 })
  }
  /* 每仓序列与 points 同轴：hover 拆分显示用 */
  const repos = repoPaths.map((repoPath) => ({
    path: repoPath,
    name: repoPath.split('/').pop() || repoPath,
    daily: points.map((p) => snapshotByRepo.get(repoPath)?.get(p.day)?.commits ?? 0),
  }))
  return { ok: true, total, days, source: 'snapshot', daily: points, repos }
}

/** 热力图窗口起点：今天往回 days 天，再退到所在周的周一（首列无补位空窗） */
function weekAlignedStart(days: 90 | 365): Date {
  const d = new Date()
  d.setDate(d.getDate() - (days - 1))
  const dow = d.getDay() // 0=周日
  d.setDate(d.getDate() - (dow === 0 ? 6 : dow - 1))
  return d
}

/** 持久缓存是否已盖住热力图窗口（只差尾部 3 天热身，可毫秒级接续）；
   久未打开时 latestFullDay 落在尾部之外 → 视为缺口走后台补算 */
function cacheCoversWindow(cached: GitHeatmapCacheEntry | null, days: 90 | 365): boolean {
  if (!cached || !cached.earliestDay || !cached.latestFullDay) return false
  const todayDay = localDayKey(Date.now())
  const neededStart = shiftDay(todayDay, -(days - 1) - 7) /* weekAlignedStart 最多再退一周 */
  const tailStart = shiftDay(todayDay, -(RECOMPUTE_TAIL_DAYS - 1))
  return cached.earliestDay <= neededStart && cached.latestFullDay >= tailStart
}

/** 缺口时的立即可渲染数据：逐仓选源（有持久缓存的用 git 直算日聚合，
   没有的用快照差值），按日跨仓求和；没有数据的日子补零 */
function partialHeatmapPoints(
  days: 90 | 365,
  repoPaths: string[],
  caches: Array<GitHeatmapCacheEntry | null>,
  snapshotByRepo: Map<string, Map<string, GitHeatmapPoint>>,
): GitHeatmapPoint[] {
  const byDay = new Map<string, GitHeatmapPoint>()
  const add = (day: string, entry: { commits: number; additions: number; deletions: number }) => {
    const cur = byDay.get(day) ?? { day, commits: 0, additions: 0, deletions: 0 }
    cur.commits += entry.commits
    cur.additions += entry.additions
    cur.deletions += entry.deletions
    byDay.set(day, cur)
  }
  repoPaths.forEach((repoPath, i) => {
    const cache = caches[i]
    if (cache?.daily) {
      for (const [day, e] of cache.daily) add(day, e)
    } else {
      const perRepo = snapshotByRepo.get(repoPath)
      if (perRepo) for (const [day, p] of perRepo) add(day, p)
    }
  })
  const points: GitHeatmapPoint[] = []
  for (let d = new Date(weekAlignedStart(days)); d <= new Date(); d.setDate(d.getDate() + 1)) {
    const key = localDayKey(d.getTime())
    points.push(byDay.get(key) ?? { day: key, commits: 0, additions: 0, deletions: 0 })
  }
  return points
}

/** 回退路径：git 直算聚合（读穿持久缓存），按热力图窗口裁剪展示 */
async function heatmapFromGit(store: GitSnapshotStore, repoPaths: string[], days: 90 | 365): Promise<GitHeatmapResult> {
  const maps = await Promise.all(repoPaths.map((repoPath) => readThroughDailyMap(store, repoPath)))
  const points: GitHeatmapPoint[] = []
  let total = 0
  const start = weekAlignedStart(days)
  for (let d = new Date(start); d <= new Date(); d.setDate(d.getDate() + 1)) {
    const key = localDayKey(d.getTime())
    let commits = 0
    let additions = 0
    let deletions = 0
    for (const map of maps) {
      const entry = map.get(key)
      if (entry) {
        commits += entry.commits
        additions += entry.additions
        deletions += entry.deletions
      }
    }
    total += commits
    points.push({ day: key, commits, additions, deletions })
  }
  /* 每仓序列与 points 同轴：hover 拆分显示用 */
  const repos = repoPaths.map((repoPath, i) => ({
    path: repoPath,
    name: repoPath.split('/').pop() || repoPath,
    daily: points.map((p) => maps[i].get(p.day)?.commits ?? 0),
  }))
  return { ok: true, total, days, source: 'git', daily: points, repos }
}

/** 回退路径：直接从 git 直算聚合（与实时统计同口径），供快照不足的趋势图使用 */
async function historyFromGit(store: GitSnapshotStore, repoPaths: string[], days: 1 | 7 | 30): Promise<GitHistoryResult> {
  const granularity = days === 1 ? 'hour' : 'day'
  const maps = await Promise.all(repoPaths.map(async (repoPath) => {
    if (days === 1) return gitLogHourly(repoPath, Date.now() - 2 * 86400000)
    return readThroughDailyMap(store, repoPath)
  }))
  const merged = new Map<string, GitDailyAgg>()
  for (const map of maps) {
    for (const [key, entry] of map) {
      const target = merged.get(key) ?? { commits: 0, additions: 0, deletions: 0 }
      target.commits += entry.commits
      target.additions += entry.additions
      target.deletions += entry.deletions
      merged.set(key, target)
    }
  }
  const points: GitHistoryResult['points'] = []
  const now = new Date()
  if (granularity === 'hour') {
    for (let i = 23; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() - i)
      const key = localHourKey(d.getTime())
      const entry = merged.get(key)
      points.push({
        key, label: `${String(d.getHours()).padStart(2, '0')}:00`,
        commits: entry?.commits ?? 0, additions: entry?.additions ?? 0, deletions: entry?.deletions ?? 0,
      })
    }
  } else {
    for (let i = days - 1; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
      const key = localDayKey(d.getTime())
      const entry = merged.get(key)
      points.push({
        key, label: `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`,
        weekday: `周${DAY_LABEL[d.getDay()]}`,
        commits: entry?.commits ?? 0, additions: entry?.additions ?? 0, deletions: entry?.deletions ?? 0,
      })
    }
  }
  return { ok: true, granularity, points, lastSnapshotHour: null }
}

/* ── git 直算辅助：async spawn + 持久日聚合缓存 ─────────────────────────── */

/** 缓存窗口：365 天热力图 + 7 天展示缓冲；90 天热力图与 7/30 天趋势都是它的子集 */
const CACHE_WINDOW_DAYS = 372
/** 每次重算最近 N 天：覆盖当日半截数据与新提交，rebase 造成的误差也压在这几天内 */
const RECOMPUTE_TAIL_DAYS = 3
/** 同仓库并发查询去重：快速切 90/365 或趋势+热力图同时请求时复用同一次计算 */
const inflightDaily = new Map<string, Promise<Map<string, GitDailyAgg>>>()

function shiftDay(day: string, offset: number): string {
  const [y, m, d] = day.split('-').map(Number)
  return localDayKey(new Date(y, m - 1, d + offset).getTime())
}

/**
 * git log --numstat 直算（async spawn）：绝不在主进程同步等待——
 * 年窗口输出可达数 MB，spawnSync 会冻结整个主进程（所有窗口的 IPC 一起卡死）。
 * 超时被 kill 时返回已收到的部分数据（热力图少几天远好于白等）。
 */
function runGitLog(repoPath: string, args: string[], timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn('git', args, {
      cwd: repoPath,
      /* macOS 上 Electron 打包后 PATH 不含 /usr/local/bin、homebrew，显式补上 */
      env: { ...process.env, PATH: `${process.env.PATH}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin` },
    })
    let out = ''
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const finish = (value: string | null) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }
    /* 超时丢弃半截输出：git log 按新→旧输出，被 kill 时的 out 是「缺最老一段」
       的残缺数据，落库会让缓存自以为完整却永远缺尾巴 */
    timer = setTimeout(() => { child.kill('SIGKILL'); finish(null) }, timeoutMs)
    child.stdout?.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(code === 0 ? out : null))
  })
}

/** 解析 `--pretty=format:%at --numstat` 输出：纯数字行 = 提交时间戳，其余按 numstat 聚合 */
function parseNumstatLog(text: string, keyOf: (ts: number) => string): Map<string, GitDailyAgg> {
  const out = new Map<string, GitDailyAgg>()
  let currentKey: string | null = null
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line) { currentKey = null; continue }
    if (/^\d+$/.test(line)) {
      currentKey = keyOf(Number(line) * 1000)
      const entry = out.get(currentKey) ?? { commits: 0, additions: 0, deletions: 0 }
      entry.commits += 1
      out.set(currentKey, entry)
      continue
    }
    if (currentKey) {
      const parts = line.split('\t')
      if (parts.length >= 2) {
        const add = Number(parts[0])
        const del = Number(parts[1])
        if (Number.isFinite(add) && Number.isFinite(del)) {
          const entry = out.get(currentKey)!
          entry.additions += add
          entry.deletions += del
        }
      }
    }
  }
  return out
}

/** 日聚合直算：--since 用本地 sinceDay 的 00:00 起（含当天全天） */
async function gitLogDaily(repoPath: string, sinceDay: string): Promise<Map<string, GitDailyAgg> | null> {
  const [y, m, d] = sinceDay.split('-').map(Number)
  const sinceSec = Math.floor(new Date(y, m - 1, d).getTime() / 1000)
  const text = await runGitLog(repoPath, [
    'log', '--since', String(sinceSec), '--no-merges', '--pretty=format:%at', '--numstat',
  ], 60000)
  return text === null ? null : parseNumstatLog(text, localDayKey)
}

/** 小时聚合直算（仅趋势 1 天窗口用，输出小，不值得缓存） */
async function gitLogHourly(repoPath: string, sinceTsMs: number): Promise<Map<string, GitDailyAgg>> {
  const text = await runGitLog(repoPath, [
    'log', '--since', String(Math.floor(sinceTsMs / 1000)), '--no-merges', '--pretty=format:%at', '--numstat',
  ], 8000)
  return text === null ? new Map() : parseNumstatLog(text, localHourKey)
}

/**
 * git 直算日聚合（读穿持久缓存）：
 * - 首次：全窗口（372 天）直算落库，一次性开销（async，不冻结主进程）；
 * - 日常：只重算最近 3 天（numstat 输出极小，几十毫秒）；
 * - 应用很久没开：从上次覆盖点接续，不重算中间的空窗；
 * - --since 输出含该时段全部提交 → 同日 entry 覆盖写即正确聚合。
 */
function readThroughDailyMap(store: GitSnapshotStore, repoPath: string): Promise<Map<string, GitDailyAgg>> {
  const existing = inflightDaily.get(repoPath)
  if (existing) return existing
  const task = (async () => {
    const cached = store.getHeatmapCache(repoPath)
    const todayDay = localDayKey(Date.now())
    const windowStart = shiftDay(todayDay, -(CACHE_WINDOW_DAYS - 1))
    const tailStart = shiftDay(todayDay, -(RECOMPUTE_TAIL_DAYS - 1))
    let sinceDay: string
    let earliest: string | null
    if (!cached || !cached.earliestDay || !cached.latestFullDay || cached.earliestDay > windowStart) {
      sinceDay = windowStart
      earliest = windowStart
    } else if (cached.latestFullDay < tailStart) {
      sinceDay = cached.latestFullDay
      earliest = cached.earliestDay
    } else {
      sinceDay = tailStart
      earliest = cached.earliestDay
    }
    const delta = await gitLogDaily(repoPath, sinceDay)
    if (!delta) return cached?.daily ?? new Map<string, GitDailyAgg>() /* git 不可用：退回缓存 */
    const daily = cached?.daily ?? new Map<string, GitDailyAgg>()
    for (const [day, entry] of delta) daily.set(day, { ...entry })
    store.putHeatmapCache(repoPath, earliest, todayDay, daily)
    return daily
  })()
  inflightDaily.set(repoPath, task)
  void task.catch(() => { /* 调用方自行处理错误；这里只防 unhandled rejection */ }).finally(() => { inflightDaily.delete(repoPath) })
  return task
}

/* ── 快照直读（首页代码模块的即时数据源） ─────────────────────────── */

export interface GitSnapshotSummary {
  /** 快照小时 */
  hour: string
  repos: Array<{
    path: string
    name: string
    branch: string | null
    ahead: number | null
    behind: number | null
    todayCommits: number
    todayAdditions: number
    todayDeletions: number
    commits30d: number
    uncommittedFiles: number
    uncommittedAdditions: number
    uncommittedDeletions: number
    lastCommitAt: number | null
    /** 该行快照的扎账时刻（毫秒）——即数据更新时间 */
    updatedAt: number
    days7: Array<{ day: string; commits: number; additions: number; deletions: number }>
  }>
}

/** 读各仓最近一条快照（不必同小时）：页面首屏直接渲染，不等 git */
export function readLatestSnapshots(store: GitSnapshotStore, repoPaths: string[]): GitSnapshotSummary | null {
  const repos: GitSnapshotSummary['repos'] = []
  for (const repoPath of repoPaths) {
    const row = store.latest(repoPath)
    if (row) {
      let days7: GitSnapshotSummary['repos'][number]['days7'] = []
      try { days7 = JSON.parse(row.days7Json || '[]') } catch { days7 = [] }
      repos.push({
        path: row.repoPath,
        name: row.repoPath.split('/').pop() || row.repoPath,
        branch: row.branch,
        ahead: row.ahead,
        behind: row.behind,
        todayCommits: row.todayCommits ?? 0,
        todayAdditions: row.todayAdditions ?? 0,
        todayDeletions: row.todayDeletions ?? 0,
        commits30d: row.commits30d ?? 0,
        uncommittedFiles: row.uncommittedFiles,
        uncommittedAdditions: row.uncommittedAdditions,
        uncommittedDeletions: row.uncommittedDeletions,
        lastCommitAt: row.lastCommitAt,
        updatedAt: row.recordedAt,
        days7,
      })
    }
  }
  if (repos.length === 0) return null
  return { hour: repos.length > 0 ? store.latestHour() ?? '' : '', repos }
}
