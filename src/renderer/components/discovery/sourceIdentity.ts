import { discoveryUid, isAppStoreRule, type DiscoveryItem, type DiscoveryRule } from '../../../shared/discovery'

export const isAlbumItem = (item: DiscoveryItem) => item.type === 'note' && !!item.extra?.some(field => field.key === 'albumId')
export const isStoreApp = (item: DiscoveryItem) => item.provider === 'app-store' || !!item.appleSavedId

// App Store sources have separate queries, but share one native library keyed by Apple ID.
export function matchesSource(item: DiscoveryItem, rule: DiscoveryRule) {
  return item.src === rule.id || (isAppStoreRule(rule) && isStoreApp(item))
}

export function storeRule(rules: DiscoveryRule[], preferredId?: string) {
  const stores = rules.filter(rule => rule.enabled && isAppStoreRule(rule))
  return stores.find(rule => rule.id === preferredId) ?? stores[0]
}

export function ruleSamples(rule: DiscoveryRule, items: DiscoveryItem[]) {
  return items.filter(item => matchesSource(item, rule)).map(item => item.src === rule.id ? item : {
    ...item, src: rule.id, provider: rule.provider, uid: discoveryUid(rule.id, item.type, item.id),
  })
}
