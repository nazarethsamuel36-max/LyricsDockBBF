import { supabase } from '../lib/supabaseClient'
import type { PresentationCommand } from '../types/PresentationCommand'
import type { PresentationCommandEnvelope } from '../types/PresentationCommand'
import { getDeviceId } from './RoomService'

type CommandCallback = (command: PresentationCommand) => void
type ControllerConnectedCallback = (payload: { deviceId: string; role: string }) => void
type SyncRequestCallback = () => void

class PresentationRealtimeService {
  private channel: ReturnType<typeof supabase.channel> | null = null
  private roomId: string | null = null
  private authorizedControllerId: string | null = null
  private lastSequence = 0
  private sequence = 0
  private isSubscribed = false
  private pendingSyncRequest = false
  private callbacks = new Set<CommandCallback>()
  private controllerConnectCallbacks = new Set<ControllerConnectedCallback>()
  private syncRequestCallbacks = new Set<SyncRequestCallback>()

  connect(roomId: string, authorizedControllerId?: string | null) {
    if (this.channel && this.roomId === roomId) {
      if (authorizedControllerId !== undefined) {
        this.authorizedControllerId = authorizedControllerId
      }
      return
    }
    this.disconnect()

    this.roomId = roomId
    this.authorizedControllerId = authorizedControllerId ?? null
    this.lastSequence = 0
    this.channel = supabase
      .channel(`room_${roomId}_presentation`)
      .on('broadcast', { event: 'presentation_command' }, (message) => {
        const envelope = message.payload as PresentationCommandEnvelope
        if (!envelope || envelope.roomId !== this.roomId) return
        if (typeof envelope.sequence !== 'number') return
        // Guard against duplicate packet delivery within a 5-second window.
        // If sequence difference is larger, it indicates a clock/session reset: accept it.
        if (envelope.sequence <= this.lastSequence && this.lastSequence - envelope.sequence < 5000000) return
        if (!envelope.command || typeof envelope.command.type !== 'string') return
        this.lastSequence = envelope.sequence
        for (const callback of this.callbacks) callback(envelope.command)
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
        if (this.isSubscribed && this.pendingSyncRequest) {
          this.pendingSyncRequest = false
          void this.sendSyncRequest()
        }
      })
  }

  setAuthorizedControllerId(id: string | null) {
    this.authorizedControllerId = id
  }

  disconnect() {
    if (this.channel) void supabase.removeChannel(this.channel)
    this.channel = null
    this.roomId = null
    this.authorizedControllerId = null
    this.lastSequence = 0
    this.isSubscribed = false
    this.pendingSyncRequest = false
    this.callbacks.clear()
    this.controllerConnectCallbacks.clear()
    this.syncRequestCallbacks.clear()
  }

  async send(command: PresentationCommand) {
    if (!this.channel) return
    const roomId = this.roomId
    if (!roomId) return
    const envelope: PresentationCommandEnvelope = {
      roomId,
      senderDeviceId: getDeviceId(),
      sequence: Date.now() * 1000 + (++this.sequence % 1000),
      command,
    }
    await this.channel.send({
      type: 'broadcast',
      event: 'presentation_command',
      payload: envelope,
    })
  }

  async broadcastControllerConnected(role: string = 'controller') {
    if (!this.channel || !this.roomId) return
    await this.channel.send({
      type: 'broadcast',
      event: 'controller_connected',
      payload: {
        roomId: this.roomId,
        deviceId: getDeviceId(),
        role,
      },
    })
  }

  private async sendSyncRequest() {
    if (!this.channel || !this.roomId) return
    await this.channel.send({
      type: 'broadcast',
      event: 'request_sync',
      payload: {
        roomId: this.roomId,
        deviceId: getDeviceId(),
      },
    })
  }

  requestSync() {
    if (this.isSubscribed && this.channel && this.roomId) {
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
