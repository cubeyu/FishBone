import type { DiscoveryBrowserChart, DiscoveryBrowserRecipe } from '../../shared/discovery'

export interface PageCard {
  url: string; title: string; author: string; description: string; date: string
}
export interface BrowserPage {
  profilePath: string; path: string; items: PageCard[]; collections: { id: string; label: string }[]
  empty: boolean; pending: boolean; expired: boolean; failed: boolean
}

/** Runs in an isolated world. Arguments are data; no rule-supplied code or DOM property paths. */
export function readBrowserPage(origin: string, config: DiscoveryBrowserRecipe, view: DiscoveryBrowserChart,
  action: 'login' | 'read' | 'scroll'): BrowserPage {
  const path = location.pathname.replace(/\/$/, '') || '/'
  const page: BrowserPage = { profilePath: '', path, items: [], collections: [], empty: false, pending: false, expired: false, failed: false }
  if (location.origin !== origin) return { ...page, failed: true }
  const unsafe = 'form,input,textarea,select,script,style,template,iframe,object,[contenteditable],[hidden],[aria-hidden="true"]'
  const visible = (element: Element | null): element is HTMLElement => element instanceof HTMLElement && !element.closest(unsafe) &&
    element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  const first = (root: Element | Document, selectors?: string) => {
    for (const selector of selectors?.split(',') ?? []) {
      const el = root.querySelector(selector)
      if (visible(el)) return el
    }
  }
  function anchor(el?: Element | null) {
    const link = el?.closest('a')
    if (link && visible(link) && link.origin === origin && !link.username && !link.password) return link
  }
  const profile = config.profile
  if (profile) {
    const link = anchor(first(document, profile.selector))
    page.profilePath = link?.pathname.replace(/\/$/, '') ?? ''
    page.expired = !!profile.loginPaths?.some(p => path === p || path.startsWith(p + '/')) || (!link && !!first(document, profile.signedOut))
    if (!link || page.expired) return page
  }
  if (action === 'login') return page
  const main = config.root ? first(document, config.root) : document.body
  if (!main) return page
  if (view.tabIndex !== undefined) {
    // No arbitrary click selectors. Only non-form ARIA tabs in the page's first tab list.
    const tab = main.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')[view.tabIndex]
    if (!visible(tab) || tab.getAttribute('aria-selected') !== 'true') {
      if (visible(tab) && tab.hasAttribute('aria-selected') && !tab.closest('a[href],form') && !tab.hasAttribute('data-fb-selected')) {
        tab.setAttribute('data-fb-selected', '')
        tab.click()
      }
      return { ...page, pending: true }
    }
  }
  if (action === 'scroll') {
    window.scrollBy(0, Math.round(innerHeight * .85))
    return { ...page, pending: true }
  }
  page.pending = !!first(main, config.loading)
  page.failed = !!first(main, config.error)
  page.empty = !!first(main, config.empty)
  const item = view.item ?? config.item
  const collection = view.collection
  if (collection) {
    for (const el of main.querySelectorAll(collection.selector)) {
      const link = anchor(el)
      if (!link || link.closest(item)) continue
      const id = link.pathname.replace(/\/$/, '')
      const label = (link.innerText || link.getAttribute('aria-label') || '').trim().split('\n')[0].slice(0, 100)
      if (id.length <= 300 && label && !page.collections.some(row => row.id === id)) page.collections.push({ id, label })
      if (page.collections.length >= 200) break
    }
  }
  const range = { ...config, ...view }
  for (const card of main.querySelectorAll(item)) {
    if (!visible(card) || card.parentElement?.closest(item)) continue
    if (config.exclude && (card.closest(config.exclude) || card.querySelector(config.exclude))) continue
    const link = anchor(card) ?? anchor(first(card, range.link))
    if (!link || link.href.length > 4096) continue
    const image = first(card, range.image)
    const alt = image instanceof HTMLImageElement ? image.alt : ''
    const date = first(card, range.date)
    page.items.push({ url: link.href, title: first(card, range.title)?.innerText.trim().slice(0, 512) ?? '',
      author: first(card, range.author)?.innerText.trim().slice(0, 128) ?? '',
      description: (first(card, range.description)?.innerText || alt).trim().slice(0, 8192),
      date: (date instanceof HTMLTimeElement ? date.dateTime : date?.innerText ?? '').slice(0, 100) })
    if (page.items.length >= 100) break
  }
  return page
}
