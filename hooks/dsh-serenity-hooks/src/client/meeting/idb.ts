/** 会议记录 client：分片暂存队列（IndexedDB，不可用时降级为内存 Map）。 */

export interface QueuedChunkRecord {
  key: string
  meetingId: string
  seq: number
  startMs: number
  durationMs: number
  data: ArrayBuffer
}

const DB_NAME = 'serenity-meeting'
const STORE = 'chunks'
const memory = new Map<string, QueuedChunkRecord>()
let dbPromise: Promise<IDBDatabase | null> | null = null

export function chunkKey(meetingId: string, seq: number): string {
  return `${meetingId}:${String(seq).padStart(6, '0')}`
}

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise !== null) return dbPromise
  if (typeof indexedDB === 'undefined') {
    dbPromise = Promise.resolve(null)
    return dbPromise
  }
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbPromise
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('indexedDB request failed'))
  })
}

export async function idbPutChunk(record: QueuedChunkRecord): Promise<void> {
  const db = await openDb()
  if (db === null) {
    memory.set(record.key, record)
    return
  }
  const tx = db.transaction(STORE, 'readwrite')
  tx.objectStore(STORE).put(record)
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('indexedDB put failed'))
    tx.onabort = () => reject(tx.error ?? new Error('indexedDB put aborted'))
  })
}

export async function idbGetChunk(key: string): Promise<QueuedChunkRecord | undefined> {
  const db = await openDb()
  if (db === null) return memory.get(key)
  const tx = db.transaction(STORE, 'readonly')
  const result = await requestToPromise(tx.objectStore(STORE).get(key) as IDBRequest<QueuedChunkRecord | undefined>)
  return result
}

export async function idbDeleteChunk(key: string): Promise<void> {
  const db = await openDb()
  if (db === null) {
    memory.delete(key)
    return
  }
  const tx = db.transaction(STORE, 'readwrite')
  tx.objectStore(STORE).delete(key)
  await new Promise<void>((resolve) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
    tx.onabort = () => resolve()
  })
}

export async function idbChunkKeys(meetingId: string): Promise<string[]> {
  const prefix = `${meetingId}:`
  const db = await openDb()
  if (db === null) {
    return [...memory.keys()].filter((k) => k.startsWith(prefix)).sort()
  }
  const tx = db.transaction(STORE, 'readonly')
  const keys = await requestToPromise(tx.objectStore(STORE).getAllKeys() as IDBRequest<IDBValidKey[]>)
  return keys.filter((k): k is string => typeof k === 'string' && k.startsWith(prefix)).sort()
}

export async function idbCountChunks(meetingId: string): Promise<number> {
  return (await idbChunkKeys(meetingId)).length
}
