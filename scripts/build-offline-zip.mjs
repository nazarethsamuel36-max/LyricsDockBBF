#!/usr/bin/env node
/**
 * Builds the project and packages a self-contained offline kit:
 *   release/WorshipRuntime-Offline.zip
 *
 * Contents:
 *   WorshipRuntime-Offline/
 *     dist/               (compiled frontend + static 733-song catalog)
 *     local-server.mjs    (zero-dependency HTTP + WebSocket room server)
 *     Start.bat           (Windows double-click launcher)
 *     start.sh            (macOS/Linux launcher)
 *     README.txt          (mixer Wi-Fi setup instructions)
 */

import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const rootDir = path.resolve(__dirname, '..')

const distDir = path.join(rootDir, 'dist')
const serverSrc = path.join(rootDir, 'server', 'local-server.mjs')
const psServerSrc = path.join(rootDir, 'server', 'local-server.ps1')
const releaseDir = path.join(rootDir, 'release')
const stageDir = path.join(releaseDir, 'WorshipRuntime-Offline')
const zipPath = path.join(releaseDir, 'WorshipRuntime-Offline.zip')

console.log('1/4 Building production bundle (npm run build)...')
execSync('npm run build', { cwd: rootDir, stdio: 'inherit' })

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  throw new Error('dist/index.html missing after build.')
}
if (!fs.existsSync(psServerSrc)) {
  throw new Error('server/local-server.ps1 not found.')
}

console.log('2/4 Preparing staging folder...')
fs.rmSync(stageDir, { recursive: true, force: true })
fs.rmSync(zipPath, { force: true })
fs.mkdirSync(stageDir, { recursive: true })

fs.cpSync(distDir, path.join(stageDir, 'dist'), { recursive: true })
fs.copyFileSync(psServerSrc, path.join(stageDir, 'local-server.ps1'))
if (fs.existsSync(serverSrc)) {
  fs.copyFileSync(serverSrc, path.join(stageDir, 'local-server.mjs'))
}

const startBat = `@echo off
title Worship Runtime - Offline Server
cd /d "%~dp0"

echo Starting Worship Runtime Offline Server (built-in Windows mode)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local-server.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] Failed to start local-server.ps1.
  pause
)
`
fs.writeFileSync(path.join(stageDir, 'Start.bat'), startBat, 'utf8')

const startSh = `#!/usr/bin/env bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js is not installed. Please install Node.js LTS once and retry."
  exit 1
fi
exec node local-server.mjs "$@"
`
fs.writeFileSync(path.join(stageDir, 'start.sh'), startSh, 'utf8')
try {
  fs.chmodSync(path.join(stageDir, 'start.sh'), 0o755)
} catch {
  // Windows may ignore chmod
}

const readmeTxt = `WORSHIP RUNTIME — OFFLINE LOCAL KIT (MIXER WI-FI)
=================================================

No internet and no Supabase needed!

FIRST-TIME SETUP (Windows 10/11):
- Zero install! No Node.js, no Python, no extra software needed.
- Just unzip this folder somewhere easy (e.g. Desktop).

EVERY SUNDAY / OFFLINE EVENT:
1. Connect BOTH the laptop and phone to your mixer Wi-Fi router.
   (If your phone says "No internet", tap "Keep Wi-Fi connected" or
    turn on Airplane Mode and then turn Wi-Fi back on.)
2. Double-click Start.bat (Windows) or run ./start.sh (Mac/Linux).
   - If Windows Firewall asks for access, click "Allow access"
     (check Private/Public as appropriate for your mixer Wi-Fi).
3. Your browser opens automatically with a big QR code.
4. Scan the QR code with your phone's Camera app.
   - No password to type!
   - The QR overlay closes automatically once your phone connects.
   - If you use the in-app "Scan QR" button over plain HTTP Wi-Fi,
     tap "Take Photo of QR" (browsers block live video on HTTP LAN).
5. OBS Browser Source URL:
   http://localhost:8080/view?room=<CODE>
   (shown in the server window)

TROUBLESHOOTING:
- Phone cannot open the link?
  * Confirm phone is on the same mixer Wi-Fi (not 4G/5G mobile data).
  * Allow Node.js through Windows Firewall.
  * If the laptop shows multiple IPs in the console window, try the
    other LAN IP printed there.
- Only one laptop (no Wi-Fi at all)?
  * Open http://localhost:8080/controller in one tab and
    http://localhost:8080/view in another tab/window (no room needed).
`
fs.writeFileSync(path.join(stageDir, 'README.txt'), readmeTxt, 'utf8')

console.log('3/4 Creating ZIP archive...')
if (process.platform === 'win32') {
  const escapedStage = stageDir.replace(/'/g, "''")
  const escapedZip = zipPath.replace(/'/g, "''")
  execSync(
    `powershell -NoProfile -Command "Compress-Archive -LiteralPath '${escapedStage}' -DestinationPath '${escapedZip}' -Force"`,
    { stdio: 'inherit' }
  )
} else {
  execSync(`zip -r "${zipPath}" WorshipRuntime-Offline`, { cwd: releaseDir, stdio: 'inherit' })
}

console.log('4/4 Copying ZIP to public/downloads/...')
const publicDownloadsDir = path.join(rootDir, 'public', 'downloads')
fs.mkdirSync(publicDownloadsDir, { recursive: true })
fs.copyFileSync(zipPath, path.join(publicDownloadsDir, 'WorshipRuntime-Offline.zip'))

const sizeMb = (fs.statSync(zipPath).size / (1024 * 1024)).toFixed(2)
console.log(`✅ Created: ${zipPath} (${sizeMb} MB)`)
