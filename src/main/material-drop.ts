import { once } from 'node:events'
import path from 'node:path'
import type { MessagePortMain } from 'electron'
import type { MaterialDropEntry, MaterialDropMessage, MaterialImportResult } from '../shared/desktop-api'

export type DroppedMaterial = MaterialDropEntry & { read: () => AsyncIterable<Uint8Array> }

const CHUNK_SIZE = 1024 * 1024

/** One port per drop. Only the file currently being copied can have a read in flight. */
export async function receiveMaterialDrop(
  port: MessagePortMain, entries: MaterialDropEntry[], run: (files: DroppedMaterial[]) => Promise<MaterialImportResult>,
) {
  const send = (message: MaterialDropMessage) => port.postMessage(message)
  const closed = new AbortController()
  port.once('close', () => closed.abort())
  port.start()

  async function* read(index: number) {
    let size: number | undefined
    let offset = 0
    try {
      do {
        const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(30_000)])
        send({ type: 'read', index, offset, length: CHUNK_SIZE })
        const [{ data }] = await once(port, 'message', { signal })
        size ??= data.size
        if (data.index !== index || data.offset !== offset || data.size !== size || !size || !Number.isSafeInteger(size)
          || !(data.bytes instanceof ArrayBuffer) || data.bytes.byteLength !== Math.min(CHUNK_SIZE, size - offset)) {
          throw new Error('Invalid drop data')
        }
        offset += data.bytes.byteLength
        yield new Uint8Array(data.bytes)
      } while (offset < size)
    } catch { throw new Error('EDROPREAD') }
  }

  try {
    const files = entries.map(({ name, path: source }, index) => {
      if (typeof name !== 'string' || (source !== null && (typeof source !== 'string' || !path.isAbsolute(source)))) {
        throw new Error('EINVAL: invalid drop')
      }
      return { name, path: source, read: () => read(index) }
    })
    send({ type: 'done', result: await run(files) })
  } catch (error) {
    send({ type: 'error', reason: (error as Error).message })
  } finally { port.close() }
}
