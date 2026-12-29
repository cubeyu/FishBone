import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  DiscoveryAccountInput, DiscoveryAccountKind, DiscoveryAccountState, DiscoveryAccountStatus,
  DiscoveryAccountSummary,
} from '../../shared/discovery'

export interface DiscoveryAccountSecret { kind: DiscoveryAccountKind; value: string }
/** Main-process only: includes the decrypted credential; never send this shape over IPC. */
export interface ResolvedDiscoveryAccount extends DiscoveryAccountSummary { credential: string }

export interface DiscoveryAccountStoreOptions {
  dir: string
  seal: (plaintext: string) => string
  unseal: (ciphertext: string) => string
  now?: () => number
}

interface StoredAccounts { version: 1; accounts: DiscoveryAccountSummary[]; active: Record<string, string | null> }
interface StoredVault { version: 1; items: Record<string, string> }

const ACCOUNT_FILE = 'discovery-accounts.json'
const VAULT_FILE = 'discovery-accounts.vault'
const emptyAccounts = (): StoredAccounts => ({ version: 1, accounts: [], active: {} })

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function readJson<T>(file: string, fallback: () => T): T {
  try {
    if (!fs.existsSync(file)) return fallback()
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    return isRecord(parsed) ? parsed as T : fallback()
  } catch (error) {
    console.warn('[discovery-accounts] 读取本地账号文件失败，已使用空状态:', (error as Error).message)
    return fallback()
  }
}

function writeAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(temp, file)
  try { fs.chmodSync(file, 0o600) } catch { /* Windows does not expose POSIX modes. */ }
}

function text(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label}无效`)
  const out = value.trim()
  if (!out || out.length > max) throw new Error(`${label}应为 1 到 ${max} 个字符`)
  return out
}

function cleanKind(value: unknown): DiscoveryAccountKind {
  if (value !== 'cookie' && value !== 'token' && value !== 'browser') throw new Error('账号类型无效')
  return value
}

function cleanCapabilities(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 16) throw new Error('账号能力无效')
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(item)) throw new Error('账号能力标识无效')
    if (!out.includes(item)) out.push(item)
  }
  return out
}

function cleanCredential(value: unknown, kind: DiscoveryAccountKind): string {
  if (typeof value !== 'string') throw new Error('账号凭据无效')
  let out = value.trim()
  if (kind === 'token') out = out.replace(/^Bearer\s+/i, '')
  if (!out || out.length > 65536 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(out) || /[\r\n]/.test(out)) {
    throw new Error('账号凭据应为有效的单行文本')
  }
  return out
}

export class DiscoveryAccountStore {
  private readonly file: string
  private readonly vaultFile: string
  private readonly seal: DiscoveryAccountStoreOptions['seal']
  private readonly unseal: DiscoveryAccountStoreOptions['unseal']
  private readonly now: () => number
  private data: StoredAccounts
  private vault: StoredVault

  constructor(options: DiscoveryAccountStoreOptions) {
    this.file = path.join(options.dir, ACCOUNT_FILE)
    this.vaultFile = path.join(options.dir, VAULT_FILE)
    this.seal = options.seal
    this.unseal = options.unseal
    this.now = options.now ?? (() => Date.now())
    const loaded = readJson<StoredAccounts>(this.file, emptyAccounts)
    this.data = {
      version: 1,
      accounts: Array.isArray(loaded.accounts) ? loaded.accounts.filter(isRecord).map(row => ({
        ...(row as unknown as DiscoveryAccountSummary),
        capabilities: Array.isArray(row.capabilities) ? row.capabilities : [],
      })) : [],
      active: isRecord(loaded.active) ? loaded.active as Record<string, string | null> : {},
    }
    this.vault = readJson<StoredVault>(this.vaultFile, () => ({ version: 1, items: {} }))
    if (!isRecord(this.vault.items)) this.vault = { version: 1, items: {} }
    this.repairActive()
  }

  private iso(): string { return new Date(this.now()).toISOString() }

  private repairActive(): void {
    const byChannel = new Map<string, DiscoveryAccountSummary[]>()
    for (const account of this.data.accounts) {
      if (account.status !== 'active') continue
      const list = byChannel.get(account.channel) ?? []
      list.push(account)
      byChannel.set(account.channel, list)
    }
    for (const [channel, accounts] of byChannel) {
      const current = this.data.active[channel]
      if (current && accounts.some(account => account.id === current)) continue
      if (current === null && Object.hasOwn(this.data.active, channel)) continue
      this.data.active[channel] = accounts[0]?.id ?? null
    }
    for (const channel of Object.keys(this.data.active)) {
      const id = this.data.active[channel]
      if (id && !this.data.accounts.some(account => account.id === id && account.channel === channel && account.status === 'active')) {
        this.data.active[channel] = byChannel.get(channel)?.[0]?.id ?? null
      }
    }
  }

  private persistAccounts(): void { writeAtomic(this.file, this.data) }
  private persistVault(): void { writeAtomic(this.vaultFile, this.vault) }

  list(): DiscoveryAccountSummary[] { return structuredClone(this.data.accounts) }

  state(): DiscoveryAccountState {
    this.repairActive()
    return { accounts: this.list(), active: { ...this.data.active } }
  }

  get(id: string): DiscoveryAccountSummary | undefined { return this.data.accounts.find(account => account.id === id) }

  activeFor(channel: string): DiscoveryAccountSummary | null {
    const id = this.data.active[channel]
    if (!id) return null
    const account = this.get(id)
    return account && account.channel === channel && account.status === 'active' ? account : null
  }

  async save(input: DiscoveryAccountInput): Promise<DiscoveryAccountState> {
    if (!isRecord(input)) throw new Error('账号信息无效')
    const channel = text(input.channel, 32, '渠道标识')
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(channel)) throw new Error('渠道标识无效')
    const name = text(input.name, 64, '账号名称')
    const username = input.username === undefined ? undefined : (input.username.trim().slice(0, 80) || undefined)
    const kind = cleanKind(input.kind)
    const capabilities = cleanCapabilities(input.capabilities)
    const existing = input.id ? this.get(input.id) : undefined
    if (input.id && !existing) throw new Error('账号不存在')
    if (existing && existing.channel !== channel) throw new Error('账号所属渠道不能修改')
    const hasValue = typeof input.value === 'string' && input.value.trim() !== ''
    const credential = hasValue ? cleanCredential(input.value, kind) : undefined
    if (!existing && !credential) throw new Error('请填写账号凭据')
    const now = this.iso()
    const id = existing?.id ?? randomUUID()
    let secret: DiscoveryAccountSecret | null = null
    if (credential) secret = { kind, value: credential }
    else if (existing && existing.kind === kind) {
      const previous = this.readSecret(existing.id)
      if (previous) secret = previous
    }
    if (!secret) throw new Error('请填写账号凭据')
    const sealed = (() => {
      try { return this.seal(JSON.stringify(secret)) }
      catch { throw new Error('系统安全存储不可用，无法保存账号凭据') }
    })()
    const summary: DiscoveryAccountSummary = {
      id, channel, name, ...(username ? { username } : {}), kind, status: 'active', capabilities,
      createdAt: existing?.createdAt ?? now, updatedAt: now, ...(existing?.lastUsedAt ? { lastUsedAt: existing.lastUsedAt } : {}),
    }
    const accounts = existing ? this.data.accounts.map(account => account.id === id ? summary : account) : [...this.data.accounts, summary]
    const active = { ...this.data.active }
    if (!active[channel] || active[channel] === id) active[channel] = id
    this.data = { version: 1, accounts, active }
    this.vault = { version: 1, items: { ...this.vault.items, [id]: sealed } }
    this.persistVault()
    this.persistAccounts()
    return this.state()
  }

  async remove(id: string): Promise<DiscoveryAccountState> {
    const existing = this.get(id)
    if (!existing) throw new Error('账号不存在')
    const accounts = this.data.accounts.filter(account => account.id !== id)
    const active = { ...this.data.active }
    if (active[existing.channel] === id) active[existing.channel] = null
    const next = accounts.find(account => account.channel === existing.channel && account.status === 'active')
    if (!active[existing.channel] && next) active[existing.channel] = next.id
    this.data = { version: 1, accounts, active }
    const items = { ...this.vault.items }
    delete items[id]
    this.vault = { version: 1, items }
    this.persistVault()
    this.persistAccounts()
    return this.state()
  }

  async select(channel: string, id: string | null): Promise<DiscoveryAccountState> {
    if (id !== null) {
      const account = this.get(id)
      if (!account || account.channel !== channel) throw new Error('账号与渠道不匹配')
      if (account.status !== 'active') throw new Error('该账号不可用，请重新登录')
    }
    this.data = { ...this.data, active: { ...this.data.active, [channel]: id } }
    this.persistAccounts()
    return this.state()
  }

  readSecret(id: string): DiscoveryAccountSecret | null {
    const sealed = this.vault.items[id]
    if (!sealed) return null
    try {
      const raw = JSON.parse(this.unseal(sealed)) as DiscoveryAccountSecret
      if ((raw.kind !== 'cookie' && raw.kind !== 'token' && raw.kind !== 'browser') || typeof raw.value !== 'string' || !raw.value) return null
      return raw
    } catch { return null }
  }

  markFailed(id: string, message: string): void {
    const account = this.get(id)
    if (!account) return
    const fallback = this.data.accounts.find(row => row.id !== id && row.channel === account.channel && row.status === 'active')
    this.data = { version: 1, accounts: this.data.accounts.map(row => row.id === id ? { ...row, status: 'expired', lastError: message.slice(0, 180), updatedAt: this.iso() } : row),
      active: { ...this.data.active, [account.channel]: this.data.active[account.channel] === id ? fallback?.id ?? null : this.data.active[account.channel] } }
    this.persistAccounts()
  }

  touch(id: string): void {
    const account = this.get(id)
    if (!account) return
    const now = this.iso()
    this.data = { version: 1, accounts: this.data.accounts.map(row => row.id === id ? { ...row, lastUsedAt: now } : row), active: this.data.active }
    this.persistAccounts()
  }
}
