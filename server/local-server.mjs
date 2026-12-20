#!/usr/bin/env node
/**
 * Worship Runtime — Zero-dependency Local Offline Server (HTTP + WebSocket)
 *
 * Serves the pre-built `dist/` folder (including the 733-song catalog in
 * `dist/exports/`) and provides in-memory rooms + real-time WebSocket relay
 * so laptops and phones can pair over a mixer Wi-Fi with NO internet connection.
 *
 * Usage:
 *   node server/local-server.mjs [--port 8080] [--no-open]
 */

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { exec } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const args = process.argv.slice(2)
const noOpen = args.includes('--no-open')
const portArgIdx = args.indexOf('--port')
const requestedPort = portArgIdx !== -1 && args[portArgIdx + 1]
  ? Number(args[portArgIdx + 1])
  : Number(process.env.PORT || 8080)

// Locate dist/: supports both repo root (`server/local-server.mjs`) and unzipped kit (`./dist` beside script)
const candidateDistDirs = [
  path.resolve(__dirname, 'dist'),
  path.resolve(__dirname, '..', 'dist'),
]
const distDir = candidateDistDirs.find((d) => fs.existsSync(path.join(d, 'index.html')))
if (!distDir) {
  console.error('❌ Could not find dist/index.html. Run `npm run build` first.')
  process.exit(1)
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
}

// ── LAN IP detection (recomputed per request in case Wi-Fi connects late) ────
const VIRTUAL_IFACE_RE = /(virtual|vbox|vmware|hyper-v|vethernet|wsl|docker|loopback|bluetooth|tailscale|zerotier|hamachi|tun|tap)/i
const WIFI_IFACE_RE = /(wi-?fi|wireless|wlan|airport|en0)/i

function isPrivateIpv4(ip) {
  if (ip.startsWith('192.168.')) return true
  if (ip.startsWith('10.')) return true
  if (ip.startsWith('172.')) {
    const second = Number(ip.split('.')[1])
    return second >= 16 && second <= 31
  }
  return false
}

function getLanIps() {
  const interfaces = os.networkInterfaces()
  const candidates = []

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue
    if (VIRTUAL_IFACE_RE.test(name)) continue
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue
      if (addr.address.startsWith('169.254.')) continue // APIPA link-local
      if (!isPrivateIpv4(addr.address)) continue
      let score = 0
      if (WIFI_IFACE_RE.test(name)) score += 10
      if (addr.address.startsWith('192.168.')) score += 5
      else if (addr.address.startsWith('10.')) score += 3
      // Windows Mobile Hotspot default gateway
      if (addr.address === '192.168.137.1') score += 8
      candidates.push({ name, ip: addr.address, score })
    }
  }

  candidates.sort((a, b) => b.score - a.score)
  return candidates
}

function getPrimaryLanIp() {
  const ips = getLanIps()
  return ips.length > 0 ? ips[0].ip : '127.0.0.1'
}

// ── In-memory room store ─────────────────────────────────────────────────────
function generateRoomCode(length = 4) {
  // Exclude ambiguous characters: 0/O, 1/I/L
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  const bytes = crypto.randomBytes(length)
  let code = ''
  for (let i = 0; i < length; i++) {
    code += chars[bytes[i] % chars.length]
  }
  return code
}

/** @type {Map<string, any>} roomId -> room */
const roomsById = new Map()
/** @type {Map<string, string>} PASSWORD_UPPER -> roomId */
const roomIdByPassword = new Map()
/** @type {Map<string, Map<string, any>>} roomId -> (deviceId -> participant) */
const participantsByRoom = new Map()
/** @type {Map<string, any>} roomId -> roomState */
const stateByRoom = new Map()
/** @type {Map<string, Set<any>>} roomId -> Set<WsClient> */
const socketsByRoom = new Map()

function createLocalRoom(passwordRaw, ownerId) {
  const password = String(passwordRaw || generateRoomCode()).trim().toUpperCase()
  const existingId = roomIdByPassword.get(password)
  if (existingId && roomsById.get(existingId)?.is_active) {
    return null
  }

  const now = new Date().toISOString()
  const id = crypto.randomUUID()
  const room = {
    id,
    password,
    owner_id: ownerId || 'local-server',
    created_at: now,
    expires_at: null,
    is_active: true,
  }
  roomsById.set(id, room)
  roomIdByPassword.set(password, id)
  participantsByRoom.set(id, new Map())
  stateByRoom.set(id, {
    id: crypto.randomUUID(),
    room_id: id,
    current_song_id: null,
    current_section_index: 0,
    current_slide_index: 0,
    live_song_id: null,
    live_section_index: 0,
    live_slide_index: 0,
    is_live_active: false,
    presentation_density: 1,
    updated_at: now,
  })
  return room
}

// Create a ready-to-scan fixed LOCAL room on startup (so OBS URL never changes)
const defaultRoom = createLocalRoom('LOCAL', 'local-server')

function upsertParticipant(roomId, deviceId, deviceType) {
  let map = participantsByRoom.get(roomId)
  if (!map) {
    map = new Map()
    participantsByRoom.set(roomId, map)
  }
  const now = new Date().toISOString()
  const existing = map.get(deviceId)
  const participant = existing
    ? { ...existing, device_type: deviceType || existing.device_type, last_active: now }
    : {
        id: crypto.randomUUID(),
        room_id: roomId,
        device_id: deviceId,
        device_type: deviceType || 'viewer',
        joined_at: now,
        last_active: now,
      }
  map.set(deviceId, participant)
  return participant
}

function broadcastToRoom(roomId, payload, excludeClient = null) {
  const clients = socketsByRoom.get(roomId)
  if (!clients || clients.size === 0) return
  const encoded = encodeWsTextFrame(JSON.stringify(payload))
  for (const client of clients) {
    if (client === excludeClient) continue
    if (client.socket.destroyed || !client.socket.writable) {
      clients.delete(client)
      continue
    }
    try {
      client.socket.write(encoded)
    } catch {
      clients.delete(client)
    }
  }
}

// ── Minimal RFC 6455 WebSocket implementation (zero dependencies) ────────────
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_WS_PAYLOAD = 1024 * 1024 // 1 MB

function encodeWsFrame(opcode, payloadBuffer) {
  const len = payloadBuffer.length
  let header
  if (len < 126) {
    header = Buffer.alloc(2)
    header[0] = 0x80 | opcode
    header[1] = len
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payloadBuffer])
}

function encodeWsTextFrame(text) {
  return encodeWsFrame(0x1, Buffer.from(text, 'utf8'))
}

function handleWsUpgrade(req, socket) {
  const key = req.headers['sec-websocket-key']
  if (!key) {
    socket.destroy()
    return
  }

  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64')
  const headers = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '\r\n',
  ]
  socket.setNoDelay(true)
  socket.write(headers.join('\r\n'))

  const client = { socket, roomId: null, deviceId: null }
  let buffer = Buffer.alloc(0)
  let fragmentOpcode = null
  let fragmentChunks = []

  const detach = () => {
    if (client.roomId) {
      const set = socketsByRoom.get(client.roomId)
      if (set) {
        set.delete(client)
        if (set.size === 0) socketsByRoom.delete(client.roomId)
      }
    }
  }

  const handleMessage = (rawText) => {
    let msg
    try {
      msg = JSON.parse(rawText)
    } catch {
      return
    }
    if (!msg || typeof msg.type !== 'string') return

    if (msg.type === 'ping') {
      if (!socket.destroyed && socket.writable) {
        socket.write(encodeWsTextFrame(JSON.stringify({ type: 'pong', ts: Date.now() })))
      }
      return
    }

    if (msg.type === 'join_room' && typeof msg.roomId === 'string') {
      detach()
      client.roomId = msg.roomId
      client.deviceId = typeof msg.deviceId === 'string' ? msg.deviceId : null
      let set = socketsByRoom.get(msg.roomId)
      if (!set) {
        set = new Set()
        socketsByRoom.set(msg.roomId, set)
      }
      set.add(client)

      if (client.deviceId && roomsById.has(msg.roomId)) {
        const participant = upsertParticipant(msg.roomId, client.deviceId, msg.deviceType || 'viewer')
        broadcastToRoom(msg.roomId, {
          type: 'participant_joined',
          roomId: msg.roomId,
          participant,
        }, client)
      }
      return
    }

    const roomId = msg.roomId || client.roomId
    if (!roomId) return

    if (
      msg.type === 'presentation_command' ||
      msg.type === 'controller_connected' ||
      msg.type === 'request_sync'
    ) {
      broadcastToRoom(roomId, { ...msg, roomId }, client)
    }
  }

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])

    while (buffer.length >= 2) {
      const byte0 = buffer[0]
      const byte1 = buffer[1]
      const fin = (byte0 & 0x80) !== 0
      const opcode = byte0 & 0x0f
      const masked = (byte1 & 0x80) !== 0
      let payloadLen = byte1 & 0x7f
      let offset = 2

      if (payloadLen === 126) {
        if (buffer.length < 4) return
        payloadLen = buffer.readUInt16BE(2)
        offset = 4
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return
        const bigLen = buffer.readBigUInt64BE(2)
        if (bigLen > BigInt(MAX_WS_PAYLOAD)) {
          socket.destroy()
          return
        }
        payloadLen = Number(bigLen)
        offset = 10
      }

      if (payloadLen > MAX_WS_PAYLOAD) {
        socket.destroy()
        return
      }

      const maskLen = masked ? 4 : 0
      if (buffer.length < offset + maskLen + payloadLen) return

      let payload = buffer.subarray(offset + maskLen, offset + maskLen + payloadLen)
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4)
        const unmasked = Buffer.alloc(payloadLen)
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3]
        }
        payload = unmasked
      }

      buffer = buffer.subarray(offset + maskLen + payloadLen)

      if (opcode === 0x8) {
        // Close
        try {
          socket.write(encodeWsFrame(0x8, Buffer.alloc(0)))
        } catch {
          // ignore
        }
        detach()
        socket.end()
        return
      }

      if (opcode === 0x9) {
        // Ping -> Pong
        try {
          socket.write(encodeWsFrame(0xA, payload))
        } catch {
          // ignore
        }
        continue
      }

      if (opcode === 0xA) {
        // Pong
        continue
      }

      if (opcode === 0x1 || opcode === 0x0) {
        if (opcode === 0x1) {
          fragmentOpcode = 0x1
          fragmentChunks = [payload]
        } else if (fragmentOpcode === 0x1) {
          fragmentChunks.push(payload)
        }

        if (fin && fragmentOpcode === 0x1) {
          const full = Buffer.concat(fragmentChunks)
          fragmentOpcode = null
          fragmentChunks = []
          handleMessage(full.toString('utf8'))
        }
      }
    }
  })

  socket.on('close', detach)
  socket.on('end', detach)
  socket.on('error', () => {
    detach()
    socket.destroy()
  })
}

// ── HTTP helpers ─────────────────────────────────────────────────────────────
function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  })
  res.end(body)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 1024 * 1024) {
        reject(new Error('Body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function serveStaticFile(res, filePath, cacheControl = 'no-cache') {
  const ext = path.extname(filePath).toLowerCase()
  const contentType = MIME_TYPES[ext] || 'application/octet-stream'
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    })
    res.end(content)
  })
}

function createHttpServer(getActivePort) {
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    const pathname = decodeURIComponent(reqUrl.pathname)

    if (req.method === 'OPTIONS' && pathname.startsWith('/api/')) {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      })
      res.end()
      return
    }

    // ── Local Offline API ────────────────────────────────────────────────────
    if (pathname === '/api/server-info' && req.method === 'GET') {
      const port = getActivePort()
      const lanCandidates = getLanIps()
      const lanIp = lanCandidates.length > 0 ? lanCandidates[0].ip : '127.0.0.1'
      sendJson(res, 200, {
        mode: 'local',
        lanIp,
        allLanIps: lanCandidates.map((c) => ({ interface: c.name, ip: c.ip })),
        port,
        joinBaseUrl: `http://${lanIp}:${port}`,
        defaultRoomCode: defaultRoom?.is_active ? defaultRoom.password : null,
        defaultRoomId: defaultRoom?.is_active ? defaultRoom.id : null,
      })
      return
    }

    if (pathname === '/api/rooms' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req)
        let room = createLocalRoom(body.password, body.owner_id)
        if (!room) {
          room = createLocalRoom(generateRoomCode(6), body.owner_id)
        }
        sendJson(res, 201, room)
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' })
      }
      return
    }

    if (pathname === '/api/rooms/join' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req)
        const password = String(body.password || '').trim().toUpperCase()
        const roomId = roomIdByPassword.get(password)
        const room = roomId ? roomsById.get(roomId) : null
        if (!room || !room.is_active) {
          sendJson(res, 404, { error: 'Room not found or inactive' })
          return
        }
        const deviceId = String(body.device_id || '')
        const deviceType = body.device_type === 'controller' ? 'controller' : 'viewer'
        if (deviceId) {
          const participant = upsertParticipant(room.id, deviceId, deviceType)
          broadcastToRoom(room.id, {
            type: 'participant_joined',
            roomId: room.id,
            participant,
          })
        }
        sendJson(res, 200, room)
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' })
      }
      return
    }

    if (pathname === '/api/rooms/leave' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req)
        const roomId = String(body.room_id || '')
        const deviceId = String(body.device_id || '')
        if (roomId && deviceId) {
          participantsByRoom.get(roomId)?.delete(deviceId)
        }
        sendJson(res, 200, { ok: true })
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' })
      }
      return
    }

    if (pathname === '/api/rooms/end' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req)
        const roomId = String(body.room_id || '')
        const ownerId = String(body.owner_id || '')
        const room = roomsById.get(roomId)
        if (!room || (room.owner_id !== ownerId && room.owner_id !== 'local-server')) {
          sendJson(res, 403, { error: 'Not authorized to end room' })
          return
        }
        room.is_active = false
        broadcastToRoom(roomId, { type: 'room_ended', roomId })
        sendJson(res, 200, { ok: true })
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' })
      }
      return
    }

    const participantsMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/participants$/)
    if (participantsMatch && req.method === 'GET') {
      const roomId = participantsMatch[1]
      const map = participantsByRoom.get(roomId)
      sendJson(res, 200, map ? Array.from(map.values()) : [])
      return
    }

    const stateMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/state$/)
    if (stateMatch) {
      const roomId = stateMatch[1]
      const state = stateByRoom.get(roomId)
      if (!state) {
        sendJson(res, 404, { error: 'Room state not found' })
        return
      }
      if (req.method === 'GET') {
        sendJson(res, 200, state)
        return
      }
      if (req.method === 'POST') {
        try {
          const body = await readJsonBody(req)
          const room = roomsById.get(roomId)
          if (!room || (room.owner_id !== body.owner_id && room.owner_id !== 'local-server')) {
            sendJson(res, 403, { error: 'Not authorized to update state' })
            return
          }
          const updated = {
            ...state,
            ...(body.updates || {}),
            room_id: roomId,
            updated_at: new Date().toISOString(),
          }
          stateByRoom.set(roomId, updated)
          broadcastToRoom(roomId, { type: 'room_state', roomId, state: updated })
          sendJson(res, 200, { ok: true, state: updated })
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body' })
        }
        return
      }
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Unknown API endpoint' })
      return
    }

    // ── Static files + SPA fallback ──────────────────────────────────────────
    const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
    const resolved = path.resolve(distDir, relativePath)
    if (!resolved.startsWith(distDir)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Forbidden')
      return
    }

    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      const isImmutable = pathname.startsWith('/assets/')
      const isIndex = pathname === '/' || pathname === '/index.html' || pathname === '/sw.js'
      const cacheControl = isImmutable
        ? 'public, max-age=31536000, immutable'
        : isIndex
          ? 'no-store'
          : 'no-cache'
      serveStaticFile(res, resolved, cacheControl)
      return
    }

    // Missing asset/export returns 404 instead of index.html
    if (pathname.startsWith('/assets/') || pathname.startsWith('/exports/') || path.extname(pathname)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return
    }

    // SPA route fallback (/view, /controller, /join/CODE, /presenter, etc.)
    serveStaticFile(res, path.join(distDir, 'index.html'), 'no-store')
  })

  server.on('upgrade', (req, socket) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    if (reqUrl.pathname === '/ws') {
      handleWsUpgrade(req, socket)
    } else {
      socket.destroy()
    }
  })

  return server
}

function openBrowser(url) {
  const platform = process.platform
  const cmd = platform === 'win32'
    ? `start "" "${url}"`
    : platform === 'darwin'
      ? `open "${url}"`
      : `xdg-open "${url}"`
  exec(cmd, () => {
    // Ignore errors in headless environments
  })
}

function listenWithFallback(startPort, maxAttempts = 10) {
  let currentPort = startPort
  let activePort = startPort

  const server = createHttpServer(() => activePort)

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && currentPort < startPort + maxAttempts) {
      console.warn(`Port ${currentPort} is in use, trying ${currentPort + 1}...`)
      currentPort += 1
      server.listen(currentPort, '0.0.0.0')
      return
    }
    console.error('❌ Server failed to start:', err)
    process.exit(1)
  })

  server.on('listening', () => {
    activePort = server.address().port
    const lanIp = getPrimaryLanIp()
    const roomCode = defaultRoom.password
    const viewUrl = `http://localhost:${activePort}/view?room=${roomCode}&qr=1`
    const obsUrl = `http://localhost:${activePort}/view?room=${roomCode}`
    const phoneUrl = `http://${lanIp}:${activePort}/join/${roomCode}?role=controller`

    console.log('')
    console.log('╔══════════════════════════════════════════════════════════╗')
    console.log('║        Worship Runtime — Offline Local Server            ║')
    console.log('╚══════════════════════════════════════════════════════════╝')
    console.log(`  Serving from : ${distDir}`)
    console.log(`  Local Room   : ${roomCode} (no internet / no Supabase needed)`)
    console.log(`  Laptop View  : ${viewUrl}`)
    console.log(`  OBS Source   : ${obsUrl}`)
    console.log(`  Phone Join   : ${phoneUrl}`)
    const allIps = getLanIps()
    if (allIps.length > 1) {
      console.log('  Other LAN IPs:')
      for (const item of allIps.slice(1)) {
        console.log(`    - ${item.name}: http://${item.ip}:${activePort}/join/${roomCode}?role=controller`)
      }
    }
    console.log('')
    console.log('  Tip: Connect BOTH laptop and phone to your mixer Wi-Fi.')
    console.log('       If your phone warns "No internet", tap Keep Wi-Fi.')
    console.log('  Press Ctrl+C to stop.')
    console.log('')

    if (!noOpen) {
      openBrowser(viewUrl)
    }
  })

  server.listen(currentPort, '0.0.0.0')
}

listenWithFallback(requestedPort)
