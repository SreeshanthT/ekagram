// Responsive audit (#247): every screen of the web app at phone, tablet, laptop and phone-landscape
// sizes, in headless Chrome driven over the DevTools protocol (no extra dependency). For each, it
// reports what reaches past the right edge, sideways page overflow, tap targets under 40 px and
// inputs under 16 px on touch (iPhones zoom into those), and saves a screenshot.
//
// Run the web dev server and the API first (the app checks the server before it opens), then:
//   npm run audit:responsive -w @ekagram/web
// Settings: APP_URL (default http://localhost:5173), CHROME (the browser, if not in the usual
// place), OUT (where screenshots go; a temp folder by default). Exits with 1 if anything overflows.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP = process.env.APP_URL ?? 'http://localhost:5173'
const OUT = process.env.OUT ?? mkdtempSync(join(tmpdir(), 'ekagram-responsive-'))
const PORT = 9300 + Math.floor(Math.random() * 500)
const CHROME =
  process.env.CHROME ??
  [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium'
  ].find((path) => existsSync(path))
if (!CHROME) throw new Error('Chrome not found: set CHROME to its path')

const VIEWPORTS = [
  { name: 'phone', width: 375, height: 812, touch: true },
  { name: 'tablet', width: 768, height: 1024, touch: true },
  { name: 'laptop', width: 1280, height: 800, touch: false },
  { name: 'landscape', width: 812, height: 375, touch: true }
]
const ROUTES = [
  '/',
  '/tasks',
  '/calendar/month',
  '/calendar/week',
  '/calendar/day',
  '/calendar/agenda',
  '/notes',
  '/stats/week',
  '/settings/general',
  '/settings/timer',
  '/settings/account',
  '/settings/data',
  '/welcome'
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
mkdirSync(OUT, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'ekagram-responsive-chrome-'))
// Web security off: the dev server's port needn't be one the API trusts. A throwaway profile only.
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--disable-web-security',
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank'
  ],
  { stdio: 'ignore' }
)
// However the run ends (an error included), the browser and its profile go.
process.on('exit', () => {
  chrome.kill()
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Still held by the closing browser: the temp folder is cleaned up by the system.
  }
})

let version
for (let i = 0; i < 50 && !version; i++) {
  await sleep(200)
  version = await fetch(`http://127.0.0.1:${PORT}/json/version`)
    .then((r) => r.json())
    .catch(() => undefined)
}
if (!version) throw new Error('Chrome did not start')

const ws = new WebSocket(version.webSocketDebuggerUrl)
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
let nextId = 0
const pending = new Map()
ws.addEventListener('message', (message) => {
  const msg = JSON.parse(message.data)
  pending.get(msg.id)?.(msg)
  pending.delete(msg.id)
})
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)))
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
const page = (method, params) => send(method, params, sessionId)
const evaluate = async (expression) => {
  const result = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 300))
  return result.result.value
}
/** Opens a path and waits until it has loaded and the app (or a site page) has rendered. */
const open = async (path) => {
  await page('Page.navigate', { url: APP + path })
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    await sleep(150)
    const ready = await evaluate(
      `document.readyState === 'complete' && !!document.querySelector('.app-shell .screen, .app-shell [class$="-screen"], .site-page, .auth-page')`
    ).catch(() => false)
    // A build error (Vite's overlay) is a page that didn't load, not a layout to measure.
    if (await evaluate(`!!document.querySelector('vite-error-overlay')`).catch(() => false)) return false
    if (ready) {
      await sleep(400) // lazy parts and fonts settle
      return true
    }
  }
  return false
}

// What's wrong with the page as it is now.
const measure = (touch) => `(() => {
  const vw = innerWidth
  const own = (el) => {
    const cls = typeof el.className === 'string' && el.className.trim()
      ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : ''
    return el.tagName.toLowerCase() + cls
  }
  // An element without a class of its own is named with its parent's.
  const name = (el) => (own(el).includes('.') || !el.parentElement ? own(el) : own(el.parentElement) + ' > ' + own(el))
  const shown = (el) => {
    const r = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && style.visibility !== 'hidden'
  }
  const all = [...document.querySelectorAll('body *')].filter(shown)
  // Past the right edge: cut off (a failure), unless it's inside something made to scroll sideways.
  const scroller = (el) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const x = getComputedStyle(a).overflowX
      if ((x === 'auto' || x === 'scroll') && a.getBoundingClientRect().right <= vw + 1) return a
    }
    return null
  }
  const beyond = all.filter((el) => el.getBoundingClientRect().right > vw + 1)
  const scrolls = [...new Set(beyond.map(scroller).filter(Boolean))]
  const past = beyond.filter((el) => !scroller(el))
  const outermost = past.filter((el) => !past.includes(el.parentElement))
  const taps = all.filter((el) => el.matches('button, a[href], [role=button], [role=tab], select'))
  // Links inside a sentence are exempt (WCAG 2.5.8): there's no room to grow them. A link is in one
  // when its parent has other text beside it.
  const inline = (el) =>
    el.tagName === 'A' &&
    [...(el.parentElement?.childNodes ?? [])].some((n) => n !== el && n.nodeType === 3 && n.textContent.trim())
  // Smaller on purpose, past the 24 px minimum (see the rule): the task list's round checkbox (32 px).
  const exempt = (el) => el.matches('.task-checkbox')
  const small = taps.filter((el) => !inline(el) && !exempt(el)).filter((el) => {
    const r = el.getBoundingClientRect()
    return r.width < 40 || r.height < 40
  })
  const inputs = all.filter((el) => el.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, select'))
  const tinyInputs = inputs.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
  const unique = (els) => [...new Set(els.map(name))]
  return {
    overflow: Math.max(0, document.documentElement.scrollWidth - vw),
    pastRight: unique(outermost),
    scrollsSideways: unique(scrolls),
    smallTaps: ${touch} ? unique(small) : [],
    tinyInputs: ${touch} ? unique(tinyInputs) : []
  }
})()`

// The app in local mode, with its walkthrough dismissed.
await page('Page.enable')
await page('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
await open('/tasks')
for (let i = 0; i < 5; i++) {
  await evaluate(`document.querySelector('.onboarding-skip')?.click()`)
  await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Got it')?.click()`)
  await sleep(200)
}

const report = []
let failed = false
for (const viewport of VIEWPORTS) {
  await page('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: viewport.touch
  })
  await page('Emulation.setTouchEmulationEnabled', { enabled: viewport.touch })
  // Pointer media queries follow the emulated device.
  await page('Emulation.setEmulatedMedia', {
    features: [
      { name: 'pointer', value: viewport.touch ? 'coarse' : 'fine' },
      { name: 'hover', value: viewport.touch ? 'none' : 'hover' }
    ]
  })
  for (const route of ROUTES) {
    const loaded = await open(route)
    const result = loaded
      ? await evaluate(measure(viewport.touch))
      : { overflow: 0, pastRight: ['(the page did not load)'], scrollsSideways: [], smallTaps: [], tinyInputs: [] }
    const shot = await page('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(OUT, `${viewport.name}${route.replaceAll('/', '_')}.png`), Buffer.from(shot.data, 'base64'))
    report.push({ viewport: viewport.name, route, ...result })
    const broken = result.overflow > 0 || result.pastRight.length > 0
    failed ||= broken
    const notes = [
      broken && `PAST THE EDGE ${result.pastRight.join(' ')}${result.overflow ? ` (page +${result.overflow}px)` : ''}`,
      // Not a failure: a scroller can't be told from a squeezed column (overflow-y: auto implies
      // overflow-x: auto), so a person checks it's meant to.
      result.scrollsSideways.length && `scrolls sideways (check it's meant to): ${result.scrollsSideways.join(' ')}`,
      result.smallTaps.length && `small taps: ${result.smallTaps.join(' ')}`,
      result.tinyInputs.length && `inputs < 16px: ${result.tinyInputs.join(' ')}`
    ].filter(Boolean)
    console.log(`${viewport.name.padEnd(9)} ${route.padEnd(18)} ${notes.length ? notes.join(' | ') : 'ok'}`)
  }
}

// What only appears on a tap, on a phone: the tasks screen's lists sheet, and a task's form.
await page('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true })
await page('Emulation.setTouchEmulationEnabled', { enabled: true })
await page('Emulation.setEmulatedMedia', {
  features: [
    { name: 'pointer', value: 'coarse' },
    { name: 'hover', value: 'none' }
  ]
})
/** Waits until `selector` is on the page (up to 5 s). */
const appears = async (selector) => {
  for (let i = 0; i < 25; i++) {
    if (await evaluate(`!!document.querySelector(${JSON.stringify(selector)})`)) return true
    await sleep(200)
  }
  return false
}
const tap = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`)
const INTERACTIONS = [
  {
    name: 'tasks-lists',
    route: '/tasks',
    opens: '.task-lists-sheet',
    act: () => tap('.todo-lists-button')
  },
  { name: 'note-editor', route: '/notes', opens: '.note-editor', act: () => tap('.notes-new') },
  {
    name: 'event-form',
    route: '/calendar/day',
    opens: '.calendar-dialog-overlay [role=dialog]',
    act: () => tap('.calendar-new')
  },
  { name: 'quick-capture', route: '/tasks', opens: '.quick-capture', act: () => tap('.app-rail-capture') },
  {
    name: 'task-form',
    route: '/tasks',
    opens: '.task-form',
    // A task in this throwaway profile, then its form.
    act: async () => {
      await evaluate(`(() => {
        const input = document.querySelector('.task-quick-add input')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'A task with a title long enough to wrap on a phone')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.form.requestSubmit()
      })()`)
      if (await appears('.task-item .task-body')) await tap('.task-item .task-body')
    }
  }
]
for (const { name, route, opens, act } of INTERACTIONS) {
  await open(route)
  await act()
  const opened = await appears(opens)
  await sleep(300)
  const result = opened
    ? await evaluate(measure(true))
    : { overflow: 0, pastRight: [`(${opens} did not open)`], scrollsSideways: [], smallTaps: [], tinyInputs: [] }
  writeFileSync(
    join(OUT, `phone_${name}.png`),
    Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64')
  )
  report.push({ viewport: 'phone', route: `${route} (${name})`, ...result })
  const broken = result.overflow > 0 || result.pastRight.length > 0
  failed ||= broken
  console.log(
    `phone     ${name.padEnd(18)} ${broken ? `PAST THE EDGE ${result.pastRight.join(' ')}` : 'ok'}` +
      `${result.smallTaps.length ? ` | small taps: ${result.smallTaps.join(' ')}` : ''}`
  )
}

writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2))
console.log(`\nScreenshots and report.json: ${OUT}`)
ws.close()
process.exit(failed ? 1 : 0)
