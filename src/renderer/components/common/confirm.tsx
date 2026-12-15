import { taskT } from '../../messages/tasks'
/** 应用内确认/提示弹窗：替代 window.confirm / window.alert，统一走 Modal 的视觉与键盘行为 */

import React, { useEffect, useState } from 'react'
import { Modal } from '../Modal'

export interface ConfirmOptions {
  title: string
  /** 正文：字符串按一段文字渲染，也可传 React 节点放列表 */
  message?: React.ReactNode
  confirmLabel?: string
  /** null 表示只有确认按钮（提示语义），默认显示取消 */
  cancelLabel?: string | null
  /** 危险操作用红色按钮 */
  danger?: boolean
}

interface RequestState {
  options: ConfirmOptions
  resolve: (confirmed: boolean) => void
}

/** 同一时刻只保留一个弹窗：后来的顶掉前一个，前一个按取消返回 */
let active: RequestState | null = null
const listeners = new Set<(state: RequestState | null) => void>()

function emit(): void {
  for (const listener of listeners) listener(active)
}

function openDialog(options: ConfirmOptions): Promise<boolean> {
  active?.resolve(false)
  return new Promise((resolve) => {
    active = { options, resolve }
    emit()
  })
}

/** 二次确认：确定返回 true，取消 / Esc / 点遮罩返回 false */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return openDialog(options)
}

/** 只有「知道了」一个按钮的提示框，用于放不下的说明或多行结果 */
export function alertDialog(options: Omit<ConfirmOptions, 'cancelLabel'>): Promise<void> {
  return openDialog({ ...options, cancelLabel: null }).then(() => undefined)
}

/** 多行清单提示：给放不进 toast 的结果列表用（如被跳过的文件） */
export function alertLines(title: string, lines: ReadonlyArray<string>, lead?: string): void {
  void alertDialog({
    title,
    message: (
      <div className="modal-text">
        {lead && <p style={{ margin: 0 }}>{lead}</p>}
        <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--muted)' }}>
          {lines.map((line) => <li key={line}>{line}</li>)}
        </ul>
      </div>
    ),
  })
}

/** 挂在根节点一次即可；没有待处理请求时不渲染任何东西 */
export function ConfirmHost(): React.JSX.Element | null {
  const [state, setState] = useState<RequestState | null>(active)

  useEffect(() => {
    listeners.add(setState)
    return () => { listeners.delete(setState) }
  }, [])

  if (!state) return null
  const { options } = state
  const close = (confirmed: boolean) => {
    const pending = active
    active = null
    emit()
    pending?.resolve(confirmed)
  }

  return (
    <Modal
      open
      title={options.title}
      onClose={() => close(false)}
      width={520}
      footer={<>
        {options.cancelLabel !== null && (
          <button className="btn-ghost" onClick={() => close(false)}>{options.cancelLabel ?? taskT('cancel')}</button>
        )}
        <button
          className={options.danger ? 'btn-danger' : 'btn-primary'}
          onClick={() => close(true)}
        >{options.confirmLabel ?? taskT('confirm')}</button>
      </>}
    >
      {typeof options.message === 'string'
        ? <p className="modal-text" style={{ whiteSpace: 'pre-line' }}>{options.message}</p>
        : options.message ?? null}
    </Modal>
  )
}
