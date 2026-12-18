import { assetsMessages as t } from '../../messages/assets'
import { useState } from 'react'
import { Popover } from '../common/Popover'

/** 素材视图偏好：存 localStorage，跨启动保留 */
export interface MaterialViewPrefs {
  /** 网格 = 瀑布流卡片；列表 = 单列行 */
  layout: 'grid' | 'list'
  /** 填充 = 裁切满卡；适应 = 原比例完整显示 */
  fill: 'cover' | 'fit'
  /** 填充模式下的缩略图宽高比：横版 4:3 / 方形 1:1 / 竖版 3:4 */
  coverRatio: 'landscape' | 'square' | 'portrait'
  /** 卡片大小档位（列宽） */
  size: 'S' | 'M' | 'L'
  /** 卡片底部显示扩展名标签 */
  extLabel: boolean
}

export const DEFAULT_PREFS: MaterialViewPrefs = { layout: 'grid', fill: 'fit', coverRatio: 'landscape', size: 'M', extLabel: false }

export function loadPrefs(): MaterialViewPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem('fb.materialViewPrefs') ?? '{}')
    return { ...DEFAULT_PREFS, ...(raw && typeof raw === 'object' ? raw : {}) } as MaterialViewPrefs
  } catch { return { ...DEFAULT_PREFS } }
}

/** 填充模式缩略图宽高比 → CSS aspect-ratio */
export const COVER_RATIO_CSS: Record<MaterialViewPrefs['coverRatio'], string> = {
  landscape: '4 / 3',
  square: '1 / 1',
  portrait: '3 / 4',
}

/** 档位 → 列宽 */
export const SIZE_COLUMNS: Record<MaterialViewPrefs['size'], string> = { S: '132px', M: '180px', L: '240px' }

const segBtn = (active: boolean) => `mat-pref-seg${active ? ' active' : ''}`

/** 视图偏好筛选面板（筛选按钮点开的 Popover，布局参考素材库的布局弹层） */
export function MaterialPrefsPanel({ anchor, prefs, onChange, onClose }: {
  anchor: HTMLElement | null
  prefs: MaterialViewPrefs
  onChange: (next: MaterialViewPrefs) => void
  onClose: () => void
}) {
  const [, setTick] = useState(0)
  const set = (patch: Partial<MaterialViewPrefs>) => {
    const next = { ...prefs, ...patch }
    onChange(next)
    localStorage.setItem('fb.materialViewPrefs', JSON.stringify(next))
    setTick((t) => t + 1)
  }

  return (
    <Popover open anchor={anchor} width={340} estimatedHeight={330} align="left" onOutsideClick={onClose} className="mat-pref-popover">
      <div className="mat-pref" onClick={(e) => e.stopPropagation()}>
        <div className="mat-pref-row">
          <span className="mat-pref-label">{t('view')}</span>
          <div className="mat-pref-seg-group">
            <button type="button" className={segBtn(prefs.layout === 'grid')} onClick={() => set({ layout: 'grid' })}>{t('grid')}</button>
            <button type="button" className={segBtn(prefs.layout === 'list')} onClick={() => set({ layout: 'list' })}>{t('list')}</button>
          </div>
        </div>
        <div className="mat-pref-row">
          <span className="mat-pref-label">{t('imageFit')}</span>
          <div className="mat-pref-seg-group">
            <button type="button" className={segBtn(prefs.fill === 'cover')} onClick={() => set({ fill: 'cover' })}>{t('cover')}</button>
            <button type="button" className={segBtn(prefs.fill === 'fit')} onClick={() => set({ fill: 'fit' })}>{t('fit')}</button>
          </div>
        </div>
        {prefs.fill === 'cover' && (
          <div className="mat-pref-row">
            <span className="mat-pref-label">{t('aspectRatio')}</span>
            <div className="mat-pref-seg-group">
              {([
                { key: 'landscape' as const, label: t('ratioLandscape'), icon: <rect x="3.5" y="7.5" width="17" height="9" rx="1.5" /> },
                { key: 'square' as const, label: t('ratioSquare'), icon: <rect x="6.5" y="6.5" width="11" height="11" rx="1.5" /> },
                { key: 'portrait' as const, label: t('ratioPortrait'), icon: <rect x="8" y="3.5" width="8" height="17" rx="1.5" /> },
              ]).map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className={`${segBtn(prefs.coverRatio === option.key)} mat-pref-ratio`}
                  aria-label={option.label}
                  aria-pressed={prefs.coverRatio === option.key}
                  title={option.label}
                  onClick={() => set({ coverRatio: option.key })}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">{option.icon}</svg>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="mat-pref-row">
          <span className="mat-pref-label">{t('cardSize')}</span>
          <div className="mat-pref-seg-group">
            {(['S', 'M', 'L'] as const).map((s) => (
              <button key={s} type="button" className={segBtn(prefs.size === s)} onClick={() => set({ size: s })}>{s}</button>
            ))}
          </div>
        </div>
        <div className="mat-pref-row">
          <span className="mat-pref-label">{t('showFileExtensions')}</span>
          <button
            type="button"
            className={`mat-pref-switch${prefs.extLabel ? ' on' : ''}`}
            role="switch"
            aria-checked={prefs.extLabel}
            onClick={() => set({ extLabel: !prefs.extLabel })}
          >
            <span className="mat-pref-switch-knob" />
          </button>
        </div>
      </div>
    </Popover>
  )
}
