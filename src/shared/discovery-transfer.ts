import type { DiscoveryRule } from './discovery'
import { buildRequestPlan, normalizeRule } from './discovery-engine'
import { discoveryTestVars, exampleDiscoveryUrl, testDiscoveryRule } from './discovery-presets'

export const discoveryTransferLimit = 2 * 1024 * 1024
export const discoveryBatchLimit = 16 * 1024 * 1024
export const discoveryBatchCount = 64
export const discoveryEnvelope = { format: 'fishbone-source', schemaVersion: 1 } as const
const batchEnvelope = { format: 'fishbone-sources', schemaVersion: 1 } as const

export class DiscoveryTransferError extends Error {
  constructor(readonly code: 'tooLarge' | 'badJson' | 'invalidRuleFormat' | 'invalidEncoding' | 'batchTooLarge' | 'tooManyRules') {
    super(code)
  }
}

const encoder = new TextEncoder()
const overLimit = (text: string, limit = discoveryTransferLimit) => text.length > limit || encoder.encode(text).length > limit

// A normalized rule can be larger than the input after legacy options and defaults expand.
export function checkedRule(value: unknown): DiscoveryRule {
  const rule = normalizeRule(value)
  if (overLimit(JSON.stringify({ ...discoveryEnvelope, rule }))) throw new DiscoveryTransferError('tooLarge')
  return rule
}

/** Both portable formats discard runtime data and use compact JSON only near the byte limit. */
export function exportDiscoveryRule(value: DiscoveryRule, format: 'fbs' | 'rule' = 'fbs'): string {
  const rule = normalizeRule(value)
  const source = format === 'fbs' ? { ...discoveryEnvelope, rule } : rule
  const formatted = JSON.stringify(source, null, 2)
  if (!overLimit(formatted)) return formatted
  const compact = JSON.stringify(source)
  if (overLimit(compact)) throw new DiscoveryTransferError('tooLarge')
  return compact
}

export function exportDiscoveryRules(values: readonly DiscoveryRule[]): string {
  if (!values.length) throw new DiscoveryTransferError('invalidRuleFormat')
  if (values.length === 1) return exportDiscoveryRule(values[0])
  if (values.length > discoveryBatchCount) throw new DiscoveryTransferError('tooManyRules')
  const rules = values.map(checkedRule)
  if (new Set(rules.map(rule => rule.id)).size !== rules.length) throw new DiscoveryTransferError('invalidRuleFormat')
  const result = JSON.stringify({ ...batchEnvelope, rules })
  if (overLimit(result, discoveryBatchLimit)) throw new DiscoveryTransferError('batchTooLarge')
  return result
}

function decodeTransfer(input: string | ArrayBuffer, limit: number): unknown {
  if (typeof input === 'string' ? overLimit(input, limit) : input.byteLength > limit) {
    throw new DiscoveryTransferError(limit === discoveryTransferLimit ? 'tooLarge' : 'batchTooLarge')
  }
  let text: string
  if (typeof input === 'string') {
    text = input.replace(/^\uFEFF/, '')
  } else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(input) }
    catch { throw new DiscoveryTransferError('invalidEncoding') }
  }
  try { return JSON.parse(text) } catch { throw new DiscoveryTransferError('badJson') }
}

function singleRule(raw: unknown, rules: readonly DiscoveryRule[]): DiscoveryRule {
  // Legacy exports and the editor use a bare rule. Never interpret a newer file as a legacy rule.
  if (raw && typeof raw === 'object' && ('format' in raw || 'schemaVersion' in raw || 'rule' in raw)) {
    if (!('format' in raw) || raw.format !== discoveryEnvelope.format ||
        !('schemaVersion' in raw) || raw.schemaVersion !== discoveryEnvelope.schemaVersion ||
        !('rule' in raw) || Object.keys(raw).length !== 3) throw new DiscoveryTransferError('invalidRuleFormat')
    raw = raw.rule
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('id' in raw) || !('domain' in raw) ||
      !('name' in raw) || !('type' in raw) || 'rules' in raw || 'rule' in raw || 'format' in raw || 'schemaVersion' in raw) {
    throw new DiscoveryTransferError('invalidRuleFormat')
  }
  // Old single-rule files may omit enabled. Editing one must not reactivate a disabled site.
  const id = typeof raw.id === 'string' ? raw.id.trim() : undefined
  const previous = rules.find(rule => rule.id === id)
  return checkedRule(previous && !('enabled' in raw) ? { ...raw, enabled: previous.enabled } : raw)
}

export function importDiscoveryRule(input: string | ArrayBuffer, rules: readonly DiscoveryRule[] = []): DiscoveryRule {
  return singleRule(decodeTransfer(input, discoveryTransferLimit), rules)
}

/** One invalid member must not hide the rest of a bundle. The single-rule editor stays strict. */
export function importDiscoveryRules(input: string | ArrayBuffer, rules: readonly DiscoveryRule[] = []): (DiscoveryRule | Error)[] {
  const oversized = typeof input === 'string' ? overLimit(input) : input.byteLength > discoveryTransferLimit
  let raw: unknown
  try { raw = decodeTransfer(input, discoveryBatchLimit) }
  catch (e) {
    if (oversized && e instanceof DiscoveryTransferError && e.code !== 'batchTooLarge') throw new DiscoveryTransferError('tooLarge')
    throw e
  }
  if (!raw || typeof raw !== 'object' || !('format' in raw) || raw.format !== batchEnvelope.format) {
    if (oversized) throw new DiscoveryTransferError('tooLarge')
    return [singleRule(raw, rules)]
  }
  if (!('schemaVersion' in raw) || raw.schemaVersion !== batchEnvelope.schemaVersion || Object.keys(raw).length !== 3 ||
      !('rules' in raw) || !Array.isArray(raw.rules) || !raw.rules.length) throw new DiscoveryTransferError('invalidRuleFormat')
  if (raw.rules.length > discoveryBatchCount) throw new DiscoveryTransferError('tooManyRules')
  return raw.rules.map(value => {
    try {
      if (overLimit(JSON.stringify(value))) throw new DiscoveryTransferError('tooLarge')
      return singleRule({ ...discoveryEnvelope, rule: value }, rules)
    } catch (e) { return e instanceof Error ? e : new DiscoveryTransferError('invalidRuleFormat') }
  })
}

const site = (domain: string) => domain.toLowerCase().replace(/^www\./, '')

export function discoveryRuleConflict(rule: DiscoveryRule, rules: readonly DiscoveryRule[]) {
  const existing = rules.find(r => r.id === rule.id)
  if (existing && existing.domain !== rule.domain) return { code: 'idConflict' as const, existing }
  if (existing && existing.type !== rule.type) return { code: 'typeConflict' as const, existing }
  // Guarded provider variants can share their official website; generic rules retain the one-site constraint.
  const other = rules.find(r => r.id !== rule.id && site(r.domain) === site(rule.domain) && (!rule.provider || rule.provider !== r.provider))
  if (other) return { code: 'domainConflict' as const, existing: other }
  return undefined
}

/** Only declared navigation, matching and request targets belong in the review, not URLs from fixtures. */
export function discoveryRuleTargets(rule: DiscoveryRule): string[] {
  const hosts = new Set([rule.domain, rule.apiDomain])
  if (rule.icon?.startsWith('https://')) hosts.add(new URL(rule.icon).hostname)
  if (rule.guest === 'explore') hosts.add('bws.xiaohongshu.com')
  for (const pattern of rule.linkPatterns) {
    if (/^https:\/\//i.test(pattern)) hosts.add(new URL(pattern).hostname)
  }
  for (const row of [...rule.charts, ...rule.categories, ...rule.tabs]) {
    if (row.apiDomain) hosts.add(row.apiDomain)
  }
  for (const domain of rule.auth?.cookieDomains ?? []) hosts.add(domain)
  if (rule.auth?.loginUrl) hosts.add(new URL(rule.auth.loginUrl).host)
  return [...hosts]
}

/** The same offline checks apply to direct import and to editor saves, including nested requests. */
export function trialDiscoveryRule(rule: DiscoveryRule, link = exampleDiscoveryUrl(rule)) {
  const result = testDiscoveryRule(rule, link.trim())
  const vars = discoveryTestVars(rule)
  if (rule.searchRequest?.path) buildRequestPlan(rule.apiDomain, rule.searchRequest, vars)
  for (const block of [...rule.charts, ...rule.tabs, ...rule.categories.filter(c => c.kind === 'list')]) {
    const path = 'path' in block ? block.path : block.request?.path
    if (!path) continue
    try {
      buildRequestPlan(block.apiDomain || rule.apiDomain, { method: 'GET', ...block.request, path }, {
        ...vars, limit: block.request?.pagination?.size ?? ('limit' in block ? block.limit : vars.limit),
        category: 'param' in block ? block.param || block.value : 'defaultCategory' in block ? block.defaultCategory ?? '' : vars.category, ...result.vars,
      })
    } catch (error) {
      if (error instanceof Error) throw new Error(`${block.label}: ${error.message}`)
      throw error
    }
  }
  return result
}
