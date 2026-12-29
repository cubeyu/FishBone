import { useEffect, useState } from 'react'
import { IconBrandAppstore, IconRss } from '@tabler/icons-react'
import type { DiscoveryItem, DiscoveryRule } from '../../../shared/discovery'
import { isGooglePlayRule } from '../../../shared/discovery'
import './browser.css'

// Item images have a hash and a base64url source; the main process validates both before loading.
export function isCachedDiscoveryImage(url: unknown): url is string {
  return typeof url === 'string' && /^fishbone-media:\/\/discovery-icon\/[a-f0-9]{64}\?src=[a-zA-Z0-9_-]+$/.test(url)
}

function trustedItemImage(url: string) {
  if (/^data:image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,/i.test(url)) return url.length <= 700000
  try {
    const { protocol, hostname, port, username, password } = new URL(url)
    if (protocol === 'fishbone-media:' && !port && !username && !password) {
      const parsed = new URL(url)
      if (hostname === 'saved-app') return /^\/\d{5,20}\/icon-[a-f0-9]{20}$/.test(parsed.pathname) && !parsed.search
      if (hostname === 'discovery-icon') return /^\/[a-f0-9]{64}$/.test(parsed.pathname) && parsed.searchParams.size === 1 && parsed.searchParams.has('src')
      return false
    }
    return protocol === 'https:' && !port && !username && !password && (
      hostname === 'avatars.githubusercontent.com' || hostname.endsWith('.mzstatic.com')
      || hostname === 'xhscdn.com' || hostname.endsWith('.xhscdn.com')
    )
  } catch { return false }
}

// Source URLs are never image URLs in the renderer, even on a trusted content CDN.
function sourceImage(rule?: DiscoveryRule) {
  if (!rule?.icon) return
  if (/^data:image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,/i.test(rule.icon)) return rule.icon
  if (/^https:\/\//i.test(rule.icon) && rule.iconPreview && /^fishbone-media:\/\/discovery-icon\/[a-f0-9]{64}$/.test(rule.iconPreview)) return rule.iconPreview
}

export function DiscoveryIcon({ source, rule, item, size = 18 }: { source: string; rule?: DiscoveryRule; item?: DiscoveryItem; size?: number }) {
  const [failed, setFailed] = useState('')
  const trusted = isGooglePlayRule(rule) ? isCachedDiscoveryImage : trustedItemImage
  const src = item?.iconUrl && trusted(item.iconUrl) ? item.iconUrl : sourceImage(rule)
  const store = (rule?.provider ?? item?.provider) === 'app-store'
  useEffect(() => setFailed(''), [src])
  const glyph = Math.round(size * (item ? 0.66 : 0.87))
  const style = { width: size, height: size, fontSize: Math.round(size * (item ? 0.33 : 0.46)) }
  return (
    <span className={`db-icon${item ? ' db-item-icon' : ''}`} data-source={source} data-brand={store ? 'app-store' : undefined} style={style} aria-hidden="true">
      {src && src !== failed
        ? <img src={src} alt="" referrerPolicy="no-referrer" loading="lazy" draggable={false} onError={() => setFailed(src)} />
        : store ? <IconBrandAppstore size={glyph} />
        : <IconRss size={glyph} />}
    </span>
  )
}
