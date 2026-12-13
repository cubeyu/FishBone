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

/** 按日聚合的派生行 */
export interface GitDailyDelta {
  /** 本地日 YYYY-MM-DD */
  day: string
  commits: number
  additions: number
  deletions: number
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
  CREATE INDEX IF NOT EXISTS git_snapshots_repo ON git_repo_snapshots(repoPath, hour);`)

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

/** 每小时增量按日聚合 */
export function aggregateDaily(hourly: GitHourlyDelta[]): GitDailyDelta[] {
  const map = new Map<string, GitDailyDelta>()
  for (const row of hourly) {
    const day = row.hour.slice(0, 10)
    const entry = map.get(day) ?? { day, commits: 0, additions: 0, deletions: 0 }
    entry.commits += row.commits
    entry.additions += row.additions
    entry.deletions += row.deletions
    map.set(day, entry)
  }
  return [...map.values()].sort((a, b) => a.day.localeCompare(b.day))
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

/**
 * 扎账：对一组仓库各采一次快照读数并落库（同小时幂等覆盖）。
 * 返回成功扎账的仓库数；采集失败的仓库跳过（下次再试）。
 */
export function takeGitSnapshots(
  store: GitSnapshotStore,
  repoPaths: string[],
  readReading: (repoPath: string) => import('./git-repo').GitRepoSnapshotReading | null,
): number {
  const now = Date.now()
  const hour = localHourKey(now)
  const rows: GitSnapshotRow[] = []
  for (const repoPath of repoPaths) {
    const reading = readReading(repoPath)
    if (!reading) continue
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
  if (rows.length > 0) store.record(rows)
  return rows.length
}

const DAY_LABEL = ['日', '一', '二', '三', '四', '五', '六']

/**
 * 历史曲线：优先用快照差值；快照覆盖不到的时段（从未扎账/应用没开）
 * 自动回退 git log 直算，保证选任何窗口都有完整曲线。
 * 1 天 → 24 小时点；7/30 天 → 日点。
 */
export function queryGitHistory(
  store: GitSnapshotStore,
  repoPaths: string[],
  options: GitHistoryOptions,
): GitHistoryResult {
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
    return { ...historyFromGit(repoPaths, days), granularity, lastSnapshotHour }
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
}

/* git 回退的结果缓存：同仓库+窗口 5 分钟内直接复用（git log 365 天要 1-2 秒） */
const heatmapGitCache = new Map<string, { at: number; result: GitHeatmapResult }>()
const HEATMAP_GIT_TTL = 5 * 60 * 1000

/**
 * 热力图数据：快照差值按日聚合（毫秒级），快照覆盖不足时回退 git log 直算（带缓存）。
 * 快照模式的时间轴对齐到「最早快照日」，更早的日子快照永远补不上 → 让 git 兜底。
 */
export function queryGitHeatmap(
  store: GitSnapshotStore,
  repoPaths: string[],
  options: GitHeatmapOptions,
): GitHeatmapResult {
  const { days } = options
  if (repoPaths.length === 0) {
    return { ok: false, error: '没有绑定仓库', total: 0, days, source: 'snapshot', daily: [] }
  }

  const merged = new Map<string, GitHeatmapPoint>()
  let anySnapshot = false
  let earliestDay: string | null = null
  for (const repoPath of repoPaths) {
    const snapshots = store.listSince(repoPath, '2000-01-01 00:00')
    if (snapshots.length < 2) continue
    anySnapshot = true
    for (const delta of deriveHourlyDeltas(snapshots)) {
      const day = delta.hour.slice(0, 10)
      if (earliestDay === null || day < earliestDay) earliestDay = day
      const entry = merged.get(day) ?? { day, commits: 0, additions: 0, deletions: 0 }
      entry.commits += delta.commits
      entry.additions += delta.additions
      entry.deletions += delta.deletions
      merged.set(day, entry)
    }
  }

  /* 快照覆盖不到窗口大头（刚启用/应用没开）→ git log 直算兜底 */
  const windowStartDay = localDayKey(Date.now() - (days - 1) * 86400000)
  const coverageOk = anySnapshot && earliestDay !== null && earliestDay <= windowStartDay
  if (!coverageOk) {
    const cacheKey = `${days}|${repoPaths.join('\n')}`
    const cached = heatmapGitCache.get(cacheKey)
    if (cached && Date.now() - cached.at < HEATMAP_GIT_TTL) return cached.result
    const result = heatmapFromGit(repoPaths, days)
    heatmapGitCache.set(cacheKey, { at: Date.now(), result })
    return result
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
  return { ok: true, total, days, source: 'snapshot', daily: points }
}

/** 热力图窗口起点：今天往回 days 天，再退到所在周的周一（首列无补位空窗） */
function weekAlignedStart(days: 90 | 365): Date {
  const d = new Date()
  d.setDate(d.getDate() - (days - 1))
  const dow = d.getDay() // 0=周日
  d.setDate(d.getDate() - (dow === 0 ? 6 : dow - 1))
  return d
}

/** 回退路径：git log 直算（含增删行，与 historyFromGit 同口径但窗口 90/365 天） */
function heatmapFromGit(repoPaths: string[], days: 90 | 365): GitHeatmapResult {
  const merged = new Map<string, { commits: number; additions: number; deletions: number }>()
  let total = 0
  for (const repoPath of repoPaths) {
    const result = gitLogDeltas(repoPath, days + 7)
    for (const [key, entry] of result) {
      const target = merged.get(key) ?? { commits: 0, additions: 0, deletions: 0 }
      target.commits += entry.commits
      target.additions += entry.additions
      target.deletions += entry.deletions
      merged.set(key, target)
    }
  }
  const points: GitHeatmapPoint[] = []
  const start = weekAlignedStart(days)
  for (let d = new Date(start); d <= new Date(); d.setDate(d.getDate() + 1)) {
    const key = localDayKey(d.getTime())
    const entry = merged.get(key)
    const commits = entry?.commits ?? 0
    total += commits
    points.push({
      day: key, commits,
      additions: entry?.additions ?? 0, deletions: entry?.deletions ?? 0,
    })
  }
  return { ok: true, total, days, source: 'git', daily: points }
}

/** 回退路径：直接从 git log 聚合（与实时统计同口径），供快照不足时使用 */
function historyFromGit(repoPaths: string[], days: 1 | 7 | 30): GitHistoryResult {
  const granularity = days === 1 ? 'hour' : 'day'
  const points: GitHistoryResult['points'] = []
  const merged = new Map<string, { commits: number; additions: number; deletions: number }>()
  for (const repoPath of repoPaths) {
    const result = gitLogDeltas(repoPath, days)
    for (const [key, entry] of result) {
      const target = merged.get(key) ?? { commits: 0, additions: 0, deletions: 0 }
      target.commits += entry.commits
      target.additions += entry.additions
      target.deletions += entry.deletions
      merged.set(key, target)
    }
  }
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

/** 从 git log 直接聚合每小时/每日增量（快照回退路径） */
function gitLogDeltas(repoPath: string, days: number): Map<string, { commits: number; additions: number; deletions: number }> {
  const out = new Map<string, { commits: number; additions: number; deletions: number }>()
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process')
  const result = spawnSync('git', [
    'log', '--since', String(Math.floor((Date.now() - days * 86400000) / 1000)),
    '--no-merges', '--pretty=format:%at', '--numstat',
  ], {
    cwd: repoPath, timeout: 8000, encoding: 'utf8',
    /* --numstat 按年窗口输出轻松破 1MB（默认 maxBuffer 会杀进程→热力图 365 天全空），给足余量 */
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PATH: `${process.env.PATH}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin` },
  })
  if (result.status !== 0) return out
  let currentKey: string | null = null
  for (const rawLine of (result.stdout ?? '').split('\n')) {
    const line = rawLine.trim()
    if (!line) { currentKey = null; continue }
    if (/^\d+$/.test(line)) {
      const ts = Number(line) * 1000
      currentKey = days === 1 ? localHourKey(ts) : localDayKey(ts)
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
