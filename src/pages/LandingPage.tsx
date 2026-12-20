import { lazy, Suspense, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  createRoom,
  endRoom,
  getCurrentRoom,
  joinRoom,
  leaveRoom,
  verifyActiveRoom,
} from '../services/RoomService'
import { presentationRealtime } from '../services/PresentationRealtimeService'
import { detectTransport, type ServerInfo } from '../services/TransportService'
import { useStore } from '../store/useStore'

const QrScanner = lazy(() => import('../components/QrScanner'))

interface ActiveRoomBanner {
  roomId: string
  password: string
  isOwner: boolean
  deviceType: string | null
}

function LandingPage() {
  const navigate = useNavigate()
  const [copied, setCopied] = useState<string | null>(null)
  const [isCreatingQrRoom, setIsCreatingQrRoom] = useState(false)
  const [isScannerOpen, setIsScannerOpen] = useState(false)
  const [roomError, setRoomError] = useState<string | null>(null)
  const [roomCodeInput, setRoomCodeInput] = useState('')
  const [isJoiningCode, setIsJoiningCode] = useState(false)
  const [isCheckingSession, setIsCheckingSession] = useState(() => {
    const { roomId, password } = getCurrentRoom()
    const isHomeStay = new URLSearchParams(window.location.search).get('home') === '1'
    return Boolean(roomId && password && !isHomeStay)
  })
  const [activeRoom, setActiveRoom] = useState<ActiveRoomBanner | null>(null)
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null)

  useEffect(() => {
    let cancelled = false
    const checkSavedRoom = async () => {
      const info = await detectTransport()
      if (!cancelled) setServerInfo(info)

      const current = getCurrentRoom()
      if (!current.roomId || !current.password) {
        setIsCheckingSession(false)
        return
      }

      const isActive = await verifyActiveRoom()
      if (cancelled) return

      if (!isActive) {
        setActiveRoom(null)
        setIsCheckingSession(false)
        return
      }

      const isHomeStay = new URLSearchParams(window.location.search).get('home') === '1'
      if (isHomeStay) {
        setActiveRoom({
          roomId: current.roomId,
          password: current.password,
          isOwner: current.isOwner,
          deviceType: current.deviceType,
        })
        setIsCheckingSession(false)
        return
      }

      if (current.isOwner || current.deviceType === 'viewer') {
        navigate('/view', { replace: true })
        return
      }

      if (current.deviceType === 'controller') {
        presentationRealtime.connect(current.roomId)
        void presentationRealtime.broadcastControllerConnected('controller')
        const target = useStore.getState().currentSongId !== null ? '/presenter' : '/controller'
        navigate(target, { replace: true })
        return
      }

      setIsCheckingSession(false)
    }

    void checkSavedRoom()
    return () => { cancelled = true }
  }, [navigate])

  const base = window.location.origin
  const controllerUrl = `${base}/controller`
  const viewUrl = `${base}/view`

  const handleCopy = (url: string, type: string) => {
    navigator.clipboard.writeText(url)
    setCopied(type)
    setTimeout(() => setCopied(null), 2000)
  }

  const handleCreateQrRoom = async () => {
    setIsCreatingQrRoom(true)
    setRoomError(null)

    const result = await createRoom()

    if (result) {
      navigate(`/view?room=${result.password}&qr=1`)
    } else {
      setRoomError('Failed to create room. Please try again.')
    }

    setIsCreatingQrRoom(false)
  }

  const handleQrScan = (value: string) => {
    setIsScannerOpen(false)

    try {
      const scannedUrl = new URL(value)
      const match = scannedUrl.pathname.match(/^\/join\/([a-z0-9-]+)\/?$/i)
      if (!match) throw new Error('Invalid room QR code')

      const role = scannedUrl.searchParams.get('role') === 'viewer' ? 'viewer' : 'controller'
      navigate(`/join/${encodeURIComponent(match[1])}?role=${role}`)
    } catch {
      setRoomError('Invalid room QR code. Scan a room QR code to connect.')
    }
  }

  const handleJoinWithCode = async (role: 'controller' | 'viewer') => {
    const code = roomCodeInput.trim().toUpperCase()
    if (!code) {
      setRoomError('Enter a room code to join.')
      return
    }
    setIsJoiningCode(true)
    setRoomError(null)
    const room = await joinRoom(code, role)
    setIsJoiningCode(false)
    if (!room) {
      setRoomError('Room not found or inactive.')
      return
    }
    if (role === 'controller') {
      presentationRealtime.connect(room.id)
      await presentationRealtime.broadcastControllerConnected('controller')
      navigate('/controller')
    } else {
      navigate('/view')
    }
  }

  const handleResumeRoom = () => {
    if (!activeRoom) return
    if (activeRoom.isOwner || activeRoom.deviceType === 'viewer') {
      navigate('/view')
    } else {
      presentationRealtime.connect(activeRoom.roomId)
      void presentationRealtime.broadcastControllerConnected('controller')
      const target = useStore.getState().currentSongId !== null ? '/presenter' : '/controller'
      navigate(target)
    }
  }

  const handleLeaveOrEndActiveRoom = async () => {
    if (!activeRoom) return
    if (activeRoom.isOwner) {
      await endRoom(activeRoom.roomId)
    } else {
      await leaveRoom()
    }
    setActiveRoom(null)
  }

  if (isCheckingSession) {
    return (
      <div className="flex justify-center items-center h-screen bg-black">
        <div className="flex flex-col items-center gap-3 text-zinc-400 text-sm">
          <div className="w-8 h-8 border-2 border-zinc-700 border-t-indigo-500 rounded-full animate-spin" />
          <span>Reconnecting to room...</span>
        </div>
      </div>
    )
  }

  return (
    <div className="flex justify-center h-screen bg-black">
      <div className="flex flex-col w-full max-w-md md:max-w-4xl lg:max-w-6xl min-h-screen bg-[#121214] overflow-y-auto md:border-x md:border-zinc-850">
        
        {/* Header */}
        <div className="flex-1 flex flex-col items-center justify-start px-6 py-12">
          <h1 className="text-3xl font-semibold text-zinc-100 mb-2">
            Worship Runtime
          </h1>
          <p className="text-sm text-zinc-500 mb-4">
            Presentation Controller System
          </p>

          {serverInfo?.mode === 'local' && (
            <div className="mb-8 inline-flex flex-wrap items-center justify-center gap-2 rounded-full border border-emerald-800/70 bg-emerald-950/40 px-3.5 py-1.5 text-xs text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              <span>Offline Local Mode</span>
              <span className="font-mono text-emerald-400/90">{serverInfo.joinBaseUrl}</span>
              {serverInfo.defaultRoomCode && (
                <button
                  onClick={() => navigate(`/view?room=${serverInfo.defaultRoomCode}&qr=1`)}
                  className="ml-1 rounded bg-emerald-700/70 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-600 transition-colors cursor-pointer"
                >
                  Open QR ({serverInfo.defaultRoomCode})
                </button>
              )}
            </div>
          )}
          {serverInfo?.mode !== 'local' && <div className="mb-8" />}

          {/* Active Room Resume Banner */}
          {activeRoom && (
            <div className="w-full mb-6 bg-indigo-950/40 border border-indigo-700/60 rounded-xl p-4">
              <div className="flex items-center justify-between gap-3 mb-3">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
                  <span className="text-sm font-semibold text-zinc-100">
                    Active Room <span className="font-mono text-indigo-300 tracking-wider">{activeRoom.password}</span>
                  </span>
                </div>
                <span className="text-[11px] uppercase tracking-wider text-indigo-300 font-medium">
                  {activeRoom.isOwner || activeRoom.deviceType === 'viewer' ? 'Presentation' : 'Controller'}
                </span>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={handleResumeRoom}
                  className="flex-1 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-sm font-semibold transition-colors"
                >
                  Resume Room
                </button>
                <button
                  onClick={handleLeaveOrEndActiveRoom}
                  className="px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-lg text-sm font-medium transition-colors"
                >
                  {activeRoom.isOwner ? 'End Room' : 'Leave'}
                </button>
              </div>
            </div>
          )}

          {/* Presentation Room */}
          <div className="w-full mb-6">
            <h2 className="text-lg font-medium text-zinc-200 mb-3">
              Presentation Room
            </h2>
            <div className="bg-[#1a1a1e] rounded-xl p-4 border border-zinc-800/80 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <button
                  onClick={handleCreateQrRoom}
                  disabled={isCreatingQrRoom || isJoiningCode}
                  className="min-h-12 rounded-lg bg-indigo-600 px-3 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-950/40 transition-colors hover:bg-indigo-500 disabled:bg-zinc-800 disabled:text-zinc-500"
                >
                  {isCreatingQrRoom ? 'Creating...' : 'Create QR'}
                </button>
                <button
                  onClick={() => {
                    setRoomError(null)
                    setIsScannerOpen(true)
                  }}
                  disabled={isCreatingQrRoom || isJoiningCode}
                  className="flex min-h-12 items-center justify-center gap-2 rounded-lg bg-zinc-700 px-3 py-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-zinc-600 disabled:bg-zinc-800 disabled:text-zinc-500"
                >
                  <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2" />
                    <path d="M8 8h3v3H8zM15 8h1M8 15h1M14 14h3v3h-3z" />
                  </svg>
                  Scan QR
                </button>
              </div>

              {/* Manual Room Code Join */}
              <div className="pt-2 border-t border-zinc-800/80 flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={roomCodeInput}
                  onChange={(e) => setRoomCodeInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => { if (e.key === 'Enter') void handleJoinWithCode('controller') }}
                  placeholder="Enter room code (e.g. A1B2C3)"
                  className="flex-1 px-3 py-2 bg-[#121214] border border-zinc-800 rounded-lg text-sm font-mono uppercase tracking-widest text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-600"
                />
                <div className="flex gap-2">
                  <button
                    onClick={() => void handleJoinWithCode('controller')}
                    disabled={isJoiningCode || !roomCodeInput.trim()}
                    className="flex-1 sm:flex-none px-4 py-2 bg-zinc-700 hover:bg-zinc-600 disabled:bg-zinc-800 disabled:text-zinc-600 text-zinc-100 rounded-lg text-xs font-semibold transition-colors"
                  >
                    {isJoiningCode ? '...' : 'Join Controller'}
                  </button>
                  <button
                    onClick={() => void handleJoinWithCode('viewer')}
                    disabled={isJoiningCode || !roomCodeInput.trim()}
                    className="flex-1 sm:flex-none px-4 py-2 bg-zinc-800 hover:bg-zinc-700 disabled:bg-zinc-900 disabled:text-zinc-600 text-zinc-200 rounded-lg text-xs font-semibold transition-colors"
                  >
                    Join View
                  </button>
                </div>
              </div>

              {roomError && (
                <p className="text-xs text-red-400 text-center pt-1">{roomError}</p>
              )}
            </div>
          </div>

          {/* Controller Section */}
          <div className="w-full mb-6">
            <h2 className="text-lg font-medium text-zinc-200 mb-3">
              Controller (Dock)
            </h2>
            <div className="bg-[#1a1a1e] rounded-xl p-4 border border-zinc-800/80">
              <div className="flex gap-3">
                <button
                  onClick={() => navigate('/controller')}
                  className="flex-1 px-4 py-2.5 bg-zinc-700 hover:bg-zinc-600 text-zinc-100 rounded-lg text-sm font-medium transition-colors"
                >
                  Open
                </button>
                <button
                  onClick={() => handleCopy(controllerUrl, 'controller')}
                  className="flex-1 px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-sm font-medium transition-colors"
                >
                  {copied === 'controller' ? 'Copied!' : 'Copy Link'}
                </button>
              </div>
            </div>
          </div>

          {/* Presentation View Section */}
          <div className="w-full mb-8">
            <h2 className="text-lg font-medium text-zinc-200 mb-3">
              Presentation View
            </h2>
            <div className="bg-[#1a1a1e] rounded-xl p-4 border border-zinc-800/80">
              <code className="block text-xs text-zinc-400 mb-4 break-all text-center">
                {viewUrl}
              </code>
              <div className="flex gap-3">
                <button
                  onClick={() => navigate('/view')}
                  className="flex-1 px-4 py-2.5 bg-zinc-700 hover:bg-zinc-600 text-zinc-100 rounded-lg text-sm font-medium transition-colors"
                >
                  Open
                </button>
                <button
                  onClick={() => handleCopy(viewUrl, 'view')}
                  className="flex-1 px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-sm font-medium transition-colors"
                >
                  {copied === 'view' ? 'Copied!' : 'Copy Link'}
                </button>
              </div>
            </div>
          </div>

          {/* Offline PC Kit Download (only shown on live cloud site) */}
          {serverInfo?.mode !== 'local' && (
            <div className="w-full mb-8">
              <h2 className="text-lg font-medium text-zinc-200 mb-3">
                Offline / No-Internet Kit
              </h2>
              <div className="bg-[#1a1a1e] rounded-xl p-4 border border-zinc-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-zinc-200">
                    Windows Offline PC Kit (Mixer Wi-Fi)
                  </p>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Unzip on laptop and double-click Start.bat — control from phone with no internet.
                  </p>
                </div>
                <a
                  href="/downloads/WorshipRuntime-Offline.zip"
                  download="WorshipRuntime-Offline.zip"
                  className="shrink-0 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-sm font-semibold text-center transition-colors"
                >
                  Download ZIP
                </a>
              </div>
            </div>
          )}

        </div>
      </div>
      {isScannerOpen && (
        <Suspense fallback={null}>
          <QrScanner
            onScan={handleQrScan}
            onClose={() => setIsScannerOpen(false)}
          />
        </Suspense>
      )}
    </div>

  )
}

export default LandingPage
