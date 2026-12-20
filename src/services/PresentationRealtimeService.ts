import { supabase } from '../lib/supabaseClient'
import type { PresentationCommand, PresentationCommandEnvelope } from '../types/PresentationCommand'
import { getCurrentRoom, getDeviceId } from './RoomService'
import {
  detectTransport,
  emitLocalTransportEvent,
  getLocalWsUrl,
  isLocalModeSync,
} from './TransportService'

type CommandCallback = (command: PresentationCommand) => void
type ControllerConnectedCallback = (payload: { deviceId: string; role: string }) => void
type SyncRequestCallback = () => void

class PresentationRealtimeService {
  // Cloud (Supabase) state
  private channel: ReturnType<typeof supabase.channel> | null = null

  // Local (WebSocket) state
  private ws: WebSocket | null = null
  private wsMode: 'local' | 'cloud' | null = null
  private reconnectTimer: number | null = null
  private heartbeatTimer: number | null = null
  private reconnectAttempt = 0
  private manuallyClosed = false
  private connectToken = 0

  // Shared state
  private roomId: string | null = null
  private authorizedControllerId: string | null = null
  private lastSequence = 0
  private sequence = 0
  private isSubscribed = false
  private pendingSyncRequest = false
  private pendingControllerRole: string | null = null
  private callbacks = new Set<CommandCallback>()
  private controllerConnectCallbacks = new Set<ControllerConnectedCallback>()
  private syncRequestCallbacks = new Set<SyncRequestCallback>()

  connect(roomId: string, authorizedControllerId?: string | null) {
    if ((this.channel || this.ws || this.reconnectTimer !== null) && this.roomId === roomId) {
      if (authorizedControllerId !== undefined) {
        this.authorizedControllerId = authorizedControllerId
      }
      return
    }
    this.disconnect()

    this.roomId = roomId
    this.authorizedControllerId = authorizedControllerId ?? null
    this.lastSequence = 0
    this.manuallyClosed = false
    const token = ++this.connectToken

    if (isLocalModeSync()) {
      this.wsMode = 'local'
      this.openLocalSocket(roomId, token)
      return
    }

    // Confirm transport asynchronously in case connect() ran before detectTransport() resolved
    void detectTransport().then((info) => {
      if (this.connectToken !== token || this.manuallyClosed || this.roomId !== roomId) return
      if (info.mode === 'local') {
        this.wsMode = 'local'
        this.openLocalSocket(roomId, token)
      } else {
        this.wsMode = 'cloud'
        this.openSupabaseChannel(roomId)
      }
    })
  }

  private handleEnvelope(envelope: PresentationCommandEnvelope | undefined) {
    if (!envelope || envelope.roomId !== this.roomId) return
    if (typeof envelope.sequence !== 'number') return
    // Guard against duplicate packet delivery within a 5-second window.
    // If sequence difference is larger, it indicates a clock/session reset: accept it.
    if (envelope.sequence <= this.lastSequence && this.lastSequence - envelope.sequence < 5000000) return
    if (!envelope.command || typeof envelope.command.type !== 'string') return
    this.lastSequence = envelope.sequence
    for (const callback of this.callbacks) callback(envelope.command)
  }

  private flushPending() {
    if (this.pendingSyncRequest) {
      this.pendingSyncRequest = false
      void this.sendSyncRequest()
    }
    if (this.pendingControllerRole !== null) {
      const role = this.pendingControllerRole
      this.pendingControllerRole = null
      void this.broadcastControllerConnected(role)
    }
  }

  private openLocalSocket(roomId: string, token: number) {
    this.clearTimers()
    try {
      const ws = new WebSocket(getLocalWsUrl())
      this.ws = ws

      ws.onopen = () => {
        if (this.connectToken !== token || this.ws !== ws) {
          ws.close()
          return
        }
        this.reconnectAttempt = 0
        this.isSubscribed = true

        const current = getCurrentRoom()
        const role = current.isOwner
          ? 'viewer'
          : current.deviceType === 'controller'
            ? 'controller'
            : 'viewer'

        ws.send(JSON.stringify({
          type: 'join_room',
          roomId,
          deviceId: getDeviceId(),
          deviceType: role,
        }))

        // Keep idle sockets alive on iOS Safari / Android Chrome over mixer Wi-Fi
        this.heartbeatTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }))
          }
        }, 25000)

        this.flushPending()
      }

      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return
        let msg: {
          type?: string
          roomId?: string
          envelope?: PresentationCommandEnvelope
          payload?: { deviceId?: string; role?: string }
          participant?: unknown
          state?: unknown
        }
        try {
          msg = JSON.parse(event.data)
        } catch {
          return
        }
        if (!msg?.type) return

        if (msg.type === 'presentation_command') {
          this.handleEnvelope(msg.envelope)
        } else if (msg.type === 'controller_connected' && msg.payload?.deviceId) {
          this.authorizedControllerId = msg.payload.deviceId
          for (const cb of this.controllerConnectCallbacks) {
            cb({ deviceId: msg.payload.deviceId, role: msg.payload.role || 'controller' })
          }
        } else if (msg.type === 'request_sync') {
          for (const cb of this.syncRequestCallbacks) cb()
        } else if (msg.type === 'participant_joined' && msg.roomId && msg.participant) {
          emitLocalTransportEvent('participant_joined', {
            roomId: msg.roomId,
            participant: msg.participant,
          })
        } else if (msg.type === 'room_state' && msg.roomId && msg.state) {
          emitLocalTransportEvent('room_state', {
            roomId: msg.roomId,
            state: msg.state,
          })
        }
      }

      ws.onclose = () => {
        if (this.ws === ws) this.ws = null
        this.isSubscribed = false
        this.clearHeartbeat()
        if (this.manuallyClosed || this.connectToken !== token || this.roomId !== roomId) return
        // Auto-reconnect with bounded backoff (500ms -> 4s)
        const delay = Math.min(500 * Math.pow(2, this.reconnectAttempt++), 4000)
        this.reconnectTimer = window.setTimeout(() => {
          this.reconnectTimer = null
          if (!this.manuallyClosed && this.connectToken === token && this.roomId === roomId) {
            this.openLocalSocket(roomId, token)
          }
        }, delay)
      }

      ws.onerror = () => {
        // onclose will handle reconnect
      }
    } catch {
      this.isSubscribed = false
    }
  }

  private openSupabaseChannel(roomId: string) {
    this.channel = supabase
      .channel(`room_${roomId}_presentation`)
      .on('broadcast', { event: 'presentation_command' }, (message) => {
        this.handleEnvelope(message.payload as PresentationCommandEnvelope)
      })
      .on('broadcast', { event: 'controller_connected' }, (message) => {
        const payload = message.payload as { deviceId: string; role: string }
        if (payload?.deviceId) {
          this.authorizedControllerId = payload.deviceId
          for (const cb of this.controllerConnectCallbacks) cb(payload)
        }
      })
      .on('broadcast', { event: 'request_sync' }, () => {
        for (const cb of this.syncRequestCallbacks) cb()
      })
      .subscribe((status) => {
        this.isSubscribed = status === 'SUBSCRIBED'
        if (this.isSubscribed) {
          this.flushPending()
        }
      })
  }

  private clearHeartbeat() {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private clearTimers() {
    this.clearHeartbeat()
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  setAuthorizedControllerId(id: string | null) {
    this.authorizedControllerId = id
  }

  disconnect() {
    this.manuallyClosed = true
    this.connectToken += 1
    this.clearTimers()

    if (this.ws) {
      const socket = this.ws
      this.ws = null
      try {
        socket.close()
      } catch {
        // ignore
      }
    }

    if (this.channel) {
      void supabase.removeChannel(this.channel)
      this.channel = null
    }

    this.wsMode = null
    this.roomId = null
    this.authorizedControllerId = null
    this.lastSequence = 0
    this.isSubscribed = false
    this.pendingSyncRequest = false
    this.pendingControllerRole = null
    this.callbacks.clear()
    this.controllerConnectCallbacks.clear()
    this.syncRequestCallbacks.clear()
  }

  async send(command: PresentationCommand) {
    const roomId = this.roomId
    if (!roomId) return
    const envelope: PresentationCommandEnvelope = {
      roomId,
      senderDeviceId: getDeviceId(),
      sequence: Date.now() * 1000 + (++this.sequence % 1000),
      command,
    }

    if (this.wsMode === 'local') {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'presentation_command', roomId, envelope }))
      }
      return
    }

    if (!this.channel) return
    await this.channel.send({
      type: 'broadcast',
      event: 'presentation_command',
      payload: envelope,
    })
  }

  async broadcastControllerConnected(role: string = 'controller') {
    const roomId = this.roomId
    if (!roomId) return

    const payload = {
      roomId,
      deviceId: getDeviceId(),
      role,
    }

    if (this.wsMode === 'local' || isLocalModeSync()) {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'controller_connected', roomId, payload }))
      } else {
        this.pendingControllerRole = role
      }
      return
    }

    if (!this.channel || !this.isSubscribed) {
      this.pendingControllerRole = role
      return
    }
    await this.channel.send({
      type: 'broadcast',
      event: 'controller_connected',
      payload,
    })
  }

  private async sendSyncRequest() {
    const roomId = this.roomId
    if (!roomId) return
    const payload = {
      roomId,
      deviceId: getDeviceId(),
    }

    if (this.wsMode === 'local') {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'request_sync', roomId, payload }))
      }
      return
    }

    if (!this.channel) return
    await this.channel.send({
      type: 'broadcast',
      event: 'request_sync',
      payload,
    })
  }

  requestSync() {
    if (this.isSubscribed && this.roomId && (this.ws?.readyState === WebSocket.OPEN || this.channel)) {
      void this.sendSyncRequest()
    } else {
      this.pendingSyncRequest = true
    }
  }

  subscribe(callback: CommandCallback) {
    this.callbacks.add(callback)
    return () => this.callbacks.delete(callback)
  }

  onControllerConnected(callback: ControllerConnectedCallback) {
    this.controllerConnectCallbacks.add(callback)
    return () => this.controllerConnectCallbacks.delete(callback)
  }

  onRequestSync(callback: SyncRequestCallback) {
    this.syncRequestCallbacks.add(callback)
    return () => this.syncRequestCallbacks.delete(callback)
  }
}

export const presentationRealtime = new PresentationRealtimeService()
