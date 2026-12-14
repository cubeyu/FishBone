import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'

/** 本地 git 仓库探测：验证目录是否为 git 仓库，并读出展示所需的轻量信息 */export interface GitRepoInfo {
  /** 仓库根目录（可能是所选目录的祖先） */
  root: string
  /** origin 远程地址；没有 remote 时为 null */
  remoteUrl: string | null
  /** 当前分支名；detached HEAD 时为 null */
  branch: string | null
}

export interface GitRepoProbe {
  ok: boolean
  info?: GitRepoInfo
  error?: string
}

/** git 命令超时：探测/分支/上游这类快命令 */
const GIT_TIMEOUT_MS = 5000
/** 30 天 numstat log：大仓实测 3s+，给足余量（异步不阻塞主进程） */
const GIT_LOG_TIMEOUT_MS = 30000

/** async spawn git：绝不冻结主进程（spawnSync 会让所有窗口的 IPC 一起卡死） */
function git(cwd: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): Promise<{ stdout: string; code: number } | null> {
  return new Promise((resolve) => {
    const child = spawn('git', args, {
      cwd,
      /* macOS 上 Electron 打包后 PATH 不含 /usr/local/bin、Xcode 工具链，显式补上 */
      env: { ...process.env, PATH: `${process.env.PATH}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin` },
    })
    let out = ''
    let settled = false
    const finish = (value: { stdout: string; code: number } | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(null) }, timeoutMs)
    child.stdout?.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.on('error', () => finish(null))
    child.on('close', (code) => finish({ stdout: out.trim(), code: code ?? -1 }))
  })
}

/**
 * 探测目录是否在 git 仓库内：先看 .git 是否就在本目录（快），
 * 不是再让 git 往上找（worktree / 子目录场景）。git 未安装或超时都归为「不可用」。
 */
export async function probeGitRepo(directory: string): Promise<GitRepoProbe> {
  if (!directory || !fs.existsSync(directory)) {
    return { ok: false, error: '目录不存在' }
  }
  const direct = path.join(directory, '.git')
  if (!fs.existsSync(direct)) {
    /* 所选目录可能只是仓库的子目录：用 git 往上找根 */
    const rootResult = await git(directory, ['rev-parse', '--show-toplevel'])
    if (!rootResult || rootResult.code !== 0) {
      return { ok: false, error: '这个目录不是 git 仓库（没有找到 .git）' }
    }
    return finishProbe(rootResult.stdout)
  }
  return finishProbe(directory)
}

async function finishProbe(root: string): Promise<GitRepoProbe> {
  const remote = await git(root, ['remote', 'get-url', 'origin'])
  const branch = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch === null) {
    return { ok: false, error: 'git 命令执行失败，请确认已安装 git' }
  }
  /* detached HEAD：abbrev-ref 返回 'HEAD'，改用短 hash 表示当前所在提交 */
  let branchName: string | null = null
  if (branch.code === 0) {
    branchName = branch.stdout !== 'HEAD'
      ? branch.stdout
      : (await git(root, ['rev-parse', '--short', 'HEAD']))?.stdout ?? null
  }
  return {
    ok: true,
    info: {
      root,
      remoteUrl: remote && remote.code === 0 ? remote.stdout : null,
      branch: branchName,
    },
  }
}

/* ── 代码统计 ──────────────────────────────────────────────────────── */

export interface GitDayStats {
  /** 本地日历日 YYYY-MM-DD */
  day: string
  commits: number
  additions: number
  deletions: number
}

export interface GitRepoStats {
  /** 当前分支名；detached HEAD 时返回短 hash（如 a1b2c3d），空仓库为 null */
  branch: string | null
  /** 今日（本地日历日）提交数与增删行 */
  today: { commits: number; additions: number; deletions: number }
  /** 近 7 天（含今天）按日统计，升序 */
  days: GitDayStats[]
  /** 近 30 天提交总数 */
  commits30d: number
  /** 工作区未提交的改动行数（ staged + unstaged，不含 untracked） */
  uncommitted: { additions: number; deletions: number; files: number }
  /** 最近一次提交时间（毫秒）；空仓库为 null */
  lastCommitAt: number | null
  /** 领先/落后上游的提交数；没有上游时为 null */
  ahead: number | null
  behind: number | null
}

export interface GitStatsResult {
  ok: boolean
  stats?: GitRepoStats
  error?: string
}

/** 一次 git log 行：hash 与 author 时间戳，中间用不可打印分隔符防歧义 */
const FIELD_SEP = '\u001f'
const REC_SEP = '\u001e'

/** 本地日历日 key：git 的日期按作者时区，这里统一换算成本机时区 */
function localDay(ts: number): string {
  const d = new Date(ts)
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * 仓库代码统计：一次 git log 拉近 30 天（含 numstat）在内存聚合，
 * 未提交改动单独一次 diff --numstat。大仓库也只扫 30 天，耗时可控。
 */
export async function gitRepoStats(repoPath: string): Promise<GitStatsResult> {
  const probe = await probeGitRepo(repoPath)
  if (!probe.ok || !probe.info) return { ok: false, error: probe.error }

  const root = probe.info.root
  const since = Date.now() - 30 * 86400000
  /* 只取近 30 天：--since 按提交时间过滤，比全量 log 快得多 */
  const log = await git(root, [
    'log', '--since', String(Math.floor(since / 1000)), '--no-merges',
    '--pretty=format:%at', '--numstat',
  ], GIT_LOG_TIMEOUT_MS)
  if (log === null) return { ok: false, error: 'git log 执行失败' }

  /* 解析：commit 行（纯时间戳）与 numstat 行（增 删 路径）交替出现 */
  const dayMap = new Map<string, GitDayStats>()
  let commits30d = 0
  let lastCommitAt: number | null = null
  let current: GitDayStats | null = null
  for (const rawLine of log.stdout.split('\n')) {
    const line = rawLine.trim()
    if (!line) { current = null; continue }
    if (/^\d+$/.test(line)) {
      /* 新 commit 行 */
      commits30d += 1
      const ts = Number(line) * 1000
      if (lastCommitAt === null || ts > lastCommitAt) lastCommitAt = ts
      const key = localDay(ts)
      current = dayMap.get(key) ?? { day: key, commits: 0, additions: 0, deletions: 0 }
      current.commits += 1
      dayMap.set(key, current)
      continue
    }
    if (current) {
      /* numstat：二进制文件增删列是 '-'，跳过 */
      const parts = line.split('\t')
      if (parts.length >= 2) {
        const add = Number(parts[0])
        const del = Number(parts[1])
        if (Number.isFinite(add) && Number.isFinite(del)) {
          current.additions += add
          current.deletions += del
        }
      }
    }
  }

  /* 补齐近 7 天空位（升序），图表不用处理缺日 */
  const days: GitDayStats[] = []
  const now = new Date()
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    const key = localDay(d.getTime())
    days.push(dayMap.get(key) ?? { day: key, commits: 0, additions: 0, deletions: 0 })
  }

  const todayKey = localDay(Date.now())
  const todayEntry = dayMap.get(todayKey)

  /* 未提交改动：staged + unstaged；untracked 不算行数 */
  const diff = await git(root, ['diff', 'HEAD', '--numstat'], 10000)
  let uncommitted = { additions: 0, deletions: 0, files: 0 }
  if (diff && diff.code === 0) {
    for (const line of diff.stdout.split('\n')) {
      const parts = line.trim().split('\t')
      if (parts.length >= 2) {
        const add = Number(parts[0])
        const del = Number(parts[1])
        if (Number.isFinite(add) && Number.isFinite(del)) {
          uncommitted.additions += add
          uncommitted.deletions += del
          uncommitted.files += 1
        }
      }
    }
  }

  /* 与上游的领先/落后：没有上游（如本地新分支）时为 null */
  let ahead: number | null = null
  let behind: number | null = null
  const upstream = await git(root, ['rev-parse', '--abbrev-ref', '@{u}'])
  if (upstream && upstream.code === 0) {
    const counts = await git(root, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'], 10000)
    if (counts && counts.code === 0) {
      const [a, b] = counts.stdout.split(/\s+/).map(Number)
      if (Number.isFinite(a)) ahead = a
      if (Number.isFinite(b)) behind = b
    }
  }

  return {
    ok: true,
    stats: {
      branch: probe.info.branch,
      today: {
        commits: todayEntry?.commits ?? 0,
        additions: todayEntry?.additions ?? 0,
        deletions: todayEntry?.deletions ?? 0,
      },
      days,
      commits30d,
      uncommitted,
      lastCommitAt,
      ahead,
      behind,
    },
  }
}

/* ── 目录自动发现 ──────────────────────────────────────────────────── */

/** 扫描目录找 git 仓库：跳过 node_modules / 隐藏目录，限深防大目录卡死 */
const SCAN_MAX_DEPTH = 4
const SCAN_SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.pnpm-store', 'DerivedData', '.next', '.cache'])
const SCAN_MAX_FOUND = 30

/**
 * 在所选目录下自动发现 git 仓库（含自身）。
 * monorepo（pnpm workspace 等）一个目录下常有多个 .git；限深 4 层、
 * 跳过依赖与构建目录，找到即返回（不再深入该子树，子模块场景按需再加）。
 */
export function discoverGitRepos(directory: string): string[] {
  const found: string[] = []
  if (!directory || !fs.existsSync(directory)) return found

  const walk = (dir: string, depth: number): void => {
    if (found.length >= SCAN_MAX_FOUND || depth > SCAN_MAX_DEPTH) return
    /* 命中 .git 目录（或 worktree 的 .git 文件）即算一个仓库，不再深入 */
    if (fs.existsSync(path.join(dir, '.git'))) {
      found.push(dir)
      return
    }
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return /* 无权限目录直接跳过 */
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('.') || SCAN_SKIP_DIRS.has(entry.name)) continue
      walk(path.join(dir, entry.name), depth + 1)
    }
  }
  walk(directory, 0)
  return found
}

/* ── 多仓统计 ──────────────────────────────────────────────────────── */

/** 单仓一行摘要：统计卡的分仓列表用 */
export interface GitRepoSummary {
  path: string
  /** 目录名（展示用，路径最后一节） */
  name: string
  branch: string | null
  /** 领先/落后上游的提交数；没有上游时为 null */
  ahead: number | null
  behind: number | null
  today: { commits: number; additions: number; deletions: number }
  commits30d: number
  lastCommitAt: number | null
  /** 该仓未提交改动（分仓列表里标出哪个仓还没提交） */
  uncommitted: { additions: number; deletions: number; files: number }
}

export interface GitMultiStats {
  /** 各仓汇总之和 */
  today: { commits: number; additions: number; deletions: number }
  days: GitDayStats[]
  commits30d: number
  uncommitted: { additions: number; deletions: number; files: number }
  lastCommitAt: number | null
  /** 分仓列表；探测失败的仓库不在此列，进 errors */
  repos: GitRepoSummary[]
  /** 探测失败的仓库：path + 原因（目录被删、损坏等） */
  errors: Array<{ path: string; error: string }>
}

export interface GitMultiStatsResult {
  ok: boolean
  stats?: GitMultiStats
  error?: string
}

/** 多仓聚合：逐仓跑 gitRepoStats 再合并；单仓失败不拖垮整组。并发跑不阻塞主进程 */
export async function gitMultiStats(repoPaths: string[]): Promise<GitMultiStatsResult> {
  if (repoPaths.length === 0) return { ok: false, error: '没有绑定仓库' }
  const results = await Promise.all(repoPaths.map((p) => gitRepoStats(p)))
  const merged: GitMultiStats = {
    today: { commits: 0, additions: 0, deletions: 0 },
    days: [],
    commits30d: 0,
    uncommitted: { additions: 0, deletions: 0, files: 0 },
    lastCommitAt: null,
    repos: [],
    errors: [],
  }
  let anyOk = false
  for (let i = 0; i < repoPaths.length; i += 1) {
    const repoPath = repoPaths[i]
    const result = results[i]
    if (!result.ok || !result.stats) {
      merged.errors.push({ path: repoPath, error: result.error ?? '探测失败' })
      continue
    }
    anyOk = true
    const s = result.stats
    merged.today.commits += s.today.commits
    merged.today.additions += s.today.additions
    merged.today.deletions += s.today.deletions
    merged.commits30d += s.commits30d
    merged.uncommitted.additions += s.uncommitted.additions
    merged.uncommitted.deletions += s.uncommitted.deletions
    merged.uncommitted.files += s.uncommitted.files
    if (s.lastCommitAt !== null && (merged.lastCommitAt === null || s.lastCommitAt > merged.lastCommitAt)) {
      merged.lastCommitAt = s.lastCommitAt
    }
    /* 7 天曲线按 day 对齐合并（gitRepoStats 已保证 7 天连续升序） */
    if (merged.days.length === 0) {
      merged.days = s.days.map((d) => ({ ...d }))
    } else {
      for (let i = 0; i < s.days.length; i += 1) {
        const target = merged.days[i]
        if (target && target.day === s.days[i].day) {
          target.commits += s.days[i].commits
          target.additions += s.days[i].additions
          target.deletions += s.days[i].deletions
        }
      }
    }
    merged.repos.push({
      path: repoPath,
      name: path.basename(repoPath) || repoPath,
      branch: s.branch,
      ahead: s.ahead,
      behind: s.behind,
      today: { ...s.today },
      commits30d: s.commits30d,
      lastCommitAt: s.lastCommitAt,
      uncommitted: { ...s.uncommitted },
    })
  }
  if (!anyOk) {
    return { ok: false, error: merged.errors[0]?.error ?? '所有仓库都不可用' }
  }
  return { ok: true, stats: merged }
}

/* ── 快照采集 ──────────────────────────────────────────────────────── */

/** 单仓快照读数：扎账时刻的完整页面数据（扎账时跑一次 git，页面纯读库） */
export interface GitRepoSnapshotReading {
  repoPath: string
  branch: string | null
  totalCommits: number
  additions30d: number
  deletions30d: number
  uncommittedFiles: number
  uncommittedAdditions: number
  uncommittedDeletions: number
  lastCommitAt: number | null
  ahead: number | null
  behind: number | null
  todayCommits: number
  todayAdditions: number
  todayDeletions: number
  commits30d: number
  days7: Array<{ day: string; commits: number; additions: number; deletions: number }>
}

/** 采一个仓的快照读数：gitRepoStats 一次拿全（today/7天/30天/未提交/分支）+ 全历史提交数 */
export async function readGitSnapshot(repoPath: string): Promise<GitRepoSnapshotReading | null> {
  const result = await gitRepoStats(repoPath)
  if (!result.ok || !result.stats) return null
  const probe = await probeGitRepo(repoPath)
  if (!probe.ok || !probe.info) return null
  const root = probe.info.root
  /* 全历史提交数：快照增量的基准（小时差值 = 该小时新提交数） */
  const count = await git(root, ['rev-list', '--count', 'HEAD'], 10000)
  const totalCommits = count && count.code === 0 ? Number(count.stdout) || 0 : 0
  const s = result.stats
  return {
    repoPath,
    branch: s.branch,
    totalCommits,
    additions30d: s.days.reduce((sum, d) => sum + d.additions, 0),
    deletions30d: s.days.reduce((sum, d) => sum + d.deletions, 0),
    uncommittedFiles: s.uncommitted.files,
    uncommittedAdditions: s.uncommitted.additions,
    uncommittedDeletions: s.uncommitted.deletions,
    lastCommitAt: s.lastCommitAt,
    ahead: s.ahead,
    behind: s.behind,
    todayCommits: s.today.commits,
    todayAdditions: s.today.additions,
    todayDeletions: s.today.deletions,
    commits30d: s.commits30d,
    days7: s.days,
  }
}

