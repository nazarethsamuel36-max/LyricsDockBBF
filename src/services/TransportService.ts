export interface ServerInfo {
  mode: 'local' | 'cloud'
  lanIp: string | null
  allLanIps: { interface: string; ip: string }[]
  port: number | null
  joinBaseUrl: string
  defaultRoomCode: string | null
  defaultRoomId: string | null
}

let cachedInfo: ServerInfo | null = null
let detectPromise: Promise<ServerInfo> | null = null

const CLOUD_INFO = (): ServerInfo => ({
  mode: 'cloud',
  lanIp: null,
  allLanIps: [],
  port: null,
  joinBaseUrl: window.location.origin,
  defaultRoomCode: null,
  defaultRoomId: null,
})

async function fetchServerInfo(timeoutMs = 1200): Promise<ServerInfo> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch('/api/server-info', {
      cache: 'no-store',
      signal: controller.signal,
    })
    const contentType = res.headers.get('content-type') || ''
    if (!res.ok || !contentType.includes('application/json')) {
      return CLOUD_INFO()
    }
    const data = (await res.json()) as Partial<ServerInfo>
    if (data?.mode !== 'local') {
      return CLOUD_INFO()
    }
    return {
      mode: 'local',
      lanIp: data.lanIp ?? null,
      allLanIps: Array.isArray(data.allLanIps) ? data.allLanIps : [],
      port: typeof data.port === 'number' ? data.port : null,
      joinBaseUrl: typeof data.joinBaseUrl === 'string' ? data.joinBaseUrl : window.location.origin,
      defaultRoomCode: data.defaultRoomCode ?? null,
      defaultRoomId: data.defaultRoomId ?? null,
    }
  } catch {
    return CLOUD_INFO()
  } finally {
    window.clearTimeout(timer)
  }
}

/** Detect once whether we are served by the local offline server or cloud hosting. */
export function detectTransport(): Promise<ServerInfo> {
  if (cachedInfo) return Promise.resolve(cachedInfo)
  if (!detectPromise) {
    detectPromise = fetchServerInfo().then((info) => {
      cachedInfo = info
      detectPromise = null
      return info
    })
  }
  return detectPromise
}

/** Re-query /api/server-info (useful when the laptop joins mixer Wi-Fi after launch). */
export async function refreshTransportInfo(): Promise<ServerInfo> {
  const info = await fetchServerInfo()
  cachedInfo = info
  return info
}

export function getTransportInfoSync(): ServerInfo {
  return cachedInfo ?? CLOUD_INFO()
}

export function isLocalModeSync(): boolean {
  return cachedInfo?.mode === 'local'
}

export function getLocalWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}/ws`
}

// Lightweight local event bus (avoids circular imports between RoomService and PresentationRealtimeService)
type LocalEventHandler<T = unknown> = (payload: T) => void
const localListeners = new Map<string, Set<LocalEventHandler>>()

export function emitLocalTransportEvent<T>(event: string, payload: T): void {
  const set = localListeners.get(event)
  if (!set) return
  for (const handler of set) handler(payload)
}

export function onLocalTransportEvent<T>(event: string, handler: LocalEventHandler<T>): () => void {
  let set = localListeners.get(event)
  if (!set) {
    set = new Set()
    localListeners.set(event, set)
  }
  const wrapped = handler as LocalEventHandler
  set.add(wrapped)
  return () => {
    set?.delete(wrapped)
  }
}
