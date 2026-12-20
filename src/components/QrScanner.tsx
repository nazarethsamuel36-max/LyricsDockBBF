import { useEffect, useRef, useState } from 'react'
import { BrowserQRCodeReader } from '@zxing/browser'

interface QrScannerProps {
  onScan: (value: string) => void
  onClose: () => void
}

function QrScanner({ onScan, onClose }: QrScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const onScanRef = useRef(onScan)
  const [cameraError, setCameraError] = useState<string | null>(null)
  const [isDecodingPhoto, setIsDecodingPhoto] = useState(false)
  const [photoError, setPhotoError] = useState<string | null>(null)

  const canUseLiveCamera = Boolean(navigator.mediaDevices?.getUserMedia)

  useEffect(() => {
    onScanRef.current = onScan
  }, [onScan])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !canUseLiveCamera) {
      setCameraError(
        'Live camera preview requires HTTPS or localhost. On mixer Wi-Fi (HTTP), tap "Take Photo of QR" below or use your phone\'s Camera app.'
      )
      return
    }

    let isClosed = false
    let stopScanner: (() => void) | undefined
    const reader = new BrowserQRCodeReader()

    void reader.decodeFromVideoDevice(undefined, video, (result, _error, controls) => {
      if (isClosed || !result) return
      controls.stop()
      onScanRef.current(result.getText())
    }).then((controls) => {
      stopScanner = () => controls.stop()
      if (isClosed) stopScanner()
    }).catch(() => {
      if (!isClosed) {
        setCameraError('Camera permission was denied or unavailable. You can still tap "Take Photo of QR" below.')
      }
    })

    return () => {
      isClosed = true
      stopScanner?.()
    }
  }, [canUseLiveCamera])

  const handlePhotoSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    setPhotoError(null)
    setIsDecodingPhoto(true)
    const objectUrl = URL.createObjectURL(file)
    try {
      const reader = new BrowserQRCodeReader()
      const result = await reader.decodeFromImageUrl(objectUrl)
      onScanRef.current(result.getText())
    } catch {
      setPhotoError('Could not find a QR code in that photo. Try holding the camera closer and sharper.')
    } finally {
      URL.revokeObjectURL(objectUrl)
      setIsDecodingPhoto(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4" role="dialog" aria-modal="true" aria-labelledby="qr-scanner-title">
      <div className="w-full max-w-md rounded-xl border border-zinc-700 bg-[#171719] p-4 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 id="qr-scanner-title" className="text-base font-semibold text-zinc-100">Scan room QR code</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-800 hover:text-white"
            aria-label="Close scanner"
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        {canUseLiveCamera && !cameraError && (
          <>
            <div className="overflow-hidden rounded-lg bg-black">
              <video ref={videoRef} className="aspect-video w-full object-cover" autoPlay muted playsInline />
            </div>
            <p className="mt-3 text-center text-sm text-zinc-300">Point the camera at the QR code on the other device.</p>
          </>
        )}

        {cameraError && (
          <p role="alert" className="rounded-lg border border-amber-900/70 bg-amber-950/35 p-3 text-sm text-amber-200">
            {cameraError}
          </p>
        )}

        {/* Photo-capture fallback works on plain HTTP LAN (mixer Wi-Fi) without HTTPS */}
        <div className="mt-3">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => void handlePhotoSelected(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={isDecodingPhoto}
            onClick={() => fileInputRef.current?.click()}
            className={`w-full rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors ${
              cameraError
                ? 'bg-indigo-600 text-white hover:bg-indigo-500 disabled:bg-zinc-800'
                : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700 disabled:bg-zinc-900'
            }`}
          >
            {isDecodingPhoto ? 'Reading QR photo...' : 'Take Photo of QR'}
          </button>
          {photoError && (
            <p role="alert" className="mt-2 text-center text-xs text-red-400">
              {photoError}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}

export default QrScanner
