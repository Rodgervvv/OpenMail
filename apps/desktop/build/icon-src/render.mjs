import { chromium } from 'playwright'
import { fileURLToPath } from 'url'
import fs from 'fs'
import os from 'os'
import path from 'path'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Prefer the browser revision Playwright expects; fall back to any cached
// headless shell, then to an installed Chrome, so the icon pipeline works
// offline and across machines.
function cachedHeadlessShell() {
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  try {
    const dirs = fs
      .readdirSync(root)
      .filter((d) => d.startsWith('chromium_headless_shell-'))
      .sort((a, b) => parseInt(a.split('-')[1], 10) - parseInt(b.split('-')[1], 10))
      .reverse()
    for (const d of dirs) {
      const exe = path.join(root, d, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell')
      if (fs.existsSync(exe)) return exe
    }
  } catch {}
  return undefined
}

function installedChrome() {
  const candidates =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ]
      : []
  return candidates.find((p) => fs.existsSync(p))
}

let browser
try {
  browser = await chromium.launch()
} catch {
  const executablePath = cachedHeadlessShell() ?? installedChrome()
  if (!executablePath) throw new Error('No Playwright browser available')
  browser = await chromium.launch({ executablePath, headless: true })
}

const context = await browser.newContext({
  viewport: { width: 1024, height: 1024 },
  deviceScaleFactor: 1,
})
const page = await context.newPage()

await page.goto('file://' + path.join(__dirname, 'icon.html'))
await page.waitForLoadState('networkidle')

const icon = await page.locator('.icon')
await icon.screenshot({
  path: path.join(__dirname, 'icon-1024.png'),
  omitBackground: true,
})

await browser.close()
console.log('wrote', path.join(__dirname, 'icon-1024.png'))
