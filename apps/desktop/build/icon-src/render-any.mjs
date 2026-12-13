// Render any icon HTML to a PNG with the same browser fallback chain as render.mjs.
import { chromium } from 'playwright'
import fs from 'fs'
import os from 'os'
import path from 'path'

const [html, out] = process.argv.slice(2)

function cachedHeadlessShell() {
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  try {
    const dirs = fs.readdirSync(root)
      .filter((d) => d.startsWith('chromium_headless_shell-'))
      .sort((a, b) => parseInt(b.split('-')[1], 10) - parseInt(a.split('-')[1], 10))
    for (const d of dirs) {
      const exe = path.join(root, d, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell')
      if (fs.existsSync(exe)) return exe
    }
  } catch {}
  return undefined
}

function installedChrome() {
  return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium'].find((p) => fs.existsSync(p))
}

let browser
try { browser = await chromium.launch() } catch {
  const executablePath = cachedHeadlessShell() ?? installedChrome()
  browser = await chromium.launch({ executablePath, headless: true })
}
const page = await (await browser.newContext({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 })).newPage()
await page.goto('file://' + path.resolve(html))
await page.waitForLoadState('networkidle')
await page.locator('.icon').screenshot({ path: out, omitBackground: true })
await browser.close()
console.log('wrote', out)
