import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconChevronLeft, IconChevronRight, IconPhotoOff, IconStarFilled, IconTag, IconX } from '@tabler/icons-react'
import type { DiscoveryItem } from '../../../shared/discovery'
import type { PlayTabKind } from '../../../shared/discovery-play'
import { getLocale } from '../../i18n'
import { playPrice } from '../../messages/discoveryBrowser'
import { discoveryDetailT as t } from '../../messages/discoveryDetail'
import { isCachedDiscoveryImage } from './DiscoveryIcon'

type Row = Record<string, unknown>
type Screen = { src: string; name: string }

function value(input: unknown) {
  return typeof input === 'string' || typeof input === 'number' ? String(input).trim() : ''
}

function version(input: unknown) {
  const name = value(input)
  return /^varies with device$/i.test(name) ? t('playVaries') : name
}

function date(input: unknown) {
  return value(input).replace(/^(\d{4}-\d{2}-\d{2})T.*/, '$1')
}

function count(input: unknown) {
  return typeof input === 'number' ? input.toLocaleString(getLocale()) : value(input)
}

function rating(input: unknown) {
  const score = Number(input)
  return score > 0 && score <= 5 ? score.toLocaleString(getLocale(), { maximumFractionDigits: 2 }) : ''
}

function PlayOverview({ row, item, onOverview }: { row: Row; item: DiscoveryItem; onOverview?: (row: Row) => void }) {
  useEffect(() => onOverview?.(row), [row, onOverview])
  const stats = [
    [t('playRating'), rating(row.rating) || item.metric], [t('playRatings'), count(row.ratings)],
    [t('playInstalls'), count(row.installs)], [t('playPrice'), playPrice(row.price)],
  ]
  const fields = [
    [t('playPackage'), value(row.id) || item.id], [t('playVersion'), version(row.version) || t('playNoVersion')],
    [t('playAndroid'), version(row.androidVersion)], [t('updated'), date(row.updatedAt)],
  ]
  return <section className="dd-play-overview">
    <dl className="dd-play-stats">{stats.map(([label, data], i) => data && <div key={label}>
      <dt>{label}</dt><dd>{!i && <IconStarFilled size={15} />}{data}</dd>
    </div>)}</dl>
    <dl className="dd-fields">{fields.map(([label, data]) => data && <div key={label}><dt>{label}</dt><dd>{data}</dd></div>)}</dl>
    <p className="dd-prose">{value(row.description) || item.description}</p>
  </section>
}

function Screenshot({ screen, preview = false }: { screen: Screen; preview?: boolean }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <span className="dd-play-image-error"><IconPhotoOff size={20} />{t('playImageFailed')}
    {preview && <button type="button" onClick={() => setFailed(false)}>{t('retry')}</button>}
  </span>
  return <img src={screen.src} alt={screen.name} draggable={false} loading={preview ? 'eager' : 'lazy'}
    referrerPolicy="no-referrer" onError={() => setFailed(true)} />
}

function Preview({ screens, start, close }: { screens: Screen[]; start: number; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [index, setIndex] = useState(start)
  const current = index % screens.length
  const screen = screens[current]
  const step = (delta: number) => setIndex(i => (i + delta + screens.length) % screens.length)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    // Consume the lightbox keys before the underlying drawer's Escape handler.
    const handleKey = (event: KeyboardEvent) => {
      if (event.isComposing || !['ArrowLeft', 'ArrowRight', 'Escape'].includes(event.key)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') close()
      else step(event.key === 'ArrowLeft' ? -1 : 1)
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  })
  return <dialog ref={dialog} className="sa-lightbox dd-play-preview" aria-label={screen.name}
    onClick={event => { if (event.target === event.currentTarget) close() }} onCancel={close}>
    <button type="button" className="sa-lightbox-close" title={t('playClose')} aria-label={t('playClose')} onClick={close}><IconX size={19} /></button>
    <Screenshot key={screen.src} screen={screen} preview />
    <div className="sa-lightbox-cap dd-line">
      {screens.length > 1 && <button type="button" data-step="-1" aria-label={t('playPrevious')} title={t('playPrevious')} onClick={() => step(-1)}><IconChevronLeft size={20} /></button>}
      <span aria-live="polite">{current + 1} / {screens.length}</span>
      {screens.length > 1 && <button type="button" data-step="1" aria-label={t('playNext')} title={t('playNext')} onClick={() => step(1)}><IconChevronRight size={20} /></button>}
    </div>
  </dialog>
}

function PlayGallery({ rows }: { rows: Row[] }) {
  const [start, setStart] = useState<number>()
  const screens = rows.flatMap((row, index) => isCachedDiscoveryImage(row.image)
    ? [{ src: row.image, name: value(row.title) || t('playScreenshot', { number: index + 1 }) }] : [])
  if (!screens.length) return <p className="dd-meta">{t('playImageFailed')}</p>
  return <div className="dd-play-gallery">
    {screens.map((screen, index) => <button type="button" key={screen.src} title={screen.name} aria-label={screen.name}
      aria-haspopup="dialog" onClick={() => setStart(index)}><Screenshot screen={screen} /></button>)}
    {start !== undefined && <Preview screens={screens} start={start} close={() => setStart(undefined)} />}
  </div>
}

function PlayReview({ row }: { row: Row }) {
  const stars = rating(row.stars)
  const appVersion = version(row.version)
  const reply = value(row.reply)
  return <article className="dd-record dd-play-review">
    <div className="dd-line"><strong className="dd-grow">{value(row.author)}</strong><time>{date(row.date)}</time></div>
    <div className="dd-meta">
      {stars && <strong className="dd-line"><IconStarFilled size={14} />{stars} / 5</strong>}
      {appVersion && <span>{t('version')} {appVersion}</span>}
      {Number(row.thumbsUp) > 0 && <span>{t('playHelpful', { count: count(row.thumbsUp) })}</span>}
    </div>
    <p className="dd-prose">{value(row.content)}</p>
    {reply && <blockquote><strong>{t('playReply')}</strong><p className="dd-prose">{reply}</p></blockquote>}
  </article>
}

export function GooglePlayDetails({ rows, item, kind, onOverview }: {
  rows: Row[]; item: DiscoveryItem; kind: PlayTabKind; onOverview?: (row: Row) => void
}) {
  const first = rows[0]
  if (!first) return <p className="dd-meta">{t(kind === 'gallery' ? 'noMedia' : 'empty')}</p>
  if (kind === 'overview') return <PlayOverview row={first} item={item} onOverview={onOverview} />
  if (kind === 'gallery') return <PlayGallery rows={rows} />
  if (kind === 'reviews') return <>{rows.map((row, i) => <PlayReview key={value(row.id) || i} row={row} />)}</>
  const android = version(first.androidVersion)
  return <article className="dd-record dd-play-version">
    <div className="dd-line"><IconTag size={16} /><strong className="dd-grow">{t('playVersion')} · {version(first.version) || t('playNoVersion')}</strong><time>{date(first.date)}</time></div>
    {android && <div className="dd-meta">{t('playAndroid')} · {android}</div>}
    <p className="dd-prose">{value(first.notes) || t('playNoNotes')}</p>
  </article>
}
