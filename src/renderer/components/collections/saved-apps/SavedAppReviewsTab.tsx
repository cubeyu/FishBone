import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocale } from '../../../use-locale'
import { savedAppsMessages as t } from '../../../messages/savedApps'
import type { DiscoveryParamValues } from '../../../../shared/discovery'
import {
  SAVED_APP_REVIEW_SORTS, SAVED_APP_REVIEW_SORT_LABELS,
  type SavedAppReview, type SavedAppReviewSort, type SavedAppStorefrontSnapshot,
} from '../../../../shared/saved-apps'
import { SaIcon, SaSpinner } from './icons'
import { pickTranslated, useTranslatedTexts } from './useTranslatedTexts'
import {
  appStoreUrl, countryName, formatCount, formatDate, formatRating, openStoreUrl, savedAppsError, uiLocale,
} from './helpers'

/** 超过这个长度的评价默认折叠（4 行），可展开全文。 */
const LONG_REVIEW = 160

/** 详情抽屉 → 评价 tab：按国家 / 排序分页读取 Apple 公开评价（每页 20 条）。 */
export function SavedAppReviewsTab({ appleId, country, tab, params, sourceId, countryLabel = countryName(country), snapshot, translateOn, onTranslatingChange }: {
  appleId: string
  country: string
  tab?: string
  params?: DiscoveryParamValues
  sourceId?: string
  countryLabel?: string
  snapshot: SavedAppStorefrontSnapshot | null
  /** 翻译开关由抽屉底部栏控制；翻译中状态上报给底部按钮。 */
  translateOn?: boolean
  onTranslatingChange?: (busy: boolean) => void
}) {
  useLocale()
  const [sort, setSort] = useState<SavedAppReviewSort>('recent')
  const [reviews, setReviews] = useState<SavedAppReview[]>([])
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [stale, setStale] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [showOriginal, setShowOriginal] = useState<Set<string>>(() => new Set())
  const seqRef = useRef(0)

  const reviewTexts = useMemo(
    () => reviews.flatMap((review) => [review.title, review.content].filter((text) => text && text.length > 1)),
    [reviews],
  )
  const reviewTr = useTranslatedTexts(reviewTexts, translateOn ?? false)
  useEffect(() => {
    onTranslatingChange?.(reviewTr.busy)
    return () => onTranslatingChange?.(false)
  }, [onTranslatingChange, reviewTr.busy])
  useEffect(() => { setShowOriginal(new Set()) }, [translateOn, reviews])

  const loadFirst = useCallback(async (force = false) => {
    const api = window.desktopApi?.savedApps
    if (!api) { setError(t('reviewsError')); setLoading(false); return }
    const seq = ++seqRef.current
    setLoading(true)
    setError(null)
    setLoadingMore(false)
    try {
      const result = await api.reviews(appleId, country, { sort, offset: 0, force, tab, params, sourceId })
      if (seq !== seqRef.current) return
      setReviews(result.reviews)
      setStale(Boolean(result.stale))
      setNextOffset(result.nextOffset)
      setExpanded(new Set())
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(savedAppsError(err, t('reviewsError')))
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [appleId, country, sort, tab, params, sourceId])

  useEffect(() => {
    setReviews([])
    setStale(false)
    setNextOffset(null)
    void loadFirst(false)
    return () => { seqRef.current += 1 }
  }, [loadFirst])

  const loadMore = async () => {
    if (nextOffset == null || loadingMore) return
    const api = window.desktopApi?.savedApps
    if (!api) return
    const seq = seqRef.current
    setLoadingMore(true)
    setError(null)
    try {
      const result = await api.reviews(appleId, country, { sort, offset: nextOffset, tab, params, sourceId })
      if (seq !== seqRef.current) return
      if (result.stale) setStale(true)
      setReviews((prev) => {
        const seen = new Set(prev.map((item) => item.id))
        return [...prev, ...result.reviews.filter((item) => !seen.has(item.id))]
      })
      setNextOffset(result.nextOffset)
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(savedAppsError(err, t('reviewsError')))
    } finally {
      if (seq === seqRef.current) setLoadingMore(false)
    }
  }

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const seeAll = () => { void openStoreUrl(`${appStoreUrl(appleId, country)}?see-all=reviews&platform=iphone`) }
  const rating = snapshot?.rating ?? 0
  const ratingCount = snapshot?.ratingCount ?? 0
  const localeIndex = uiLocale() === 'en-US' ? 1 : 0

  return (
    <div className="sa-reviews">
      <div className="sa-reviews-head">
        <div className="sa-reviews-summary">
          {rating > 0 && (
            <div className="sa-reviews-score">
              <span className="sa-star"><SaIcon name="star" size={14} /></span>
              <strong>{formatRating(rating)}</strong>
              <span className="sa-dotsep">·</span>
              <span className="sa-reviews-count">{t('ratingsCount', { count: formatCount(ratingCount) })}</span>
            </div>
          )}
          <div className="sa-reviews-sub">{t('reviewsFromCountry', { country: countryLabel })}</div>
        </div>
        <div className="sa-reviews-actions">
          <button type="button" className="sa-icon-btn" title={t('reviewsRefresh')} aria-label={t('reviewsRefresh')} disabled={loading} onClick={() => void loadFirst(true)}>
            {loading ? <SaSpinner size={13} /> : <SaIcon name="refresh" size={13} />}
          </button>
          <button type="button" className="sa-linklike sa-reviews-store-link" onClick={seeAll}>
            {t('reviewsSeeAll')}<SaIcon name="external" size={11} />
          </button>
        </div>
      </div>

      <div className="sa-reviews-sorts" role="tablist" aria-label={t('reviewsSortLabel')}>
        {SAVED_APP_REVIEW_SORTS.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={sort === key}
            className={`sa-review-sort${sort === key ? ' active' : ''}`}
            onClick={() => setSort(key)}
          >
            {SAVED_APP_REVIEW_SORT_LABELS[key][localeIndex]}
          </button>
        ))}
      </div>

      {stale && !loading && <div className="sa-reviews-note" role="status">{t('localCatalogCopy')}</div>}
      {loading ? (
        <div className="sa-reviews-loading" aria-busy="true" aria-label={t('reviewsLoading')} role="status">
          {[0, 1, 2].map((index) => (
            <div className="sa-review-card sa-review-skel" key={index}>
              <span className="sa-skel sa-review-skel-stars" />
              <span className="sa-skel sa-review-skel-title" />
              <span className="sa-skel sa-review-skel-line" />
              <span className="sa-skel sa-review-skel-line short" />
            </div>
          ))}
        </div>
      ) : error && reviews.length === 0 ? (
        <div className="sa-state-card" role="alert">
          <span className="sa-state-ico"><SaIcon name="alert" size={22} /></span>
          <h3>{t('reviewsError')}</h3>
          <p>{error}</p>
          <button type="button" className="sa-btn sa-btn-primary" onClick={() => void loadFirst(false)}>{t('retry')}</button>
        </div>
      ) : reviews.length === 0 ? (
        <div className="sa-state-card sa-reviews-empty">
          <span className="sa-state-ico"><SaIcon name="star" size={22} /></span>
          <h3>{t('reviewsEmpty')}</h3>
          <p>{t('reviewsEmptyHint')}</p>
          <button type="button" className="sa-btn" onClick={seeAll}>{t('reviewsSeeAll')}</button>
        </div>
      ) : (
        <>
          {error && (
            <div className="sa-inline-error" role="alert">
              <SaIcon name="alert" size={14} />
              <span>{error}</span>
              <button type="button" className="sa-linklike" onClick={() => void (nextOffset != null ? loadMore() : loadFirst(false))}>{t('retry')}</button>
            </div>
          )}
          <div className="sa-reviews-list" role="list" aria-label={t('reviewsListLabel', { country: countryLabel })}>
            {reviews.map((review) => {
              const open = expanded.has(review.id)
              const titleTr = translateOn && review.title ? pickTranslated(reviewTr.map, review.title, true) : review.title
              const contentTr = translateOn && review.content ? pickTranslated(reviewTr.map, review.content, true) : review.content
              const titleIsTr = !!translateOn && !!review.title && titleTr !== review.title
              const contentIsTr = !!translateOn && !!review.content && contentTr !== review.content
              const original = showOriginal.has(review.id)
              const displayTitle = original || !titleIsTr ? review.title : titleTr
              const displayContent = original || !contentIsTr ? review.content : contentTr
              const displayLong = displayContent.length > LONG_REVIEW
              return (
                <article className="sa-review-card" key={review.id} role="listitem">
                  <div className="sa-review-top">
                    <span className="sa-review-stars" aria-label={t('reviewsRatingLabel', { rating: review.rating })}>
                      {[1, 2, 3, 4, 5].map((star) => (
                        <span key={star} className={star <= review.rating ? 'on' : ''}><SaIcon name="star" size={11} /></span>
                      ))}
                    </span>
                    {review.title && <h4 className="sa-review-title">{displayTitle}</h4>}
                    <span className="sa-review-date">{formatDate(review.date)}</span>
                  </div>
                  {review.content && <p className={`sa-review-text${displayLong && !open ? ' clamp' : ''}`}>{displayContent}</p>}
                  {(titleIsTr || contentIsTr) && (
                    <button type="button" className="sa-more-link" onClick={() => setShowOriginal((prev) => {
                      const next = new Set(prev)
                      if (next.has(review.id)) next.delete(review.id)
                      else next.add(review.id)
                      return next
                    })}>
                      {original ? t('showTranslated') : t('showOriginal')}
                    </button>
                  )}
                  {displayLong && (
                    <button type="button" className="sa-more-link" onClick={() => toggleExpanded(review.id)}>
                      {open ? t('reviewsCollapse') : t('reviewsExpand')}
                    </button>
                  )}
                  <div className="sa-review-by">
                    <span>{review.author || t('reviewsAnonymous')}</span>
                    {review.isEdited && <span className="sa-review-edited">{t('reviewsEdited')}</span>}
                  </div>
                </article>
              )
            })}
          </div>
          <div className="sa-reviews-foot">
            <span>{t('reviewsLoaded', { count: reviews.length })}</span>
            {nextOffset != null ? (
              <button type="button" className="sa-btn sa-btn-sm" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore && <SaSpinner size={12} />}{loadingMore ? t('reviewsLoadingMore') : t('reviewsLoadMore')}
              </button>
            ) : (
              <span>{t('reviewsAllLoaded', { count: reviews.length })}</span>
            )}
          </div>
          <div className="sa-reviews-note"><SaIcon name="info" size={13} /><span>{t('reviewsSourceNote')}</span></div>
        </>
      )}
    </div>
  )
}
