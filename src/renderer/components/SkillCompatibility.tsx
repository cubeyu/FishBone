import { useCallback, useEffect, useRef, useState } from 'react'
import { IconRefresh, IconX } from '@tabler/icons-react'
import type { DesktopApi } from '../../shared/desktop-api'
import type { InstalledSkillInfo } from '../../shared/skills'
import { getLocale } from '../i18n'
import { shellT as t } from '../messages/shell'
import { Modal } from './Modal'
import { toast } from './common/Toast'

/** 只使用主进程脱敏后的状态；凭证数量不代表 Agent 已经连接。 */
type McpInfo = Awaited<ReturnType<DesktopApi['mcp']['status']>>
type Action = 'update' | 'overwrite' | 'repair'
/** 逐项保留失败原因，成功修复不计入要重连的宿主。 */
type Report = { done: number; total: number; repaired?: string; failures: string[] }

/** 版本与归属是两个独立结果，正文已一致不代表可以接管用户文件。 */
function installNote(item: InstalledSkillInfo): string {
  const version = item.bundledVersion ?? '' // 内置没有对应技能时不比较版本。
  if (item.state === 'no-bundled') return t('notBundled')
  if (item.state === 'current') {
    if (item.repairReceiptSha256) return t('receiptMismatch', { version })
    return t(item.ownership === 'managed' ? 'matchesBundle' : 'skillNotManaged', { version })
  }
  if (item.state === 'ahead') return t('newerThanBundle', { version })
  const gap = t(item.version === version ? 'skillSameVersion' : item.version > 0 ? 'olderThanBundle' : 'unversionedBundle', { version })
  return t(item.ownership === 'modified' ? 'modifiedCopy' : item.ownership === 'foreign' ? 'manualCopy' : 'canUpdate', { gap })
}

/** 保持检查和写入状态跨页签有效，避免切换页面时丢失结果或重复提交。 */
export function useMcpSettings(active: boolean, version?: string) {
  const [mcpInfo, setMcpInfo] = useState<McpInfo | null>(null) // 运行中的服务与内置清单。
  const statusId = useRef(0) // 慢请求不能覆盖开关或权限调整后的状态。
  const [notice, setNotice] = useState(false) // 用户打开概览即清除升级提示。
  const [inspection, setInspection] = useState<Awaited<ReturnType<DesktopApi['mcp']['installedSkills']>> | null>(null) // 一次扫描的副本及未核对目录。
  const [busy, setBusy] = useState<'scan' | 'write' | null>(null)
  const locked = useRef(false) // 同步阻止连点，直到写后复查结束。
  const [report, setReport] = useState<Report | null>(null)
  const [reconnect, setReconnect] = useState<string[]>([]) // 本次运行中成功替换过正文的客户端，按名称去重。

  /** 读取真实 MCP 进程状态，失败后不继续展示过期的运行状态。 */
  const loadMcp = useCallback(async () => {
    const id = ++statusId.current
    const next = await window.desktopApi?.mcp.status().catch(() => null)
    if (id === statusId.current) setMcpInfo(next ?? null)
  }, [])

  /** 手动检查与写后复扫都读取整份清单；失败时不保留可点击的旧快照。 */
  const scan = useCallback(async () => {
    try {
      setInspection(await window.desktopApi.mcp.installedSkills())
    } catch { setInspection(null) }
  }, [])

  /** 串行处理选中的安全副本，覆盖和修复只接受单项确认。每项失败都独立报告。 */
  const run = useCallback(async (action?: Action, targets: readonly InstalledSkillInfo[] = []) => {
    if (locked.current || !window.desktopApi || (action && !targets.length)) return
    if (action && action !== 'update' && targets.length !== 1) return
    locked.current = true
    setBusy(action ? 'write' : 'scan')
    setReport(null)
    try {
      if (!action) {
        await Promise.all([loadMcp(), scan()])
        return
      }
      const outcome: Report = { done: 0, total: targets.length, failures: [] }
      const updated = new Set<string>() // 只统计主进程写入并回读成功的正文。
      const api = window.desktopApi.mcp
      for (const item of targets) {
        try {
          const result = action === 'repair'
            ? await api.repairSkillReceipt(item.rootId, item.name, item.sha256, item.repairReceiptSha256 ?? '')
            : await api.updateInstalledSkill(item.rootId, item.name, action === 'overwrite', item.sha256)
          if ('error' in result) {
            outcome.failures.push(`${item.rootLabel} · ${item.name}: ${result.error}`)
            continue
          }
          outcome.done++
          if (action === 'repair') outcome.repaired = item.rootLabel
          else updated.add(item.rootLabel)
        } catch { outcome.failures.push(`${item.rootLabel} · ${item.name}: ${t('updateFailed')}`) }
      }
      if (updated.size) setReconnect(previous => [...new Set([...previous, ...updated])])
      setReport(outcome)
      await scan()
    } finally {
      locked.current = false
      setBusy(null)
    }
  }, [loadMcp, scan])

  useEffect(() => { void loadMcp() }, [loadMcp])
  useEffect(() => {
    if (active) { setNotice(false); void run() }
  }, [active, run])

  // 每个构建只自动检查一次。不缓存用户路径、凭证或可写授权，正文同版本换包也重新检查。
  const stamp = version && mcpInfo?.skills.length
    ? JSON.stringify([version, ...mcpInfo.skills.map(skill => [skill.name, skill.version, skill.sha256])]) : null
  useEffect(() => {
    if (!stamp || !window.desktopApi) return
    const key = 'fb.skillCompatibility'
    if (localStorage.getItem(key) === stamp) return
    if (active) {
      if (inspection && !busy) localStorage.setItem(key, stamp)
      return
    }
    let cancelled = false // 用户已进入设置则以完整扫描为准。
    void window.desktopApi.mcp.installedSkills(true).then(result => {
      if (cancelled) return
      localStorage.setItem(key, stamp)
      if (result.items.some(item => item.state === 'outdated' || item.repairReceiptSha256)) {
        setNotice(true)
        toast(t('skillAttention'))
      }
    }).catch(() => { /* 不记失败版本，下次启动重试。 */ })
    return () => { cancelled = true }
  }, [stamp, active, inspection, busy])

  return { version, mcpInfo, loadMcp, notice, inspection, busy, run, report, reconnect, dismiss: () => setReconnect([]) }
}

/** 概览使用同一个清单生成统计和按钮，避免提示与批量写入范围不一致。 */
export function SkillCompatibility({ model }: { model: ReturnType<typeof useMcpSettings> }) {
  const { version, mcpInfo, inspection, busy, run, report, reconnect, dismiss } = model
  const items = inspection?.items
  const [confirm, setConfirm] = useState<InstalledSkillInfo | null>(null) // 弹窗保留原始快照，不跟随复扫更换目标。
  const repair = Boolean(confirm?.repairReceiptSha256)
  const safe = items?.filter(item => item.updatable) ?? [] // 「全部更新」的唯一候选集。
  const review = items?.filter(item => item.state === 'outdated' && !item.updatable).length ?? 0
  const repairs = items?.filter(item => item.repairReceiptSha256).length ?? 0
  const counts = [safe.length && t('skillUpdates', { count: safe.length }), review && t('skillReview', { count: review }),
    repairs && t('skillRepairable', { count: repairs })].filter(Boolean)
  const separator = getLocale() === 'en' ? ', ' : '、'
  // 全部更新成功时直接把结果写进顶部状态行，不再另起一行重复「N 份副本」。
  const updatedAll = report && !report.repaired && report.done === report.total ? report.done : null
  const reportNote = report?.repaired ? t('skillRepaired', { root: report.repaired })
    : report && report.done < report.total ? t('partialUpdate', { done: report.done, total: report.total }) : ''
  const summary = busy ? t(busy === 'scan' ? 'checkingSkills' : 'skillUpdating')
    : !items ? t('skillCheckFailed')
    : [updatedAll !== null && t('copiesUpdated', { count: updatedAll }), counts.join(' · ')].filter(Boolean).join(' · ')
      || t('skillChecked', { count: items.length })

  return <section className="skill-compatibility" aria-busy={!!busy}>
    <div className="skill-check-head">
      <div>
        <div className="t">FishBone {version && `v${version}`}</div>
        {mcpInfo ? <div className="d">
          {t(mcpInfo.http.running ? 'skillServer' : 'skillStopped')} · {t('skillKeys', { count: mcpInfo.http.keys.length })}
          {mcpInfo.skills.map(skill => <span key={skill.name}> · {skill.name} v{skill.version}</span>)}
        </div> : !busy && <div className="form-error">{t('skillServerFailed')}</div>}
      </div>
      <button className="set-btn" disabled={!!busy} onClick={() => void run()}>
        <IconRefresh size={15} aria-hidden="true" />{t('skillCheck')}
      </button>
    </div>
    <div className="set-group">
      <div className="set-item">
        <div>
          <div className="t">{t('installedCopies')}</div>
          <div role="status" className={!items && !busy ? 'form-error' : 'd'}>{summary}</div>
          {!!inspection?.skipped.length && <div className="form-error skill-skipped">{t('skillSkipped', { hosts: inspection.skipped.join(separator) })}</div>}
        </div>
        {!!safe.length && <button className="set-btn primary" disabled={!!busy} onClick={() => void run('update', safe)}>{t('updateAll')}</button>}
      </div>
      {(reportNote || reconnect.length > 0) && <div className="set-item skill-result" role="status">
        {!!reportNote && <div>
          {reportNote}
          {!!report?.failures.length && <div className="form-error skill-failures">{report.failures.join('\n')}</div>}
        </div>}
        {!!reconnect.length && <div className="skill-reconnect">
          <span>{t('skillReconnect', { hosts: reconnect.join(separator) })}</span>
          <button className="set-btn" title={t('close')} aria-label={t('close')} onClick={dismiss}><IconX size={14} /></button>
        </div>}
      </div>}
      {items?.length === 0 && !inspection?.skipped.length && !busy && <div className="set-item"><div className="d">{t('installHint')}</div></div>}
      {items?.map(item => <div className="set-item set-item-path" key={`${item.rootId}/${item.name}`}>
        <div className="set-item-path-main">
          <div className="t">{item.rootLabel} <span className="d">{item.name} · {item.version > 0 ? `v${item.version}` : t('unversioned')}</span></div>
          <div className="d">{installNote(item)}</div>
          <code className="set-path set-path-inline" title={item.file}>{item.file}</code>
        </div>
        {(item.repairReceiptSha256 || item.state === 'outdated' || item.state === 'ahead') && (
          <button className="set-btn" disabled={!!busy} onClick={() => item.updatable ? void run('update', [item]) : setConfirm(item)}>
            {t(item.repairReceiptSha256 ? 'skillRepair' : item.updatable ? 'skillUpdate' : 'overwrite')}
          </button>
        )}
      </div>)}
    </div>
    {confirm && <Modal open title={t(repair ? 'skillRepairTitle' : 'overwriteSkill')} onClose={() => setConfirm(null)} width={560} footer={<>
      <button className="btn-ghost" onClick={() => setConfirm(null)}>{t('cancel')}</button>
      <button className={repair ? 'btn-primary' : 'btn-danger'} disabled={!!busy} onClick={() => {
        setConfirm(null)
        void run(repair ? 'repair' : 'overwrite', [confirm])
      }}>{t(repair ? 'skillRepair' : 'overwrite')}</button>
    </>}>
      <p className="modal-text">{t(repair ? 'skillRepairTarget' : 'overwriteTarget', { version: confirm.bundledVersion ?? '', root: confirm.rootLabel })}</p>
      <code className="set-path set-path-inline" title={confirm.file}>{confirm.file}</code>
      <p className="modal-text muted" style={{ marginTop: 10 }}>{t(repair ? 'skillRepairConfirm' : confirm.ownership === 'modified' ? 'overwriteChanges' : 'overwriteContent')}</p>
    </Modal>}
  </section>
}
