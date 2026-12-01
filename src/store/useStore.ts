import { create } from 'zustand'
import type { SetlistItem } from '../db/Database'
import { getCurrentRoom } from '../services/RoomService'
import { presentationRealtime } from '../services/PresentationRealtimeService'

// BroadcastChannel for cross-tab synchronization
const channel = new BroadcastChannel('worship-runtime-state')
let isBroadcasting = false // Prevent infinite loops

function sendRealtimeCommand(command: Parameters<typeof presentationRealtime.send>[0]) {
  const { roomId } = getCurrentRoom()
  if (!roomId) return
  presentationRealtime.connect(roomId)
  void presentationRealtime.send(command)
}

function isRoomActive() {
  return Boolean(getCurrentRoom().roomId)
}

const PRESENTER_STATE_KEY = 'worship_runtime_presenter_state'

interface CustomSlidePayload {
  sectionTitle: string
  lines: string[]
}

interface PersistedPresenterState {
  currentSongId: number | null
  currentSectionIndex: number
  currentSlideIndex: number
  presentationDensity: 4 | 2 | 1
  liveSongId: number | null
  liveSectionIndex: number
  liveSlideIndex: number
  liveCustomSlide: CustomSlidePayload | null
  isLiveActive: boolean
}

function loadPresenterState(): Partial<PersistedPresenterState> {
  try {
    const raw = localStorage.getItem(PRESENTER_STATE_KEY)
    if (!raw) return {}
    return JSON.parse(raw) as Partial<PersistedPresenterState>
  } catch {
    return {}
  }
}

const initialPersisted = loadPresenterState()

interface StoreState {
  selectedLanguage: string;
  setSelectedLanguage: (lang: string) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  setlist: SetlistItem[];
  setSetlist: (items: SetlistItem[]) => void;
  addToSetlist: (item: SetlistItem) => void;
  removeFromSetlist: (id: string) => void;
  reorderSetlist: (fromIndex: number, toIndex: number) => void;
  currentSongId: number | null;
  setCurrentSongId: (id: number | null) => void;
  currentSectionIndex: number;
  currentSlideIndex: number;
  setCurrentSectionIndex: (index: number) => void;
  setCurrentSlideIndex: (index: number) => void;
  resetPresentation: () => void;
  presentationDensity: 4 | 2 | 1;
  setPresentationDensity: (density: 4 | 2 | 1) => void;
  
  // Live states
  liveSongId: number | null;
  liveSectionIndex: number;
  liveSlideIndex: number;
  liveCustomSlide: CustomSlidePayload | null;
  setLiveSlide: (songId: number | null, sectionIndex: number, slideIndex: number, customSlide?: CustomSlidePayload) => void;
  isLiveActive: boolean;
  setIsLiveActive: (active: boolean) => void;
}

export const useStore = create<StoreState>((set) => ({
  selectedLanguage: 'All',
  setSelectedLanguage: (lang) => set({ selectedLanguage: lang }),
  searchQuery: '',
  setSearchQuery: (query) => set({ searchQuery: query }),
  setlist: [],
  setSetlist: (items) => set({ setlist: items }),
  addToSetlist: (item) => set((state) => ({ setlist: [...state.setlist, item] })),
  removeFromSetlist: (id) => set((state) => ({ setlist: state.setlist.filter((item) => item.id !== id) })),
  reorderSetlist: (fromIndex, toIndex) => set((state) => {
    const newSetlist = [...state.setlist];
    const [removed] = newSetlist.splice(fromIndex, 1);
    newSetlist.splice(toIndex, 0, removed);
    return { setlist: newSetlist };
  }),
  currentSongId: initialPersisted.currentSongId ?? null,
  setCurrentSongId: (id) => {
    set({
      currentSongId: id,
      currentSectionIndex: 0,
      currentSlideIndex: 0,
      liveSongId: null,
      liveSectionIndex: 0,
      liveSlideIndex: 0,
      liveCustomSlide: null,
      isLiveActive: false,
    })

    sendRealtimeCommand(id === null ? { type: 'CLEAR_SONG' } : { type: 'LOAD_SONG', songId: id })
    
    if (!isRoomActive() && !isBroadcasting) {
      channel.postMessage({ type: 'currentSongId', value: id })
    }
  },
  currentSectionIndex: initialPersisted.currentSectionIndex ?? 0,
  currentSlideIndex: initialPersisted.currentSlideIndex ?? 0,
  setCurrentSectionIndex: (index) => {
    set({ currentSectionIndex: index })
    
    if (!isRoomActive() && !isBroadcasting) {
      channel.postMessage({ type: 'currentSectionIndex', value: index })
    }
  },
  setCurrentSlideIndex: (index) => {
    set({ currentSlideIndex: index })
    
    if (!isRoomActive() && !isBroadcasting) {
      channel.postMessage({ type: 'currentSlideIndex', value: index })
    }
  },
  resetPresentation: () => {
    set({ currentSectionIndex: 0, currentSlideIndex: 0 })
    
    if (!isRoomActive() && !isBroadcasting) {
      channel.postMessage({ type: 'resetPresentation' })
    }
  },
  presentationDensity: initialPersisted.presentationDensity ?? 1,
  setPresentationDensity: (density) => {
    set({ presentationDensity: density })
    
    if (!isRoomActive() && !isBroadcasting) {
      channel.postMessage({ type: 'presentationDensity', value: density })
    }
  },

  // Live states
  liveSongId: initialPersisted.liveSongId ?? null,
  liveSectionIndex: initialPersisted.liveSectionIndex ?? 0,
  liveSlideIndex: initialPersisted.liveSlideIndex ?? 0,
  liveCustomSlide: initialPersisted.liveCustomSlide ?? null,
  setLiveSlide: (songId, sectionIndex, slideIndex, customSlide) => {
    set({
      liveSongId: songId,
      liveSectionIndex: sectionIndex,
      liveSlideIndex: slideIndex,
      liveCustomSlide: customSlide ?? null,
      isLiveActive: true,
    })

    if (songId !== null) {
      if (customSlide) {
        sendRealtimeCommand({
          type: 'SHOW_CUSTOM_SLIDE',
          songId,
          sectionTitle: customSlide.sectionTitle,
          lines: customSlide.lines,
        })
      } else {
        sendRealtimeCommand({ type: 'SHOW_SLIDE', songId, sectionIndex, slideIndex })
      }
    }
    
    if (!isRoomActive() && !isBroadcasting) {
      channel.postMessage({ type: 'liveSlide', value: { songId, sectionIndex, slideIndex } })
    }
  },
  isLiveActive: initialPersisted.isLiveActive ?? false,
  setIsLiveActive: (active) => {
    set(active ? { isLiveActive: true } : {
      isLiveActive: false,
      liveSongId: null,
      liveSectionIndex: 0,
      liveSlideIndex: 0,
      liveCustomSlide: null,
    })

    // Only broadcast SET_LIVE when turning live OFF (blanking screen)
    // Going live is already handled cleanly by SHOW_SLIDE without network race conditions
    if (!active) {
      sendRealtimeCommand({ type: 'SET_LIVE', live: false })
    }
    
    if (!isRoomActive() && !isBroadcasting) {
      channel.postMessage({ type: 'isLiveActive', value: active })
    }
  },
}))

// Listen for BroadcastChannel messages and update store
channel.onmessage = (event) => {
  if (isRoomActive()) return

  const { type, value } = event.data
  isBroadcasting = true
  
  switch (type) {
    case 'currentSongId':
      useStore.getState().setCurrentSongId(value)
      break
    case 'currentSectionIndex':
      useStore.getState().setCurrentSectionIndex(value)
      break
    case 'currentSlideIndex':
      useStore.getState().setCurrentSlideIndex(value)
      break
    case 'resetPresentation':
      useStore.getState().resetPresentation()
      break
    case 'presentationDensity':
      useStore.getState().setPresentationDensity(value)
      break
    case 'liveSlide':
      useStore.getState().setLiveSlide(value.songId, value.sectionIndex, value.slideIndex)
      break
    case 'isLiveActive':
      useStore.getState().setIsLiveActive(value)
      break
  }
  
  isBroadcasting = false
}

// Persist presenter/live state so refreshing or reopening the browser restores it
useStore.subscribe((state) => {
  try {
    const payload: PersistedPresenterState = {
      currentSongId: state.currentSongId,
      currentSectionIndex: state.currentSectionIndex,
      currentSlideIndex: state.currentSlideIndex,
      presentationDensity: state.presentationDensity,
      liveSongId: state.liveSongId,
      liveSectionIndex: state.liveSectionIndex,
      liveSlideIndex: state.liveSlideIndex,
      liveCustomSlide: state.liveCustomSlide,
      isLiveActive: state.isLiveActive,
    }
    localStorage.setItem(PRESENTER_STATE_KEY, JSON.stringify(payload))
  } catch {
    // Ignore storage quota errors
  }
})
