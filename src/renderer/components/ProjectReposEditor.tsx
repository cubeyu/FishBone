import { projectsT as t } from '../messages/projects'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Dropdown } from './common/Dropdown'
import { Icon } from './common/ui'
import type { ProjectRepo } from '../../shared/models'

interface ProbeInfo {
  ok: boolean
  info?: { root: string; remoteUrl: string | null; branch: string | null }
  error?: string
}

interface Props {
  repos: ProjectRepo[]
  onChange: (repos: ProjectRepo[]) => void
  /** 弹窗 tabs 行右侧的挂载点：「添加仓库」下拉 portal 到这里，和「添加一项」同位 */
  toolbarSlot?: HTMLElement | null
  /** 选文件夹对话框的默认位置：项目保存目录 */
  defaultDir?: string
}

/** 条目类型中文名（列表只收 Git 仓库；folder 由文件夹头行渲染，不进此表） */
const KIND_LABEL: Record<string, string> = { get git() { return t('gitRepositories') } }

/** 是文件夹节点：folder 记录（一对多的「一」） */
const isFolderHead = (repo: ProjectRepo) => repo.kind === 'folder'

/**
 * 开发配置 tab 的仓库列表：文件夹 → 仓库一对多绑定。
 * 添加文件夹自动发现其中的 Git 仓库挂其下；文件夹行显示包含的仓库数，
 * 删除文件夹连带全部子仓库；不存在独立仓库条目。
 */
export function ProjectReposEditor({ repos, onChange, toolbarSlot, defaultDir }: Props) {
  /* 每行仓库的探测结果：path → 结果；选中/发现后即时探测 */
  const [probes, setProbes] = useState<Map<string, ProbeInfo>>(new Map())
  const [scanning, setScanning] = useState(false)
  const [scanNote, setScanNote] = useState('')
  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  const probeOne = (repoPath: string) => {
    window.desktopApi?.git.probeRepo(repoPath).then((result) => {
      if (!aliveRef.current) return
      setProbes((prev) => new Map(prev).set(repoPath, result ?? { ok: false, error: t('detectionFailed') }))
    }).catch(() => undefined)
  }

  /* 旧数据归组：列表只管 Git 仓库——先剔除历史遗留的设计文件条目（接口/数据库，归知识库管），
   * 再保证所有仓库都有「文件夹 → 仓库」结构：① 路径位于已有文件夹下 → 挂过去；
   * ② 无处可挂的按各自父目录合成文件夹记录。只跑一次，有变化才写回。 */
  const normalizedRef = useRef(false)
  useEffect(() => {
    if (normalizedRef.current) return
    normalizedRef.current = true
    let next = repos.filter((r) => r.kind === 'folder' || (r.kind ?? 'git') === 'git')
    let changed = next.length !== repos.length
    const folders = next.filter((r) => r.kind === 'folder')
    const dirname = (p: string) => {
      const trimmed = p.replace(/\/+$/, '')
      const cut = trimmed.lastIndexOf('/')
      return cut > 0 ? trimmed.slice(0, cut) : trimmed
    }
    /* ① 收编进已有文件夹 */
    for (let i = 0; i < next.length; i++) {
      const repo = next[i]
      if (repo.parent || repo.kind === 'folder') continue
      const folder = folders.find((f) => repo.path.startsWith(f.path + '/'))
      if (folder) { next[i] = { ...repo, parent: folder.path }; changed = true }
    }
    /* ② 其余按父目录合成文件夹，消灭平铺条目 */
    const byParent = new Map<string, ProjectRepo[]>()
    for (const repo of next) {
      if (repo.parent || repo.kind === 'folder') continue
      const parent = dirname(repo.path)
      if (!parent || parent === '/') continue
      const list = byParent.get(parent) ?? []
      list.push(repo)
      byParent.set(parent, list)
    }
    for (const [parent, children] of byParent) {
      if (!next.some((r) => r.path === parent)) {
        const idx = next.findIndex((r) => children.some((c) => c.path === r.path))
        next.splice(idx, 0, { path: parent, source: 'manual', kind: 'folder' })
      }
      for (const child of children) {
        const idx = next.findIndex((r) => r.path === child.path)
        next[idx] = { ...next[idx], parent }
      }
      changed = true
    }
    if (changed) onChange(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* 已有仓库（编辑打开时）立即探测一轮，让用户看到分支确认没绑错；设计文件不需要 git 探测 */
  useEffect(() => {
    for (const repo of repos) if ((repo.kind ?? 'git') === 'git') probeOne(repo.path)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** 添加文件夹（一对多）：文件夹成为唯一入口记录，发现的仓库全部挂其下（parent = 文件夹路径）。
   * 选目录对话框默认定位到项目保存目录（defaultDir）。 */
  const addFolder = () => {
    window.desktopApi?.dialog.pickDirectory(defaultDir).then(async (dir) => {
      if (!dir) return
      setScanning(true)
      setScanNote('')
      try {
        const found = await window.desktopApi?.git.discover(dir) ?? []
        /* 所选是某仓库的子目录时 discover 找不到（祖先方向不在扫描范围），用 probe 兕底拿仓库根 */
        const probe = await window.desktopApi?.git.probeRepo(dir)
        const probeRoot = probe?.ok ? probe.info?.root ?? dir : null
        const roots = new Set(found)
        if (probeRoot) roots.add(probeRoot)

        const next = [...repos]
        const added: ProjectRepo[] = []
        let changed = false
        /* 所选目录本身就是 git 仓库根：它只能作为仓库条目存在（库里主键是 projectId+path，
           同一路径不能再存一条 folder）；历史误存成 folder 的旧数据在这里就地改回 git 条目 */
        const dirIsRepo = roots.has(dir)
        const dirIndex = next.findIndex((repo) => repo.path === dir)
        if (dirIsRepo) {
          if (dirIndex < 0) {
            added.push({ path: dir, source: 'manual', kind: 'git' })
          } else if (next[dirIndex].kind === 'folder') {
            const { parent: _dropped, ...rest } = next[dirIndex]
            next[dirIndex] = { ...rest, kind: 'git' }
            changed = true
          }
        } else if (dirIndex < 0) {
          next.push({ path: dir, source: 'manual', kind: 'folder' })
          changed = true
        }
        const known = new Set(repos.map((repo) => repo.path))
        for (const root of roots) {
          if (root === dir) continue /* 目录自身已在上面处理 */
          if (known.has(root)) {
            /* 旧独立条目收编进文件夹：更新 parent 指向 */
            const idx = next.findIndex((r) => r.path === root)
            if (idx >= 0 && next[idx].parent !== dir) {
              next[idx] = { ...next[idx], parent: dir }
              changed = true
            }
            continue
          }
          added.push({ path: root, source: 'auto', kind: 'git', parent: dir })
        }
        /* 新发现的仓库要真正入列：added 只负责计数与探测，不拼进 next 会出现「新增 7 个」但列表不显示 */
        if (added.length > 0) next.push(...added)
        if (added.length > 0 || changed) onChange(next)
        for (const repo of added) probeOne(repo.path)
        /* 新加入的仓库立即采一次快照：不等整点 / 进页自动补扎，代码页打开就有数据，
           不再先闪一段「仓库数据还没采集完成」。后台跑，不阻塞弹窗 */
        const newlyBound = new Set(added.map((repo) => repo.path))
        if (dirIsRepo && dirIndex >= 0) newlyBound.add(dir)
        const collectPaths = [...newlyBound].filter((repoPath) => (next.find((r) => r.path === repoPath)?.kind ?? 'git') === 'git')
        if (collectPaths.length > 0) {
          window.desktopApi?.git.snapshotNow(collectPaths).catch(() => undefined)
        }

        const repoCount = added.filter((r) => (r.kind ?? 'git') === 'git').length
        setScanNote(roots.size === 0
          ? t('noGitRepositoriesFoundInThisFolder')
          : repoCount > 0 ? t('foundRepositoriesAdded', { total: roots.size, count: repoCount }) : t('foundRepositoriesAllAlreadyListed', { total: roots.size }))
      } finally {
        if (aliveRef.current) setScanning(false)
      }
    }).catch(() => undefined)
  }

  const remove = (repoPath: string) => {
    onChange(repos.filter((repo) => repo.path !== repoPath))
    setProbes((prev) => { const next = new Map(prev); next.delete(repoPath); return next })
  }

  /** 删除文件夹：一对多绑定，文件夹移除时其下仓库全部取消关联（一并移除） */
  const removeFolder = (folderPath: string) => {
    onChange(repos.filter((repo) => repo.path !== folderPath && repo.parent !== folderPath))
    setProbes((prev) => {
      const next = new Map(prev)
      for (const repo of repos) if (repo.path === folderPath || repo.parent === folderPath) next.delete(repo.path)
      return next
    })
  }

  /** 按插入顺序渲染：文件夹节点带头（显示含仓库数 + 连带删除），子仓库缩进挂在下面 */
  const renderRows = () => {
    const taken = new Set<string>()
    const rows: React.ReactNode[] = []
    for (const repo of repos) {
      if (taken.has(repo.path)) continue
      if (!isFolderHead(repo)) {
        taken.add(repo.path)
        rows.push(
          <li className="repo-orphan" key={repo.path} role="listitem">
            <RepoRow repo={repo} probe={probes.get(repo.path)} onRemove={() => remove(repo.path)} />
          </li>
        )
        continue
      }
      const children = repos.filter((r) => r.parent === repo.path)
      for (const c of children) taken.add(c.path)
      taken.add(repo.path)
      rows.push(
        <li className="repo-folder" key={repo.path} role="listitem">
          <RepoRow
            repo={repo}
            folderHead
            childCount={children.length}
            onRemove={() => removeFolder(repo.path)}
            removeTitle={t('removeFolderAndAllItsRepositories')}
          />
          {children.map((child) => (
            <RepoRow key={child.path} repo={child} probe={probes.get(child.path)} onRemove={() => remove(child.path)} child />
          ))}
        </li>
      )
    }
    return rows
  }

  return (
    <div className="field">
      <label>{t('repositoryFolders')}</label>

      {repos.length > 0 && (
        <ul className="repo-list" role="list">
          {renderRows()}
        </ul>
      )}

      {/* 「添加仓库」下拉：portal 到弹窗 tabs 行右侧（DOM 后代，样式仍走 .project-modal-bar 作用域） */}
      {toolbarSlot && createPortal(
        <Dropdown
          trigger={<button type="button" className="task-create"><Icon name="plus" size={14} />{t('addRepository')}</button>}
          triggerTitle={t('selectAFolderToDiscoverItsGitRepositories')}
          align="right"
          width={180}
          menuClassName="project-modal-menu"
          items={[
            { key: 'folder', label: scanning ? t('scanning') : t('addFolder'), icon: <Icon name="folder" size={15} />, disabled: scanning, onSelect: addFolder },
          ]}
        />,
        toolbarSlot,
      )}

      {scanNote && <span className="hint">{scanNote}</span>}

      <span className="hint">
        {t('linkAFolderToDiscoverItsGitRepositoriesUp')}</span>
    </div>
  )
}

/**
 * 单条仓库行。
 * folderHead：文件夹节点头（folder 图标 + 路径 + 含仓库数 + 连带删除）；
 * child：子仓库，缩进显示在所属文件夹下；平铺：兼容旧数据中的无分组条目。
 */
function RepoRow({ repo, probe, onRemove, child = false, folderHead = false, childCount = 0, removeTitle }: {
  repo: ProjectRepo
  probe?: ProbeInfo
  onRemove: () => void
  child?: boolean
  folderHead?: boolean
  childCount?: number
  removeTitle?: string
}) {
  const kind = repo.kind ?? 'git'
  return (
    <div className={`repo-row${child ? ' repo-row-child' : ''}${folderHead ? ' repo-folder-row' : ''}`}>
      {folderHead
        ? <Icon name="folder" size={15} />
        : <span className={`repo-dot${kind !== 'git' ? ' ok' : probe?.ok ? ' ok' : probe ? ' bad' : ''}`} aria-hidden="true" />}
      <div className="repo-info">
        <code className="repo-path" title={repo.path}>{repo.path}</code>
        <span className="repo-meta">
          {folderHead
            ? <>{t('addManually')}{childCount > 0 ? t('repositories', { count: childCount }) : t('noRepositoriesFound')}</>
            : <>
              <em className="repo-source">{KIND_LABEL[kind] ?? kind} · {repo.source === 'auto' ? t('scan') : t('manual')}</em>
              {kind === 'git' && probe === undefined && t('detecting')}
              {kind === 'git' && probe?.ok && probe.info && (
                <>
                  {probe.info.branch ? t('branch', { branch: probe.info.branch }) : t('detachedHead')}
                  {probe.info.remoteUrl ? ` · ${probe.info.remoteUrl}` : t('noRemote')}
                </>
              )}
              {kind === 'git' && probe && !probe.ok && <span className="repo-error"> {probe.error}</span>}
            </>
          }
        </span>
      </div>
      <button type="button" className="btn-ghost repo-remove" title={removeTitle ?? t('removeThisRepository')} aria-label={t('removeRepositoryAtPath', { action: removeTitle ?? t('remove'), path: repo.path })} onClick={onRemove}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
    </div>
  )
}
