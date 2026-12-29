import fs, { constants as flags, type Stats } from 'node:fs'
import path from 'node:path'
import { localMcpPort, localMcpUrl } from '../mcp-transport'

const MAX_BYTES = 16 * 1024
const NO_FOLLOW = (flags.O_NOFOLLOW || 0) | (flags.O_NONBLOCK || 0)
const bindingHeader = { format: 'fishbone-cli', version: 1 } as const
type Binding = typeof bindingHeader & { url: string; token: string; keyId: string }

export const bindingPath = (home: string) => path.join(home, '.config', 'fishbone', 'cli.json')
export const stat = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false })
export const validToken = (value: unknown): value is string => typeof value === 'string' && /^[!-~]{1,4096}$/.test(value)

export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Unsafe CLI installation')
}

/** Check every component before creating children; never follow a directory symlink. */
export function directory(dir: string, home?: string, options: { create?: boolean; privateDir?: boolean } = {}): boolean {
  let current = path.parse(dir).root
  check(current && dir === path.resolve(dir) && home !== current)
  for (const part of dir.slice(current.length).split(path.sep)) {
    current = path.join(current, part)
    let info = stat(current)
    if (!info && options.create && home && current.startsWith(home + path.sep)) {
      fs.mkdirSync(current, { mode: 0o700 })
      info = stat(current)
    }
    if (!info) return false
    check(info.isDirectory())
    if (home && (current === home || current.startsWith(home + path.sep)) && process.getuid) {
      check(info.uid === process.getuid() && !(info.mode & 0o022))
      if (options.privateDir && current === dir) check((info.mode & 0o777) === 0o700)
    }
  }
  return true
}

export function sameFile(a: Stats, b?: Stats): boolean {
  return !!b && a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.size === b.size
    && a.uid === b.uid && a.ctimeMs === b.ctimeMs && b.nlink === 1
}

/** Check the open descriptor and the path against the inspected file before trusting its contents. */
export function readManagedFile(file: string, info: Stats, secret = false): string {
  check(info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= MAX_BYTES)
  if (process.getuid) {
    check(info.uid === process.getuid())
    if (secret) check((info.mode & 0o777) === 0o600)
  }
  const fd = fs.openSync(file, flags.O_RDONLY | NO_FOLLOW)
  try {
    check(sameFile(info, fs.fstatSync(fd)))
    const body = Buffer.alloc(info.size)
    check(fs.readSync(fd, body, 0, body.length, 0) === body.length && sameFile(info, stat(file)))
    return body.toString('utf8')
  } finally { fs.closeSync(fd) }
}

/** Missing is not an error. A foreign or unsafe binding must never be used, overwritten or unlinked. */
export function readCliBinding(home: string) {
  const file = bindingPath(home)
  if (!directory(path.dirname(file), home, { privateDir: true })) return
  const info = stat(file)
  if (!info) return
  const value = JSON.parse(readManagedFile(file, info, true)) as Binding
  check(value?.format === bindingHeader.format && value.version === bindingHeader.version && Object.keys(value).length === 5)
  check(typeof value.keyId === 'string' && value.keyId && validToken(value.token))
  const port = localMcpPort(value.url)
  check(port && value.url === localMcpUrl(port))
  return { info, value }
}

/** First bind is exclusive; rebind writes only through a verified handle, never truncating by path. */
export function writeCliBinding(home: string, port: number, key: { id: string; token: string }, previous?: Stats) {
  const file = bindingPath(home)
  const dir = path.dirname(file)
  check(key.id && validToken(key.token))
  const value: Binding = { ...bindingHeader, url: localMcpUrl(port), token: key.token, keyId: key.id }
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`)
  check(bytes.length <= MAX_BYTES && directory(dir, home, { create: true, privateDir: true }))
  const create = previous ? 0 : flags.O_CREAT | flags.O_EXCL
  const fd = fs.openSync(file, flags.O_WRONLY | NO_FOLLOW | create, 0o600)
  try {
    const info = fs.fstatSync(fd)
    check(directory(dir, home, { privateDir: true }))
    check(info.isFile() && sameFile(info, stat(file)) && (!previous || sameFile(previous, info)))
    fs.writeFileSync(fd, bytes)
    if (info.size > bytes.length) fs.ftruncateSync(fd, bytes.length)
  } finally { fs.closeSync(fd) }
}
