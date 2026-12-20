import { useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import LandingPage from './pages/LandingPage'
import JoinPage from './pages/JoinPage'
import SongListPage from './pages/SongListPage'
import SetlistPage from './pages/SetlistPage'
import SongPresenterPage from './pages/SongPresenterPage'
import ViewPage from './pages/ViewPage'
import RoomInfoPage from './pages/RoomInfoPage'
import PersonalSongsPage from './pages/PersonalSongsPage'
import { wakeUpSync } from './services/DataService'
import { getCurrentRoom, verifyActiveRoom } from './services/RoomService'
import { presentationRealtime } from './services/PresentationRealtimeService'
import { useStore } from './store/useStore'
import { detectTransport } from './services/TransportService'

function App() {
  useEffect(() => {
    void detectTransport()
    void wakeUpSync()

    const handleOnline = () => {
      void wakeUpSync('online-event')
    }
    window.addEventListener('online', handleOnline)

    // Reconnect active controller session & respond to presentation sync requests
    let unsubSync: (() => void) | null = null
    const initControllerRoom = async () => {
      const { roomId, isOwner, deviceType } = getCurrentRoom()
      if (!roomId || isOwner || deviceType !== 'controller') return

      const isActive = await verifyActiveRoom()
      if (!isActive) return

      presentationRealtime.connect(roomId)
      unsubSync = presentationRealtime.onRequestSync(() => {
        const { isLiveActive, liveSongId, liveSectionIndex, liveSlideIndex, liveCustomSlide } = useStore.getState()
        if (isLiveActive && liveSongId !== null) {
          if (liveCustomSlide) {
            void presentationRealtime.send({
              type: 'SHOW_CUSTOM_SLIDE',
              songId: liveSongId,
              sectionTitle: liveCustomSlide.sectionTitle,
              lines: liveCustomSlide.lines,
            })
          } else {
            void presentationRealtime.send({
              type: 'SHOW_SLIDE',
              songId: liveSongId,
              sectionIndex: liveSectionIndex,
              slideIndex: liveSlideIndex,
            })
          }
        }
      })
    }
    void initControllerRoom()

    return () => {
      window.removeEventListener('online', handleOnline)
      unsubSync?.()
    }
  }, [])

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/join/:password" element={<JoinPage />} />
        <Route path="/controller" element={<SongListPage />} />
        <Route path="/songs" element={<Navigate to="/controller" replace />} />
        <Route path="/setlist" element={<SetlistPage />} />
        <Route path="/personal" element={<PersonalSongsPage />} />
        <Route path="/presenter" element={<SongPresenterPage />} />
        <Route path="/view" element={<ViewPage />} />
        <Route path="/room-info" element={<RoomInfoPage />} />
      </Routes>
    </BrowserRouter>
  )
}

export default App
