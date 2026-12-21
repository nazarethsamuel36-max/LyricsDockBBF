import { useEffect, useState, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { QRCodeSVG } from 'qrcode.react'
import { getCurrentRoom, joinRoom, subscribeToRoomParticipants, getRoomParticipants, getDeviceId } from '../services/RoomService'
import { getSongById } from '../services/DataService'
import { db } from '../db/Database'
import { PresentationRenderer, PROJECTOR_STAGE } from '../presentation/PresentationRenderer'
import { presentationRealtime } from '../services/PresentationRealtimeService'
import { detectTransport, refreshTransportInfo } from '../services/TransportService'
import type { PresentationCommand } from '../types/PresentationCommand'

interface CurrentSlide {
  lines: string[]
  sectionTitle: string
}

type DiagnosticStatus = 'LOADING' | 'READY' | 'EMPTY' | 'ERROR'

type DisplaySource = 'SHOW_SLIDE' | 'ROOM_STATE' | 'BROADCAST_CHANNEL' | 'LOAD_SONG' | 'SET_LIVE_OFF' | 'CLEAR_SONG' | 'INIT' | null

interface DiagnosticState {
  controllerSongId: number | null
  controllerSongTitle: string | null
  requestedSongId: number | null
  requestedSongTitle: string | null
  loadedSongId: number | null
  loadedSongTitle: string | null
  indexedDb: 'FOUND' | 'MISSING' | 'UNKNOWN'
  status: DiagnosticStatus
  sectionIndex: number | null
  slideIndex: number | null
  requestedSlideExists: boolean | null
  songMatch: boolean | null
  slideExists: boolean | null
  displayed: 'VISIBLE' | 'BLANK' | 'INVALID'
  mismatches: string[]
  lastDisplaySource: DisplaySource
  lastDisplayTime: number
}

function ViewPage() {
  const navigate = useNavigate()
  const [currentSlide, setCurrentSlide] = useState<CurrentSlide | null>(null)
  const [diagnostic, setDiagnostic] = useState<DiagnosticState>({
    controllerSongId: null,
    controllerSongTitle: null,
    requestedSongId: null,
    requestedSongTitle: null,
    loadedSongId: null,
    loadedSongTitle: null,
    indexedDb: 'UNKNOWN',
    status: 'EMPTY',
    sectionIndex: null,
    slideIndex: null,
    requestedSlideExists: null,
    songMatch: null,
    slideExists: null,
    displayed: 'BLANK',
    mismatches: [],
    lastDisplaySource: null,
    lastDisplayTime: 0,
  })
  const [connectionStatus, setConnectionStatus] = useState<'connecting' | 'connected' | 'broadcast' | 'error'>('connecting')
  const prevSlideKey = useRef<string>('')
  const hasVisibleSlideRef = useRef(false)
  const joinedRef = useRef(false)
  const presentationRef = useRef<{ songId: number; density: 4 | 2 | 1; presentation: ReturnType<typeof PresentationRenderer.render> } | null>(null)
  const loadRequestRef = useRef(0)
  const displayRequestRef = useRef(0) // Unified request ID for all display operations
  const searchParams = new URLSearchParams(window.location.search)
  const isQrParam = searchParams.get('qr') === '1'
  const roomParam = searchParams.get('room')
  const currentRoom = getCurrentRoom()
  const activePassword = (roomParam || currentRoom.password || '').toUpperCase()
  const [activeRoomId, setActiveRoomId] = useState<string | null>(
    roomParam && currentRoom.password && roomParam.toUpperCase() !== currentRoom.password.toUpperCase()
      ? null
      : currentRoom.roomId
  )
  const [showQrOverlay, setShowQrOverlay] = useState(isQrParam)
  const [joinBaseUrl, setJoinBaseUrl] = useState<string>(window.location.origin)
  const [isLocalMode, setIsLocalMode] = useState(false)
  const [viewport, setViewport] = useState<{ w: number; h: number }>(() =>
    typeof window !== 'undefined'
      ? { w: window.innerWidth, h: window.innerHeight }
      : { w: PROJECTOR_STAGE.width, h: PROJECTOR_STAGE.height }
  )
  const qrJoinUrl = `${joinBaseUrl}/join/${activePassword}?role=controller`

  useEffect(() => {
    const handleResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight })
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  // ── Load local server LAN URL so phones scan the laptop IP, not localhost ──
  useEffect(() => {
    let cancelled = false
    const loadTransport = async () => {
      const info = showQrOverlay ? await refreshTransportInfo() : await detectTransport()
      if (cancelled) return
      setJoinBaseUrl(info.joinBaseUrl)
      setIsLocalMode(info.mode === 'local')
    }
    void loadTransport()
    return () => { cancelled = true }
  }, [showQrOverlay])

  // ── Transparent background for OBS overlay ──────────────────────────────
  useEffect(() => {
    const els = [document.documentElement, document.body, document.getElementById('root')]
    const prev = els.map(el => el?.style.background ?? '')
    els.forEach(el => { if (el) el.style.background = 'transparent' })
    return () => {
      els.forEach((el, i) => { if (el) el.style.background = prev[i] })
    }
  }, [])

  // Load and render only when the song or density changes. Slide changes are RAM lookups.
  const ensurePresentation = async (songId: number, density: 4 | 2 | 1 = 1, requestId?: number) => {
    setDiagnostic(previous => ({
      ...previous,
      requestedSongId: songId,
      status: 'LOADING',
    }))
    const cached = presentationRef.current
    if (cached?.songId === songId && cached.density === density) {
      setDiagnostic(previous => ({
        ...previous,
        loadedSongId: cached.songId,
        status: 'READY',
        songMatch: previous.controllerSongId === null || previous.controllerSongId === cached.songId,
      }))
      return cached.presentation
    }

    const currentRequestId = requestId ?? ++displayRequestRef.current
    const localSong = await db.songs.get(songId)
    setDiagnostic(previous => ({ ...previous, indexedDb: localSong ? 'FOUND' : 'MISSING' }))
    try {
      const song = await getSongById(songId)
      if (requestId && currentRequestId !== displayRequestRef.current) return null
      if (!song?.display) {
        setDiagnostic(previous => ({ ...previous, status: 'EMPTY', loadedSongId: null, loadedSongTitle: null }))
        return null
      }

      const presentation = PresentationRenderer.render(song.display, density)
      presentationRef.current = { songId, density, presentation }
      setDiagnostic(previous => ({
        ...previous,
        requestedSongTitle: previous.requestedSongId === songId ? song.title : previous.requestedSongTitle,
        loadedSongId: songId,
        loadedSongTitle: song.title,
        status: 'READY',
        songMatch: previous.controllerSongId === null || previous.controllerSongId === songId,
      }))
      return presentation
    } catch (error) {
      setDiagnostic(previous => ({ ...previous, status: 'ERROR' }))
      throw error
    }
  }

  const commandSequenceRef = useRef(0)

  const showSlide = (presentation: ReturnType<typeof PresentationRenderer.render>, sectionIndex: number, slideIndex: number, source: DisplaySource) => {
    const section = presentation.sections[sectionIndex]
    const slide = section?.slides[slideIndex]
    if (!section || !slide) {
      setDiagnostic(previous => ({
        ...previous,
        sectionIndex,
        slideIndex,
        requestedSlideExists: false,
        slideExists: false,
        displayed: 'INVALID',
      }))
      prevSlideKey.current = ''
      hasVisibleSlideRef.current = false
      setCurrentSlide(null)
      return
    }

    const key = `${presentationRef.current?.songId}-${sectionIndex}-${slideIndex}`
    const prevKeyAtCheck = prevSlideKey.current
    console.log('[ViewPage] showSlide CHECK:', source, { key, prevKeyAtCheck, willSkip: key === prevKeyAtCheck && hasVisibleSlideRef.current })
    if (key === prevSlideKey.current && hasVisibleSlideRef.current) {
      console.log('[ViewPage] showSlide SKIPPED:', source, { key })
      return
    }
    prevSlideKey.current = key
    hasVisibleSlideRef.current = true
    const now = Date.now()
    console.log('[ViewPage] showSlide EXEC:', source, { songId: presentationRef.current?.songId, sectionIndex, slideIndex, key })
    setDiagnostic(previous => ({
      ...previous,
      sectionIndex,
      slideIndex,
      requestedSlideExists: true,
      slideExists: true,
      displayed: 'VISIBLE',
      lastDisplaySource: source,
      lastDisplayTime: now,
    }))
    setCurrentSlide({ lines: slide.lines.map(line => line.text), sectionTitle: section.title })
  }

  const handleRealtimeCommand = async (command: PresentationCommand) => {
    setShowQrOverlay(false)
    setConnectionStatus('connected')

    if (command.type === 'CLEAR_SONG') {
      commandSequenceRef.current += 1
      loadRequestRef.current += 1
      presentationRef.current = null
      prevSlideKey.current = ''
      hasVisibleSlideRef.current = false
      setCurrentSlide(null)
      setDiagnostic(previous => ({ ...previous, requestedSongId: null, requestedSongTitle: null, loadedSongId: null, loadedSongTitle: null, status: 'EMPTY', displayed: 'BLANK' }))
      return
    }

    if (command.type === 'SET_LIVE') {
      if (!command.live) {
        commandSequenceRef.current += 1
        prevSlideKey.current = '' // Reset so the same slide can immediately be re-shown
        hasVisibleSlideRef.current = false
        setCurrentSlide(null)
        setDiagnostic(previous => ({ ...previous, status: previous.loadedSongId ? 'READY' : 'EMPTY', displayed: 'BLANK' }))
      }
      return
    }

    if (command.type === 'LOAD_SONG') {
      loadRequestRef.current += 1
      presentationRef.current = null
      prevSlideKey.current = ''
      setDiagnostic(previous => ({ ...previous, requestedSongId: command.songId, requestedSlideExists: null, slideExists: null }))
      await ensurePresentation(command.songId, 1) // Only prepare, don't show
      return
    }

    if (command.type === 'SHOW_CUSTOM_SLIDE') {
      commandSequenceRef.current += 1
      prevSlideKey.current = `custom-${command.songId}-${command.lines.join('|')}`
      hasVisibleSlideRef.current = true
      setDiagnostic(previous => ({
        ...previous,
        requestedSongId: command.songId,
        loadedSongId: command.songId,
        status: 'READY',
        displayed: 'VISIBLE',
        lastDisplaySource: 'SHOW_SLIDE',
        lastDisplayTime: Date.now(),
      }))
      setCurrentSlide({ lines: command.lines, sectionTitle: command.sectionTitle })
      return
    }

    // SHOW_SLIDE — primary display command
    const thisCommandId = ++commandSequenceRef.current
    const presentation = await ensurePresentation(command.songId, 1)
    // If a newer command (like hide/blank or another slide) arrived while loading, cancel this one
    if (commandSequenceRef.current !== thisCommandId) return
    if (!presentation) return

    setDiagnostic(previous => ({
      ...previous,
      requestedSongId: command.songId,
      sectionIndex: command.sectionIndex,
      slideIndex: command.slideIndex,
      requestedSlideExists: Boolean(presentation.sections[command.sectionIndex]?.slides[command.slideIndex]),
      songMatch: previous.loadedSongId === command.songId,
    }))

    showSlide(presentation, command.sectionIndex, command.slideIndex, 'SHOW_SLIDE')
  }

  // ── Auto-dismiss QR overlay when a mobile controller connects ─────────────
  useEffect(() => {
    if (!showQrOverlay || !activeRoomId) return

    let cancelled = false
    let unsubParticipants: (() => void) | null = null
    let unsubBroadcast: (() => void) | null = null
    let interval: ReturnType<typeof setInterval> | null = null
    const myDeviceId = getDeviceId()

    const checkForController = (participants: { device_type: string; device_id: string }[]) => {
      const hasOtherController = participants.some(
        (p) => p.device_type === 'controller' && p.device_id !== myDeviceId
      )
      if (hasOtherController) {
        setShowQrOverlay(false)
      }
    }

    const setup = async () => {
      await detectTransport()
      if (cancelled) return

      void getRoomParticipants(activeRoomId).then(checkForController)

      unsubParticipants = subscribeToRoomParticipants(activeRoomId, (participant) => {
        if (participant.device_type === 'controller' && participant.device_id !== myDeviceId) {
          setShowQrOverlay(false)
        }
      })

      unsubBroadcast = presentationRealtime.onControllerConnected(() => {
        setShowQrOverlay(false)
      })

      interval = setInterval(() => {
        void getRoomParticipants(activeRoomId).then(checkForController)
      }, 2000)
    }

    void setup()

    return () => {
      cancelled = true
      unsubParticipants?.()
      unsubBroadcast?.()
      if (interval) clearInterval(interval)
    }
  }, [showQrOverlay, activeRoomId])

  // ── Connection setup ──────────────────────────────────────────────────────
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const roomParam = params.get('room')
    const savedRoom = getCurrentRoom()
    const roomParamMatchesSaved = Boolean(
      roomParam &&
      savedRoom.password &&
      roomParam.toUpperCase() === savedRoom.password.toUpperCase()
    )

    // Priority 1: if this device created the room (and no different ?room= was passed), stay owner
    if (savedRoom.roomId && savedRoom.isOwner && (!roomParam || roomParamMatchesSaved)) {
      setActiveRoomId(savedRoom.roomId)
      presentationRealtime.connect(savedRoom.roomId)
      presentationRealtime.subscribe(handleRealtimeCommand)
      presentationRealtime.requestSync()
      setConnectionStatus('connected')
    }
    // Priority 2: ?room=PASSWORD — auto-join silently (OBS / fresh Start.bat / direct link)
    else if (roomParam && !joinedRef.current) {
      joinedRef.current = true
      setConnectionStatus('connecting')
      joinRoom(roomParam.toUpperCase()).then((room) => {
        if (room) {
          setActiveRoomId(room.id)
          presentationRealtime.connect(room.id)
          presentationRealtime.subscribe(handleRealtimeCommand)
          presentationRealtime.requestSync()
          setConnectionStatus('connected')
        } else {
          setConnectionStatus('error')
        }
      })
    } else {
      // Priority 3: Already in a room via localStorage as a viewer
      const { roomId, isOwner } = savedRoom
      if (roomId && !isOwner) {
        setActiveRoomId(roomId)
        presentationRealtime.connect(roomId)
        presentationRealtime.subscribe(handleRealtimeCommand)
        presentationRealtime.requestSync()
        setConnectionStatus('connected')
      } else {
        // Priority 4: BroadcastChannel — same-device tabs (works completely offline)
        setConnectionStatus('broadcast')
      }
    }

    const useBroadcastChannel = !roomParam && !savedRoom.roomId
    const bc = useBroadcastChannel ? new BroadcastChannel('song-viewer') : null
    if (bc) {
      const localDeviceId = getDeviceId()
      bc.onmessage = (event) => {
        const message = event.data
        if (message?.type === 'SELECT_BLOCK' && message.blockId === 'dynamic') {
          // Fixed: previously compared senderDeviceId against room ownerDeviceId (always null offline!)
          if (message.senderDeviceId && message.senderDeviceId !== localDeviceId) return
          setConnectionStatus('broadcast')
          if (message.lines?.length > 0) {
            const contentKey = `bc-${message.title ?? ''}-${message.lines.join('|')}`
            if (contentKey === prevSlideKey.current && hasVisibleSlideRef.current) return
            prevSlideKey.current = contentKey
            hasVisibleSlideRef.current = true
            setDiagnostic(previous => ({
              ...previous,
              sectionIndex: 0,
              slideIndex: 0,
              requestedSlideExists: true,
              slideExists: true,
              displayed: 'VISIBLE',
              lastDisplaySource: 'BROADCAST_CHANNEL',
              lastDisplayTime: Date.now(),
            }))
            setCurrentSlide({ lines: message.lines, sectionTitle: message.title ?? '' })
          } else {
            prevSlideKey.current = ''
            hasVisibleSlideRef.current = false
            setCurrentSlide(null)
            setDiagnostic(previous => ({ ...previous, displayed: 'BLANK', lastDisplaySource: 'BROADCAST_CHANNEL' as DisplaySource, lastDisplayTime: Date.now() }))
          }
        }
      }
    }

    return () => {
      bc?.close()
      presentationRealtime.disconnect()
    }
  }, [])

  // ── Status dot ───────────────────────────────────────────────────────────
  const statusDot = {
    connected: 'bg-green-400 animate-pulse',
    broadcast: 'bg-blue-400',
    error:     'bg-red-400',
    connecting:'bg-yellow-400 animate-pulse',
  }[connectionStatus]

  const statusLabel = { connected: 'ROOM', broadcast: 'LOCAL', error: 'ERR', connecting: '...' }[connectionStatus]
  const songMatch = diagnostic.songMatch === null ? 'UNKNOWN' : diagnostic.songMatch ? 'PASS' : 'FAIL'
  const slideExists = diagnostic.slideExists === null ? 'UNKNOWN' : diagnostic.slideExists ? 'PASS' : 'FAIL'
  const mismatches = [
    diagnostic.controllerSongId !== null && diagnostic.loadedSongId !== null && diagnostic.controllerSongId !== diagnostic.loadedSongId
      ? `Controller song ${diagnostic.controllerSongId} != loaded song ${diagnostic.loadedSongId}`
      : null,
    diagnostic.requestedSongId !== null && diagnostic.loadedSongId !== null && diagnostic.requestedSongId !== diagnostic.loadedSongId
      ? `Requested song ${diagnostic.requestedSongId} != loaded song ${diagnostic.loadedSongId}`
      : null,
    diagnostic.requestedSlideExists === false ? 'Requested section/slide does not exist locally' : null,
    diagnostic.displayed === 'INVALID' ? 'Requested slide is invalid' : null,
    diagnostic.status === 'READY' && diagnostic.requestedSongId !== null && diagnostic.displayed === 'BLANK'
      ? 'Song is ready but nothing is displayed'
      : null,
  ].filter((message): message is string => Boolean(message))
  const mismatchKey = mismatches.join('|')

  useEffect(() => {
    if (mismatches.length > 0) console.warn('[PresentationSyncDiagnostic]', mismatches)
  }, [mismatchKey])

  const isProjectorMode = connectionStatus === 'broadcast'
  const stageScale = Math.min(viewport.w / PROJECTOR_STAGE.width, viewport.h / PROJECTOR_STAGE.height)

  const handleToggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    } else {
      void document.documentElement.requestFullscreen().catch(() => {})
    }
  }

  return (
    <div
      onDoubleClick={handleToggleFullscreen}
      className={`flex h-screen w-screen flex-col items-center overflow-hidden select-none ${
        isProjectorMode ? 'bg-black justify-center' : 'bg-transparent justify-end pb-[6vh]'
      }`}
    >

      {/* Invisible corner hotspot to exit presentation view (works in both Create Room & Create QR) */}
      <button
        onClick={() => navigate('/?home=1')}
        aria-label="Back to home"
        className="absolute top-0 right-0 z-10 h-[250px] w-[250px] cursor-pointer bg-transparent"
      >
        <svg className="hidden" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>

      {currentSlide && (
        isProjectorMode ? (
          <div
            className="flex shrink-0 items-center justify-center overflow-hidden"
            style={{
              width: `${PROJECTOR_STAGE.width}px`,
              height: `${PROJECTOR_STAGE.height}px`,
              padding: `${PROJECTOR_STAGE.paddingY}px ${PROJECTOR_STAGE.paddingX}px`,
              transform: `scale(${stageScale})`,
              transformOrigin: 'center center',
            }}
          >
            <div
              key={currentSlide.lines.join('|')}
              className="w-full text-center animate-[fadeIn_0.3s_ease-out]"
            >
              <div className="flex flex-col" style={{ gap: `${PROJECTOR_STAGE.gap}px` }}>
                {currentSlide.lines.map((line, index) => (
                  <div
                    key={index}
                    className="presentation-lyrics font-semibold text-white"
                    style={{
                      fontSize: `${PROJECTOR_STAGE.fontSize}px`,
                      lineHeight: PROJECTOR_STAGE.lineHeight,
                      textShadow: `
                        0 1px 3px rgba(0,0,0,1),
                        0 3px 8px rgba(0,0,0,0.95),
                        0 8px 24px rgba(0,0,0,0.85),
                        0 0 40px rgba(0,0,0,0.70)
                      `,
                    }}
                  >
                    {line}
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div
            key={currentSlide.lines.join('|')}
            className="text-center max-w-6xl px-12 animate-[fadeIn_0.3s_ease-out]"
          >
            <div className="flex flex-col gap-4">
              {currentSlide.lines.map((line, index) => (
                <div
                  key={index}
                  className="presentation-lyrics text-[60px] font-semibold leading-snug text-white"
                  style={{
                    // Layered shadow keeps white lyrics readable over bright backgrounds.
                    textShadow: `
                      0 1px 3px rgba(0,0,0,1),
                      0 3px 8px rgba(0,0,0,0.95),
                      0 8px 24px rgba(0,0,0,0.85),
                      0 0 40px rgba(0,0,0,0.70)
                    `,
                  }}
                >
                  {line}
                </div>
              ))}
            </div>
          </div>
        )
      )}

      {/* Tiny connection indicator */}
      <div className="absolute top-3 left-3 flex items-center gap-1.5 opacity-20 hover:opacity-70 transition-opacity">
        <span className={`w-1.5 h-1.5 rounded-full ${statusDot}`} />
        <span className="text-[10px] text-white font-mono">{statusLabel}</span>
      </div>

      {/* Pair Mobile Controller QR Modal */}
      {showQrOverlay && activePassword && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm transition-all duration-300 animate-[fadeIn_0.25s_ease-out]">
          <div className="relative flex flex-col items-center bg-[#16161a] border border-zinc-700/80 shadow-2xl rounded-2xl p-6 sm:p-8 max-w-sm w-full mx-4 text-center">
            {/* Close / Dismiss button */}
            <button
              onClick={() => setShowQrOverlay(false)}
              className="absolute top-3.5 right-3.5 p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded-lg transition-colors cursor-pointer"
              title="Dismiss QR Code"
              aria-label="Close QR overlay"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>

            {/* Badge */}
            <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-indigo-950/70 border border-indigo-700/60 rounded-full text-indigo-300 text-xs font-medium mb-3">
              <span className="w-2 h-2 rounded-full bg-indigo-400 animate-pulse"></span>
              Pair Mobile Controller
            </div>

            {/* Header */}
            <h3 className="text-xl font-bold text-white mb-1">
              Scan to Control
            </h3>
            <p className="text-xs text-zinc-400 mb-4 leading-relaxed">
              {isLocalMode
                ? 'Connect phone to the same mixer Wi-Fi and scan with your Camera app'
                : 'Scan with your phone to control lyrics live'}
            </p>

            {/* QR Code SVG */}
            <div className="bg-white p-3.5 rounded-xl shadow-lg mb-4">
              <QRCodeSVG
                value={qrJoinUrl}
                size={180}
                level="M"
                includeMargin={false}
              />
            </div>

            {isLocalMode && (
              <div className="bg-emerald-950/40 border border-emerald-800/60 rounded-lg px-3 py-1.5 mb-3 w-full text-[11px] font-mono text-emerald-300 break-all">
                {qrJoinUrl}
              </div>
            )}

            {/* Room Password */}
            <div className="bg-[#0f0f12] border border-zinc-800 rounded-lg px-4 py-2.5 mb-3 w-full flex items-center justify-between">
              <span className="text-xs text-zinc-400">Room Code:</span>
              <span className="font-mono text-base font-bold text-indigo-400 tracking-widest">
                {activePassword}
              </span>
            </div>

            {/* Live connection status */}
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <div className="w-2 h-2 border-2 border-zinc-500 border-t-indigo-400 rounded-full animate-spin"></div>
              <span>Waiting for mobile to connect...</span>
            </div>

            <button
              onClick={() => setShowQrOverlay(false)}
              className="mt-4 text-xs text-zinc-500 hover:text-zinc-300 underline underline-offset-4 transition-colors cursor-pointer"
            >
              Skip and open presentation now
            </button>
          </div>
        </div>
      )}

      <style>{`
        @keyframes fadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
      `}</style>

    </div>
  )
}

export default ViewPage
