import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type SongDetail } from '../db/Database'
import { useStore } from '../store/useStore'
import BottomNavigation from '../components/BottomNavigation'

const PERSONAL_LANGUAGES = ['English', 'Hindi', 'Marathi', 'Punjabi', 'Tamil', 'Telugu', 'Other']

function PersonalSongsPage() {
  const navigate = useNavigate()
  const setCurrentSongId = useStore((s) => s.setCurrentSongId)

  const [search, setSearch] = useState('')
  const [showAddForm, setShowAddForm] = useState(false)

  // Form state
  const [title, setTitle] = useState('')
  const [language, setLanguage] = useState('English')
  const [lyrics, setLyrics] = useState('')
  const [isLanguageOpen, setIsLanguageOpen] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [showConfirmModal, setShowConfirmModal] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const personalSongs = useLiveQuery(() => db.personalSongs.toArray()) || []

  const filteredSongs = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = q
      ? personalSongs.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            (s.display || s.lyrics || '').toLowerCase().includes(q)
        )
      : [...personalSongs]

    return list.sort((a, b) => a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }))
  }, [personalSongs, search])

  const hasUnsavedChanges = () =>
    title.trim() !== '' || lyrics.trim() !== '' || language !== 'English'

  const resetForm = () => {
    setTitle('')
    setLanguage('English')
    setLyrics('')
    setIsLanguageOpen(false)
    setShowConfirmModal(false)
  }

  const handleBack = () => {
    if (hasUnsavedChanges()) {
      setShowConfirmModal(true)
    } else {
      resetForm()
      setShowAddForm(false)
    }
  }

  const handleDiscard = () => {
    resetForm()
    setShowConfirmModal(false)
    setShowAddForm(false)
  }

  useEffect(() => {
    if (!showAddForm) return
    window.history.pushState({ modal: 'add-personal-song' }, '')
    const onPopState = () => {
      if (hasUnsavedChanges()) {
        window.history.pushState({ modal: 'add-personal-song' }, '')
        setShowConfirmModal(true)
      } else {
        resetForm()
        setShowAddForm(false)
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [showAddForm, title, lyrics, language])

  const insertMarker = (marker: string) => {
    const ta = textareaRef.current
    if (!ta) return
    const start = ta.selectionStart
    const end = ta.selectionEnd
    const before = lyrics.slice(0, start)
    const after = lyrics.slice(end)
    const newLine = before.endsWith('\n') || before === '' ? '' : '\n'
    const nextText = `${before}${newLine}${marker}\n${after}`
    setLyrics(nextText)
    setTimeout(() => {
      const pos = start + newLine.length + marker.length + 1
      ta.setSelectionRange(pos, pos)
      ta.focus()
    }, 0)
  }

  const handleSaveSong = async () => {
    setIsSaving(true)
    try {
      const cleanLyrics = lyrics.trim()
      const newSong: SongDetail = {
        id: Date.now(),
        songNumber: 0,
        title: title.trim() || 'Untitled Personal Song',
        language: language.toLowerCase(),
        display: cleanLyrics,
        lyrics: cleanLyrics,
        sections: [],
        is_active: true,
        updated_at: new Date().toISOString(),
      }
      await db.personalSongs.add(newSong)
      resetForm()
      setShowAddForm(false)
      setCurrentSongId(newSong.id)
      navigate('/presenter')
    } catch (err) {
      console.error('Failed to add personal song:', err)
      alert('Failed to add personal song')
    } finally {
      setIsSaving(false)
    }
  }

  const handleDeleteSong = async (id: number, songTitle: string) => {
    if (!confirm(`Delete "${songTitle}" from personal songs?`)) return
    await db.personalSongs.delete(id)
  }

  const handleOpenSong = (id: number) => {
    setCurrentSongId(id)
    navigate('/presenter')
  }

  if (showAddForm) {
    return (
      <div className="flex justify-center h-dvh bg-black">
        <div className="flex flex-col min-h-0 w-full max-w-md md:max-w-5xl lg:max-w-7xl bg-[#121214] overflow-hidden md:border-x md:border-zinc-850">
          {/* Header */}
          <div className="flex-shrink-0 flex items-center justify-between gap-3 px-4 py-3 border-b border-zinc-800/80">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleBack}
                className="flex items-center justify-center w-9 h-9 rounded-full text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors"
                aria-label="Back to Personal Songs"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                </svg>
              </button>
              <h2 className="text-lg font-bold text-zinc-100">New Personal Song</h2>
            </div>
            <button
              type="button"
              onClick={handleSaveSong}
              disabled={isSaving}
              className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-full text-xs font-bold transition-colors disabled:opacity-50"
            >
              {isSaving ? 'Saving...' : 'Save'}
            </button>
          </div>

          {/* Form Body */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4">
            <label className="block text-sm font-medium text-zinc-300">
              <div className="mb-1.5">Title</div>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Untitled Song..."
                autoFocus
                className="w-full rounded-xl border border-zinc-800 bg-[#1a1a1e] px-3 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600"
              />
            </label>

            <div className="relative text-sm font-medium text-zinc-300">
              <div className="mb-1.5">Language</div>
              <button
                type="button"
                onClick={() => setIsLanguageOpen((open) => !open)}
                className="flex h-10 w-full items-center justify-between rounded-xl border border-zinc-800 bg-[#1a1a1e] px-3 text-left text-sm text-zinc-100"
              >
                <span>{language}</span>
                <svg className={`h-4 w-4 text-zinc-400 transition-transform ${isLanguageOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>
              {isLanguageOpen && (
                <div className="absolute left-0 right-0 top-[calc(100%+0.25rem)] z-20 max-h-48 overflow-y-auto rounded-xl border border-zinc-800 bg-[#1a1a1e] p-1 shadow-xl">
                  {PERSONAL_LANGUAGES.map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => {
                        setLanguage(lang)
                        setIsLanguageOpen(false)
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors ${
                        language === lang
                          ? 'bg-indigo-600 text-white'
                          : 'text-zinc-300 hover:bg-zinc-800'
                      }`}
                    >
                      {lang}
                      {language === lang && <span>✓</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <label className="block text-sm font-medium text-zinc-300">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span>Lyrics</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault()
                      insertMarker('[Verse]')
                    }}
                    className="px-3 py-1.5 text-xs font-semibold border border-zinc-700 bg-[#1a1a1e] hover:bg-zinc-800 text-zinc-200 rounded-lg transition-colors"
                  >
                    + Verse
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault()
                      insertMarker('[Chorus]')
                    }}
                    className="px-3 py-1.5 text-xs font-semibold border border-zinc-700 bg-[#1a1a1e] hover:bg-zinc-800 text-zinc-200 rounded-lg transition-colors"
                  >
                    + Chorus
                  </button>
                </div>
              </div>
              <textarea
                ref={textareaRef}
                value={lyrics}
                onChange={(e) => setLyrics(e.target.value)}
                rows={12}
                placeholder={'[Verse]\nJesus is my friend\nHis love will never end\n\n[Chorus]\nHallelujah'}
                className="w-full rounded-xl border border-zinc-800 bg-[#1a1a1e] px-3 py-2.5 font-mono text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600"
              />
            </label>

            {/* Browser storage warning */}
            <div className="flex items-start gap-2 rounded-xl border border-zinc-800 bg-[#1a1a1e] px-3 py-2.5 text-xs text-zinc-400">
              <span className="mt-0.5 shrink-0">⚠️</span>
              <span>
                Personal songs are stored only in this browser.{' '}
                <strong className="text-red-400">Clearing browser data will permanently erase them.</strong>
              </span>
            </div>

            <div className="flex gap-2 pb-6">
              <button
                type="button"
                onClick={handleSaveSong}
                disabled={isSaving}
                className="flex-1 py-2.5 px-4 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl disabled:opacity-50 font-semibold text-sm transition-colors"
              >
                {isSaving ? 'Saving...' : 'Save Song'}
              </button>
              <button
                type="button"
                onClick={handleBack}
                className="px-5 py-2.5 border border-zinc-700 hover:bg-zinc-800 text-zinc-300 font-medium rounded-xl text-sm transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>

          {/* Unsaved Changes Modal */}
          {showConfirmModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
              <div className="w-full max-w-sm rounded-2xl bg-[#1a1a1e] p-5 shadow-2xl border border-zinc-800">
                <h3 className="text-base font-bold text-zinc-100">Unsaved Changes</h3>
                <p className="mt-1 text-sm text-zinc-400">
                  You have unsaved changes in your song. Do you want to save or discard?
                </p>
                <div className="mt-5 flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      setShowConfirmModal(false)
                      await handleSaveSong()
                    }}
                    disabled={isSaving}
                    className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-xl text-sm transition-colors"
                  >
                    Save Song
                  </button>
                  <button
                    type="button"
                    onClick={handleDiscard}
                    className="w-full py-2.5 px-4 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium rounded-xl text-sm transition-colors"
                  >
                    Discard & Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowConfirmModal(false)}
                    className="w-full py-2 px-4 text-zinc-400 hover:text-zinc-200 font-medium text-xs transition-colors"
                  >
                    Keep Editing
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex justify-center h-dvh bg-black">
      <div className="flex flex-col min-h-0 w-full max-w-md md:max-w-5xl lg:max-w-7xl bg-[#121214] overflow-hidden md:border-x md:border-zinc-850">
        {/* Header + Search + Desktop Add Button */}
        <div className="flex-shrink-0 border-b border-zinc-800/80 bg-[#121214] px-4 py-3 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-base font-semibold text-zinc-100">Personal Songs</h1>
            <button
              onClick={() => setShowAddForm(true)}
              className="hidden md:flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg transition-colors"
            >
              <span>+</span>
              <span>Add Personal Song</span>
            </button>
          </div>

          <div className="relative">
            <svg
              className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 pointer-events-none"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z"
              />
            </svg>
            <input
              type="text"
              placeholder="Search personal songs…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 bg-[#1a1a1e] rounded-xl text-sm text-zinc-200 placeholder-zinc-500 border border-zinc-800/80 focus:outline-none focus:border-zinc-700 transition-all"
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 p-0.5 text-zinc-500 hover:text-zinc-300 transition-colors"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        </div>

        {/* Song List */}
        <div className="flex-1 min-h-0 overflow-y-auto relative">
          {filteredSongs.length === 0 ? (
            <div className="p-10 text-center text-zinc-500 text-sm">
              {personalSongs.length === 0
                ? 'No personal songs yet. Tap + to create one!'
                : 'No personal songs match your search.'}
            </div>
          ) : (
            <div className="divide-y divide-zinc-800/60 pb-24">
              {filteredSongs.map((song) => (
                <div
                  key={song.id}
                  className="flex items-center justify-between px-4 py-3 hover:bg-[#1a1a1e] transition-colors"
                >
                  <button
                    onClick={() => handleOpenSong(song.id)}
                    className="flex-1 min-w-0 text-left pr-3"
                  >
                    <div className="text-sm font-medium text-zinc-100 truncate">{song.title}</div>
                    {song.language && (
                      <div className="text-[11px] uppercase tracking-wider text-zinc-500 mt-0.5">
                        {song.language}
                      </div>
                    )}
                  </button>
                  <button
                    onClick={() => void handleDeleteSong(song.id, song.title)}
                    className="p-2 text-zinc-500 hover:text-red-400 transition-colors"
                    title="Delete song"
                    aria-label={`Delete ${song.title}`}
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Mobile + FAB */}
          <button
            onClick={() => setShowAddForm(true)}
            aria-label="Add Personal Song"
            className="md:hidden fixed bottom-20 right-4 w-14 h-14 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg flex items-center justify-center transition-all active:scale-95 z-30"
          >
            <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 6v12M6 12h12" />
            </svg>
          </button>
        </div>

        {/* Bottom Navigation */}
        <div className="flex-shrink-0 bg-[#121214] shadow-[0_-4px_24px_rgba(0,0,0,0.2)]">
          <BottomNavigation />
        </div>
      </div>
    </div>
  )
}

export default PersonalSongsPage
