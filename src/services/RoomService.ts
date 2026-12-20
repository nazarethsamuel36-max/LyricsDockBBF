import { supabase } from '../lib/supabaseClient'
import {
  detectTransport,
  isLocalModeSync,
  onLocalTransportEvent,
} from './TransportService'

export interface PresentationRoom {
  id: string
  password: string
  owner_id: string
  created_at: string
  expires_at: string | null
  is_active: boolean
}

export interface RoomState {
  id: string
  room_id: string
  current_song_id: number | null
  current_section_index: number
  current_slide_index: number
  live_song_id: number | null
  live_section_index: number
  live_slide_index: number
  is_live_active: boolean
  presentation_density: number
  updated_at: string
}

export interface RoomParticipant {
  id: string
  room_id: string
  device_id: string
  device_type: 'controller' | 'viewer'
  joined_at: string
  last_active: string
}

const ROOM_SESSION_TTL_MS = 12 * 60 * 60 * 1000 // 12 hours

// Generate a UUID safely even on plain HTTP LAN origins where crypto.randomUUID() is unavailable
export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    try {
      return crypto.randomUUID()
    } catch {
      // Fall through to getRandomValues fallback
    }
  }

  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }

  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

// Generate a human-readable room password (6 characters, avoiding ambiguous 0/O/1/I/L)
function generateRoomPassword(): string {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  const length = 6
  let password = ''
  for (let i = 0; i < length; i++) {
    password += chars.charAt(Math.floor(Math.random() * chars.length))
  }
  return password
}

// Generate a unique device ID for this browser
export function getDeviceId(): string {
  let deviceId = localStorage.getItem('worship_runtime_device_id')
  if (!deviceId) {
    deviceId = generateUuid()
    localStorage.setItem('worship_runtime_device_id', deviceId)
  }
  return deviceId
}

// Store room session in localStorage
function persistRoomSession(room: PresentationRoom, password: string, isOwner: boolean, deviceType?: 'controller' | 'viewer'): void {
  localStorage.setItem('worship_runtime_current_room_id', room.id)
  localStorage.setItem('worship_runtime_current_room_password', password.toUpperCase())
  localStorage.setItem('worship_runtime_is_room_owner', isOwner ? 'true' : 'false')
  if (deviceType) {
    localStorage.setItem('worship_runtime_device_type', deviceType)
  }
  localStorage.setItem('worship_runtime_room_owner_id', room.owner_id)
  localStorage.setItem('worship_runtime_room_joined_at', String(Date.now()))
}

// Create a new presentation room
export async function createRoom(): Promise<{ room: PresentationRoom; password: string } | null> {
  try {
    const deviceId = getDeviceId()
    const password = generateRoomPassword()
    const transport = await detectTransport()

    if (transport.mode === 'local') {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, owner_id: deviceId }),
      })
      if (!res.ok) {
        console.error('Error creating local room:', res.status)
        return null
      }
      const room = (await res.json()) as PresentationRoom
      persistRoomSession(room, room.password, true, 'viewer')
      return { room, password: room.password }
    }

    const { data: room, error } = await supabase.rpc('create_presentation_room', {
      p_password: password,
      p_owner_id: deviceId,
    })

    if (error || !room) {
      console.error('Error creating room:', error)
      return null
    }

    persistRoomSession(room as PresentationRoom, password, true)
    return { room: room as PresentationRoom, password }
  } catch (error) {
    console.error('Error in createRoom:', error)
    return null
  }
}

// Join an existing room by password
export async function joinRoom(password: string, deviceType: 'controller' | 'viewer' = 'viewer'): Promise<PresentationRoom | null> {
  try {
    const deviceId = getDeviceId()
    const normalizedPassword = password.trim().toUpperCase()
    const transport = await detectTransport()

    console.log(`Attempting to join ${transport.mode} room with password:`, normalizedPassword)

    if (transport.mode === 'local') {
      const res = await fetch('/api/rooms/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: normalizedPassword,
          device_id: deviceId,
          device_type: deviceType,
        }),
      })
      if (!res.ok) {
        console.error('Local room not found or error:', res.status)
        return null
      }
      const room = (await res.json()) as PresentationRoom
      persistRoomSession(room, normalizedPassword, false, deviceType)
      return room
    }

    const { data: room, error } = await supabase.rpc('join_presentation_room', {
      p_password: normalizedPassword,
      p_device_id: deviceId,
      p_device_type: deviceType,
    })

    if (error || !room) {
      console.error('Room not found or error:', error)
      return null
    }

    persistRoomSession(room as PresentationRoom, normalizedPassword, false, deviceType)
    console.log('Successfully joined room:', room.id)
    return room as PresentationRoom
  } catch (error) {
    console.error('Error in joinRoom:', error)
    return null
  }
}

// Clear local room session & cached presenter state
export function clearLocalRoom(): void {
  localStorage.removeItem('worship_runtime_current_room_id')
  localStorage.removeItem('worship_runtime_current_room_password')
  localStorage.removeItem('worship_runtime_is_room_owner')
  localStorage.removeItem('worship_runtime_device_type')
  localStorage.removeItem('worship_runtime_room_owner_id')
  localStorage.removeItem('worship_runtime_room_joined_at')
  localStorage.removeItem('worship_runtime_presenter_state')
}

export function isRoomSessionExpired(): boolean {
  const joinedAtRaw = localStorage.getItem('worship_runtime_room_joined_at')
  if (!joinedAtRaw) return false
  const joinedAt = Number(joinedAtRaw)
  if (!Number.isFinite(joinedAt)) return true
  return Date.now() - joinedAt > ROOM_SESSION_TTL_MS
}

// Verify that the locally stored room is still active and within TTL
export async function verifyActiveRoom(): Promise<boolean> {
  const { roomId, password, isOwner, deviceType } = getCurrentRoom()
  if (!roomId || !password) return false

  if (isRoomSessionExpired()) {
    clearLocalRoom()
    return false
  }

  try {
    const deviceId = getDeviceId()
    const roleForCheck: 'controller' | 'viewer' =
      !isOwner && deviceType === 'controller' ? 'controller' : 'viewer'
    const transport = await detectTransport()

    if (transport.mode === 'local') {
      const res = await fetch('/api/rooms/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: password.toUpperCase(),
          device_id: deviceId,
          device_type: roleForCheck,
        }),
      })
      if (!res.ok) {
        clearLocalRoom()
        return false
      }
      const room = (await res.json()) as PresentationRoom
      // Refresh roomId in case the local server reused a code
      localStorage.setItem('worship_runtime_current_room_id', room.id)
      localStorage.setItem('worship_runtime_room_joined_at', String(Date.now()))
      return true
    }

    const { data: room, error } = await supabase.rpc('join_presentation_room', {
      p_password: password.toUpperCase(),
      p_device_id: deviceId,
      p_device_type: roleForCheck,
    })

    if (error || !room) {
      clearLocalRoom()
      return false
    }

    localStorage.setItem('worship_runtime_room_joined_at', String(Date.now()))
    return true
  } catch {
    // On offline/network failure, keep the local session so offline/flaky mobile still works
    return true
  }
}

// Leave current room
export async function leaveRoom(): Promise<void> {
  try {
    const roomId = localStorage.getItem('worship_runtime_current_room_id')
    const deviceId = getDeviceId()

    if (!roomId) {
      clearLocalRoom()
      return
    }

    const transport = await detectTransport()
    if (transport.mode === 'local') {
      await fetch('/api/rooms/leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room_id: roomId, device_id: deviceId }),
      })
      clearLocalRoom()
      return
    }

    // Remove participant record via secure RPC
    await supabase.rpc('leave_presentation_room', {
      p_room_id: roomId,
      p_device_id: deviceId,
    })

    clearLocalRoom()
  } catch (error) {
    console.error('Error in leaveRoom:', error)
    clearLocalRoom()
  }
}

// Get current room info from localStorage
export function getCurrentRoom(): { roomId: string | null; password: string | null; isOwner: boolean; deviceType: string | null; ownerDeviceId: string | null } {
  return {
    roomId: localStorage.getItem('worship_runtime_current_room_id'),
    password: localStorage.getItem('worship_runtime_current_room_password'),
    isOwner: localStorage.getItem('worship_runtime_is_room_owner') === 'true',
    deviceType: localStorage.getItem('worship_runtime_device_type'),
    ownerDeviceId: localStorage.getItem('worship_runtime_room_owner_id'),
  }
}

// Get room state
export async function getRoomState(roomId: string): Promise<RoomState | null> {
  try {
    const transport = await detectTransport()
    if (transport.mode === 'local') {
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/state`, { cache: 'no-store' })
      if (!res.ok) return null
      return (await res.json()) as RoomState
    }

    const { data, error } = await supabase
      .from('room_state')
      .select('*')
      .eq('room_id', roomId)
      .single()

    if (error) {
      console.error('Error getting room state:', error)
      return null
    }

    return data
  } catch (error) {
    console.error('Error in getRoomState:', error)
    return null
  }
}

// Update room state (only room owner should do this)
export async function updateRoomState(roomId: string, updates: Partial<RoomState>): Promise<boolean> {
  try {
    const isOwner = localStorage.getItem('worship_runtime_is_room_owner') === 'true'

    if (!isOwner) {
      console.warn('Only room owner can update room state')
      return false
    }

    const deviceId = getDeviceId()
    const transport = await detectTransport()
    if (transport.mode === 'local') {
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner_id: deviceId, updates }),
      })
      return res.ok
    }

    const { data: success, error } = await supabase.rpc('update_presentation_state', {
      p_room_id: roomId,
      p_owner_id: deviceId,
      p_updates: updates,
    })

    if (error || !success) {
      console.error('Error updating room state:', error)
      return false
    }

    return true
  } catch (error) {
    console.error('Error in updateRoomState:', error)
    return false
  }
}

// Subscribe to room state changes
export function subscribeToRoomState(
  roomId: string,
  callback: (state: RoomState) => void
): () => void {
  if (isLocalModeSync()) {
    return onLocalTransportEvent<{ roomId: string; state: RoomState }>('room_state', (event) => {
      if (event.roomId === roomId && event.state) {
        callback(event.state)
      }
    })
  }

  const channel = supabase
    .channel(`room_state_${roomId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'room_state',
        filter: `room_id=eq.${roomId}`,
      },
      (payload) => {
        if (payload.new) {
          callback(payload.new as RoomState)
        }
      }
    )
    .subscribe()

  return () => {
    supabase.removeChannel(channel)
  }
}

// End room (only owner can do this)
export async function endRoom(roomId: string): Promise<boolean> {
  try {
    const isOwner = localStorage.getItem('worship_runtime_is_room_owner') === 'true'

    if (!isOwner) {
      console.warn('Only room owner can end room')
      return false
    }

    const deviceId = getDeviceId()
    const transport = await detectTransport()
    if (transport.mode === 'local') {
      const res = await fetch('/api/rooms/end', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room_id: roomId, owner_id: deviceId }),
      })
      clearLocalRoom()
      return res.ok
    }

    const { data: success, error } = await supabase.rpc('end_presentation_room', {
      p_room_id: roomId,
      p_owner_id: deviceId,
    })

    if (error || !success) {
      console.error('Error ending room:', error)
      return false
    }

    await leaveRoom()
    return true
  } catch (error) {
    console.error('Error in endRoom:', error)
    return false
  }
}

// Get active room participants
export async function getRoomParticipants(roomId: string): Promise<RoomParticipant[]> {
  try {
    const transport = await detectTransport()
    if (transport.mode === 'local') {
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/participants`, { cache: 'no-store' })
      if (!res.ok) return []
      return (await res.json()) as RoomParticipant[]
    }

    const { data, error } = await supabase
      .from('room_participants')
      .select('*')
      .eq('room_id', roomId)
    if (error) return []
    return data ?? []
  } catch {
    return []
  }
}

// Subscribe to room participants joining
export function subscribeToRoomParticipants(
  roomId: string,
  onParticipantJoined: (participant: RoomParticipant) => void
): () => void {
  if (isLocalModeSync()) {
    return onLocalTransportEvent<{ roomId: string; participant: RoomParticipant }>('participant_joined', (event) => {
      if (event.roomId === roomId && event.participant) {
        onParticipantJoined(event.participant)
      }
    })
  }

  const channel = supabase
    .channel(`room_participants_${roomId}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'room_participants',
        filter: `room_id=eq.${roomId}`,
      },
      (payload) => {
        if (payload.new) {
          onParticipantJoined(payload.new as RoomParticipant)
        }
      }
    )
    .subscribe()

  return () => {
    void supabase.removeChannel(channel)
  }
}
