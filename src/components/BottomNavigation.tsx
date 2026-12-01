import { useLocation, useNavigate } from 'react-router-dom'
import { getCurrentRoom } from '../services/RoomService'

function BottomNavigation() {
  const location = useLocation()
  const navigate = useNavigate()
  const hasActiveRoom = Boolean(getCurrentRoom().roomId)

  const isActive = (path: string) =>
    path === '/songs' ? location.pathname === '/songs' || location.pathname === '/'
    : location.pathname === path

  return (
    <div className="sticky bottom-0 z-20 flex shrink-0 border-t border-zinc-800 bg-[#121214] pb-[env(safe-area-inset-bottom)]">
      {/* Songs Tab */}
      <button
        onClick={() => navigate('/songs')}
        className={`flex-1 py-4 text-center text-sm font-semibold tracking-wide transition-all ${
          isActive('/songs')
            ? 'text-white bg-[#1a1a1e]'
            : 'text-zinc-500 hover:text-zinc-300'
        }`}
      >
        Songs
      </button>

      {/* Divider */}
      <div className="w-px bg-zinc-800" />

      {/* Setlist Tab */}
      <button
        onClick={() => navigate('/setlist')}
        className={`flex-1 py-4 text-center text-sm font-semibold tracking-wide transition-all ${
          isActive('/setlist')
            ? 'text-white bg-[#1a1a1e]'
            : 'text-zinc-500 hover:text-zinc-300'
        }`}
      >
        Setlist
      </button>

      {/* Divider */}
      <div className="w-px bg-zinc-800" />

      {/* Personal Tab */}
      <button
        onClick={() => navigate('/personal')}
        className={`flex-1 py-4 text-center text-sm font-semibold tracking-wide transition-all ${
          isActive('/personal')
            ? 'text-white bg-[#1a1a1e]'
            : 'text-zinc-500 hover:text-zinc-300'
        }`}
      >
        Personal
      </button>

      {/* Room Info Tab (shown when connected to a room) */}
      {hasActiveRoom && (
        <>
          <div className="w-px bg-zinc-800" />
          <button
            onClick={() => navigate('/room-info')}
            title="Room Info"
            className={`flex-1 py-4 text-center text-sm font-semibold tracking-wide transition-all ${
              isActive('/room-info')
                ? 'text-white bg-[#1a1a1e]'
                : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            Room
          </button>
        </>
      )}
    </div>
  )
}

export default BottomNavigation
