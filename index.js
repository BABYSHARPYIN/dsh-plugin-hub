/**
 * dsh-plugin-market-shots host entry.
 *
 * Mounts three HTTP routes under `/dsh-plugin-market/` once the profile composes
 * the `webServer` service, and delegates the actual market work to the standalone
 * helper `market-core.mjs` (catalog fetch + cache, profile inventory, pnpm install).
 *
 * WHY HTTP AND NOT A REMOTE NAMESPACE: `ctx.remote.<ns>` methods come from DSH's
 * generated Typert pipeline, so a locally authored plugin cannot register one by
 * hand. The webserver's named-route registry is a public service and is the
 * supported way for a plugin to expose host behaviour to its own browser half.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, openSync, closeSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import https from 'node:https'

export const name = 'dsh-plugin-market-shots'

const HERE = dirname(fileURLToPath(import.meta.url))
const HELPER_PATH = join(HERE, 'market-core.mjs')
const SCRIPT_NAME = 'market-core.mjs'
const MARKER = '__MARKET_JSON__'
const ROUTE_LIST = '/dsh-plugin-market/list'
const ROUTE_INSTALL = '/dsh-plugin-market/install'
const ROUTE_UNINSTALL = '/dsh-plugin-market/uninstall'
const ROUTE_RELOAD = '/dsh-plugin-market/reload'
/** Prefix route: `/dsh-plugin-market/image?url=<catalog image URL>`. */
const ROUTE_IMAGE = '/dsh-plugin-market/image'

/**
 * Hosts the image route will fetch from.
 *
 * The catalog's every icon and screenshot lives on `raw.githubusercontent.com`
 * (10 955 of 10 997 URLs); the rest are `github.com` blob URLs. Anything else is
 * refused, so this route can never be turned into a general-purpose fetcher for
 * whatever a page happens to ask for.
 */
const IMAGE_HOSTS = new Set(['raw.githubusercontent.com', 'github.com', 'camo.githubusercontent.com'])
/**
 * Hosts a redirect may land on.
 *
 * `github.com/<owner>/<repo>/blob/…` legitimately redirects to
 * `raw.githubusercontent.com`; jsDelivr answers from its own CDN host. The set is
 * closed, so a redirect can never carry this route to a host it could not have
 * fetched directly.
 */
const IMAGE_REDIRECT_HOSTS = new Set([
  ...IMAGE_HOSTS,
  'cdn.jsdelivr.net',
  'fastly.jsdelivr.net',
  'objects.githubusercontent.com',
])
/** One image, after redirects. Large enough for a retina screenshot. */
const MAX_IMAGE_BYTES = 12 * 1024 * 1024
/**
 * Per-attempt budget for reading one image.
 *
 * `raw.githubusercontent.com` is routinely throttled to a crawl from mainland
 * China — a 240 KB file can take the full 30 s — so the first attempt is given
 * a generous window. Attempts run in order and stop at the first success, so
 * this is a ceiling, not an expected wait.
 */
const IMAGE_TIMEOUT_MS = 25000
/**
 * Mirrors tried before the origin, in order.
 *
 * jsDelivr front-ends the same GitHub tree over a CDN with a much better path
 * into this network; measured here it returns a 350 KB screenshot in ~9 s where
 * the origin needs longer than 30 s. The origin stays last so the route still
 * works when the mirror is down.
 */
const IMAGE_MIRRORS = ['https://cdn.jsdelivr.net/gh']
/** How many fetched images stay in memory, and for how long. */
const IMAGE_CACHE_ENTRIES = 240
const IMAGE_TTL_MS = 6 * 60 * 60 * 1000
/** A URL that failed is remembered, so a dead link is not retried per render. */
const IMAGE_FAILURE_TTL_MS = 10 * 60 * 1000

// The helper's own TTL (tools/market-core.mjs CACHE_MS). Skipping the helper is only
// sound when the helper would itself have decided the cache is fresh, so the two
// numbers must agree — tools/test-bundle.mjs asserts that they do.
const CATALOG_CACHE_MS = 3600000
// The inventory changes only when the profile's manifest or node_modules does, and
// re-reading it costs a process spawn per request. Short enough that a change made
// outside the UI shows up almost at once; an install invalidates it outright.
const INSTALLED_TTL_MS = 5000

// Distinguishes concurrent helper runs' capture files.
let seqRun = 0
let installInProgress = false
let reloadInProgress = false

// Memoises the helper-sync check. The key carries the shipped file's size and mtime,
// so a long-lived process verifies the state-dir copy once instead of reading two
// 13 KB files on every run — and still notices a helper that has been replaced.
let helperMemo = { key: '', env: null }

let runtime = {
  profile: process.env.DSH_PROFILE || 'web',
  packageManager: null,
}

function configureRuntime (ctx) {
  const profileContext = typeof ctx.get === 'function' ? ctx.get('profileContext') : null
  if (!profileContext || typeof profileContext !== 'object') return
  if (typeof profileContext.name === 'string' && profileContext.name !== '') runtime.profile = profileContext.name
  const manager = profileContext.packageManager
  if (manager && typeof manager === 'object' && typeof manager.command === 'string' && manager.command !== '') {
    runtime.packageManager = {
      command: manager.command,
      args: Array.isArray(manager.args) ? manager.args.slice() : [],
      env: manager.env && typeof manager.env === 'object' ? Object.assign({}, manager.env) : {},
    }
  }
}

const profileName = () => runtime.profile

function helperEnvironment () {
  const env = Object.assign({}, process.env, { DSH_PROFILE: profileName() })
  const manager = runtime.packageManager
  if (manager) {
    env.DSH_PACKAGE_MANAGER_COMMAND = manager.command
    env.DSH_PACKAGE_MANAGER_ARGS = JSON.stringify(manager.args)
    env.DSH_PACKAGE_MANAGER_ENV = JSON.stringify(manager.env)
  } else {
    delete env.DSH_PACKAGE_MANAGER_COMMAND
    delete env.DSH_PACKAGE_MANAGER_ARGS
    delete env.DSH_PACKAGE_MANAGER_ENV
  }
  return env
}

const home = () => process.env.DSH_HOME || join(homedir(), '.dsh')
const stateDir = () => process.env.DSH_MARKET_DIR || join(home(), '.dsh-plugin-market')

function sendJson (response, status, body) {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  response.end(text)
}

function readBody (request) {
  return new Promise((resolve) => {
    const chunks = []
    let total = 0
    request.on('data', (chunk) => {
      total += chunk.length
      if (total > 64 * 1024) {
        resolve('')
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', () => resolve(''))
  })
}

/** The helper is the source of truth; copy it into the state dir so a state-dir
 *  run is always the same file this package ships. */
function ensureHelper () {
  const dir = stateDir()
  const target = join(dir, SCRIPT_NAME)
  let srcKey = ''
  try {
    const st = statSync(HELPER_PATH)
    srcKey = String(st.size) + ':' + String(st.mtimeMs)
  } catch (e) {
    srcKey = ''
  }
  const key = dir + '|' + srcKey
  if (helperMemo.key === key && helperMemo.env !== null) return helperMemo.env
  try {
    if (!existsSync(target) || readFileSync(target, 'utf8') !== readFileSync(HELPER_PATH, 'utf8')) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(target, readFileSync(HELPER_PATH, 'utf8'))
    }
    const env = { ok: true, script: target, cwd: dir }
    helperMemo = { key, env }
    return env
  } catch (e) {
    // Fall back to running the shipped copy in place. Deliberately NOT memoised: a
    // transient failure to write the state dir must not pin the degraded path.
    if (existsSync(HELPER_PATH)) return { ok: true, script: HELPER_PATH, cwd: HERE }
    return { ok: false, why: e && e.message ? e.message : 'helper unavailable' }
  }
}

/** Run the helper and return its last marker line as an object. */
function runHelper (args, timeoutMs) {
  return new Promise((resolve) => {
    const env = ensureHelper()
    if (!env.ok) {
      resolve({ ok: false, message: '市场辅助脚本不可用：' + env.why })
      return
    }

    // Capture the helper's output through FILE DESCRIPTORS, not pipes:
    //   - pipes are denied outright in DSH's confined sandbox modes, and a plain
    //     pipe can also deadlock once the buffer fills;
    //   - routing through a shell instead would let the install spec — which comes
    //     from a remote catalog — inject commands.
    const runDir = join(env.cwd, '.runs')
    seqRun += 1
    const tag = Date.now().toString(36) + '-' + seqRun
    const outPath = join(runDir, tag + '.out')
    const errPath = join(runDir, tag + '.err')
    let ofd = 0
    let efd = 0
    try {
      mkdirSync(runDir, { recursive: true })
      ofd = openSync(outPath, 'w')
      efd = openSync(errPath, 'w')
    } catch (e) {
      if (ofd !== 0) closeSync(ofd)
      if (efd !== 0) closeSync(efd)
      resolve({ ok: false, message: '无法创建辅助脚本运行目录：' + (e && e.message) })
      return
    }

    const readFile = (p) => { try { return readFileSync(p, 'utf8') } catch (e) { return '' } }
    const cleanup = () => {
      try { rmSync(outPath, { force: true }) } catch (e) { /* best effort */ }
      try { rmSync(errPath, { force: true }) } catch (e) { /* best effort */ }
    }

    let child
    try {
      child = spawn(process.execPath, [env.script].concat(args), {
        cwd: env.cwd,
        stdio: ['ignore', ofd, efd],
        env: helperEnvironment(),
      })
    } catch (e) {
      closeSync(ofd)
      closeSync(efd)
      cleanup()
      resolve({ ok: false, message: '无法启动辅助脚本：' + (e && e.message) })
      return
    }
    // The child holds its own descriptors; the parent's are done once spawned.
    closeSync(ofd)
    closeSync(efd)

    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      resolve(value)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch (e) { /* already gone */ }
      finish({
        ok: false,
        message: '辅助脚本超时（' + Math.round(timeoutMs / 1000) + ' 秒）',
        stderr: readFile(errPath).slice(-2000),
      })
    }, timeoutMs)

    child.on('error', (e) => finish({ ok: false, message: '辅助脚本执行失败：' + (e && e.message) }))
    child.on('close', (code) => {
      const out = readFile(outPath)
      const err = readFile(errPath)
      const lines = out.split('\n')
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const at = lines[i].indexOf(MARKER)
        if (at < 0) continue
        try {
          finish(Object.assign({ exitCode: code }, JSON.parse(lines[i].slice(at + MARKER.length).trim())))
        } catch (e) {
          finish({ ok: false, message: '辅助脚本输出无法解析', stdout: out.slice(-2000), stderr: err.slice(-2000) })
        }
        return
      }
      // The exit code must travel with the result. `install` never prints a marker,
      // so a SUCCESSFUL install lands here with code 0 — and the install route's
      // success test is `result.ok === true || result.exitCode === 0`. Drop the field
      // and every install, successful or not, reports as a failure.
      finish({
        ok: false,
        exitCode: code,
        message: '辅助脚本没有输出结果行（退出码 ' + String(code) + '）',
        stdout: out.slice(-2000),
        stderr: err.slice(-2000),
      })
    })
  })
}

// Parsed catalog, memoised on the file's size+mtime key. Re-reading and re-parsing
// the ~2.6 MB file on every request was ~27 ms of the ~315 ms a request cost.
let catalogMemo = { key: '', data: null }
let catalogRefresh = null

function startCatalogRefresh () {
  if (catalogRefresh !== null) return catalogRefresh
  catalogRefresh = runHelper(['catalog'], 300000).finally(() => { catalogRefresh = null })
  return catalogRefresh
}

/**
 * Read the cached catalog. The helper writes it; the host serves it.
 * @returns {{ok: true, data: object, key: string} | {ok: false, message: string}}
 */
function readCatalog () {
  const path = join(stateDir(), 'catalog.json')
  let key
  try {
    const st = statSync(path)
    key = String(st.size) + ':' + String(st.mtimeMs)
  } catch (e) {
    return { ok: false, message: '无法读取目录缓存：' + (e && e.message ? e.message : 'unknown') }
  }
  if (catalogMemo.key === key && catalogMemo.data !== null) return { ok: true, data: catalogMemo.data, key }
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'))
    if (!data || !Array.isArray(data.plugins)) return { ok: false, message: 'catalog.json 形状异常' }
    catalogMemo = { key, data }
    return { ok: true, data, key }
  } catch (e) {
    return { ok: false, message: '无法读取目录缓存：' + (e && e.message ? e.message : 'unknown') }
  }
}

/** What the helper would have reported for a cache hit, without spawning it. */
function cachedSummary (data) {
  return {
    ok: true,
    source: 'local',
    fromCache: true,
    fetchedAt: numOf(data.fetchedAt),
    updated: textOf(data.updated),
    count: (data.plugins || []).length,
    note: '',
    tried: [],
  }
}

const textOf = (v) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : String(v))
const numOf = (v) => (typeof v === 'number' && isFinite(v) ? v : 0)
const safeSort = (v) => (['downloads', 'name', 'added'].indexOf(textOf(v)) >= 0 ? textOf(v) : 'stars')
const safeOnly = (v) => (['installed', 'notinstalled', 'updatable'].indexOf(textOf(v)) >= 0 ? textOf(v) : 'all')

/**
 * A version as its numeric segments plus its prerelease identifiers, or null when
 * the string is not a version at all.
 * @returns {{parts: number[], pre: string[]} | null}
 */
function versionParts (value) {
  const text = textOf(value).trim()
  const m = /^[~^=v]*\s*(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text)
  if (m === null) return null
  const parts = m[1].split('.').map((n) => Number(n))
  while (parts.length < 3) parts.push(0)
  return { parts, pre: m[2] === undefined ? [] : m[2].split('.') }
}

/** Semver's prerelease rule: identifiers compare pairwise (numeric as numbers,
 *  alphanumeric as strings), and a release outranks any prerelease of itself. */
function comparePre (a, b) {
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i]
    const y = b[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y)
    } else if (nx !== ny) {
      return nx ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

/**
 * Is the catalog's version newer than what the profile has?
 *
 * Both sides come from data we do not control, so an unreadable version is
 * reported as 'unknown' rather than assumed up to date — the UI counts those
 * separately instead of silently claiming there is nothing to do.
 *
 * @returns {'update' | 'latest' | 'unknown'}
 */
function updateState (installed, candidate) {
  const a = versionParts(installed)
  const b = versionParts(candidate)
  if (a === null || b === null) return 'unknown'
  for (let i = 0; i < 3; i += 1) {
    if (a.parts[i] !== b.parts[i]) return b.parts[i] > a.parts[i] ? 'update' : 'latest'
  }
  const c = comparePre(a.pre, b.pre)
  return c < 0 ? 'update' : 'latest'
}

/**
 * Reject callers that are not this page.
 *
 * WHY THE PLUGIN GUARDS ITS OWN ROUTES: DSH's browser-trust fence wraps only the
 * channels registered through the connection service, i.e. paths under `/api`. A
 * route registered straight on `webServer` gets none of it — and `POST /install`
 * runs pnpm with a spec taken from a remote catalog, so without this any page the
 * user happens to have open could trigger a real install.
 *
 * `Sec-Fetch-Site: cross-site` is what a browser sends with another site's fetch.
 * The Origin/Host comparison catches what that header does not: older browsers, and
 * a different local port — which is same-site but not same-origin.
 *
 * @returns a reason to refuse, or '' to proceed.
 */
function foreignCaller (request) {
  const headers = request.headers === undefined ? {} : request.headers
  if (textOf(headers['sec-fetch-site']) === 'cross-site') return 'Sec-Fetch-Site: cross-site'
  const origin = textOf(headers.origin)
  if (origin === '') return ''
  let host = ''
  try {
    host = new URL(origin).host
  } catch (e) {
    return 'Origin 无法解析：' + origin
  }
  const self = textOf(headers.host)
  if (self !== '' && host !== self) return 'Origin ' + host + ' 与本机 ' + self + ' 不符'
  return ''
}

/** The install route accepts JSON only. A cross-origin page cannot send this
 *  content type without a preflight, and this server answers no preflight. */
function isJsonRequest (request) {
  const headers = request.headers === undefined ? {} : request.headers
  return textOf(headers['content-type']).toLowerCase().indexOf('application/json') === 0
}

function safeSpec (install) {
  const m = /^dsh\s+plugin(?:\s+--profile\s+[A-Za-z0-9._-]+)?\s+add\s+([^\s].{0,299})$/.exec(textOf(install).trim())
  if (m === null) return null
  const spec = m[1].trim()
  if (spec === '' || spec.length > 300 || spec.indexOf('..') >= 0) return null
  // The spec is handed to pnpm as ONE argv element, never through a shell — so the
  // injection to refuse here is not shell metacharacters but a leading dash, which
  // pnpm would read as an OPTION (--global, --config.*, -C, --dir …). The catalog is
  // remote data; nothing in it has any business starting with '-'.
  if (spec.slice(0, 1) === '-') return null
  return spec
}

function safeInt (v, fallback, min, max) {
  const n = Number(v)
  if (!isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.floor(n)))
}

/**
 * One image URL from the catalog, or `null` when it may not be fetched.
 *
 * The URL arrives in a query string, so it is only a request: the host and the
 * scheme are checked here, and the route answers 400 rather than letting a page
 * use the harness as an open proxy.
 * @param {string} raw - the `url` query value.
 * @returns {URL | null} the URL to fetch.
 */
function safeImageUrl (raw) {
  const text = textOf(raw).trim()
  if (text === '' || text.length > 2048) return null
  let url
  try {
    url = new URL(text)
  } catch (e) {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (!IMAGE_HOSTS.has(url.hostname.toLowerCase())) return null
  return url
}

/** The media type from the first bytes, for a source that answers without one. */
function sniffImageType (buffer) {
  const at = (i) => (buffer.length > i ? buffer[i] : -1)
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png'
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg'
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) return 'image/gif'
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45) return 'image/webp'
  const head = buffer.subarray(0, 200).toString('utf8').trimStart()
  if (head.startsWith('<?xml') || head.startsWith('<svg')) return 'image/svg+xml'
  return ''
}

/**
 * One HTTPS GET, collecting the body, following redirects.
 *
 * WHY `https` AND NOT `fetch`: Node's fetch answered this registry through
 * HTTP/2 and failed with `UND_ERR_RES_CONTENT_LENGTH_MISMATCH`, and its
 * `arrayBuffer()` path took ~54 s for 7 MB where `https.get` streaming the
 * same bytes took ~6 s. Image reads here are on the page's critical path.
 *
 * @param {string} url - absolute URL.
 * @param {number} maxBytes - refuse a body above this.
 * @param {number} timeoutMs - give up after this.
 * @returns {Promise<{ok: true, body: Buffer, contentType: string} | {ok: false, why: string}>}
 */
function httpsGetBuffer (url, maxBytes, timeoutMs) {
  return new Promise((resolve) => {
    const go = (target, hops) => {
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      const req = https.get(target, {
        headers: { 'user-agent': 'dsh-plugin-market-shots', accept: 'image/*,*/*', 'accept-encoding': 'identity' },
        timeout: timeoutMs,
      }, (res) => {
        const status = typeof res.statusCode === 'number' ? res.statusCode : 0
        const location = res.headers.location
        if (status >= 300 && status < 400 && typeof location === 'string' && hops < 4) {
          res.resume()
          settled = true
          try {
            const next = new URL(location, target).href
            // A redirect is followed only inside the allowed set: otherwise a
            // reachable host could bounce this route anywhere it liked.
            if (!IMAGE_REDIRECT_HOSTS.has(new URL(next).hostname.toLowerCase())) {
              finish({ ok: false, why: 'redirect-host' })
              return
            }
            go(next, hops + 1)
          } catch (e) {
            finish({ ok: false, why: 'bad-redirect' })
          }
          return
        }
        if (status !== 200) {
          res.resume()
          finish({ ok: false, why: 'http' + status })
          return
        }
        const chunks = []
        let total = 0
        res.on('data', (chunk) => {
          total += chunk.length
          if (total > maxBytes) {
            req.destroy()
            finish({ ok: false, why: 'too-large' })
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => finish({
          ok: true,
          body: Buffer.concat(chunks),
          contentType: textOf(res.headers['content-type']),
        }))
        res.on('error', (e) => finish({ ok: false, why: (e && e.message) || 'stream' }))
      })
      req.on('timeout', () => { req.destroy(); finish({ ok: false, why: 'timeout' }) })
      req.on('error', (e) => finish({ ok: false, why: (e && e.message) || 'net' }))
      req.end()
    }
    try {
      go(url, 0)
    } catch (e) {
      resolve({ ok: false, why: (e && e.message) || 'bad-url' })
    }
  })
}

// Fetched images, keyed by URL. A Map keeps insertion order, so the oldest key
// is the first entry and eviction is `keys().next()`.
const imageCache = new Map()

/**
 * The same file, as an equivalent URL on a CDN.
 *
 * Only `raw.githubusercontent.com` maps cleanly: its path is
 * `/<owner>/<repo>/<ref>/<path>`, and jsDelivr serves exactly that tree under
 * `/gh/<owner>/<repo>@<ref>/<path>`. A query string is dropped — the catalog's
 * `?v=<hash>` is a cache-buster for GitHub's own CDN, and keeping it would make
 * jsDelivr miss its cache. A `github.com/<owner>/<repo>/blob/<ref>/<path>` blob
 * page is mapped the same way. Anything else yields no mirror, and the origin is
 * used on its own.
 */
function mirrorUrlFor (href, base) {
  let parsed
  try {
    parsed = new URL(href)
  } catch (e) {
    return null
  }
  const parts = parsed.pathname.split('/').filter((s) => s !== '')
  if (parsed.hostname === 'raw.githubusercontent.com' && parts.length >= 4) {
    const [owner, repo, ...rest] = parts
    // A ref may contain slashes (`feature/x`), so the repo decides where it ends:
    // try two-segment refs after the single-segment one, which is by far the
    // common case, and let the fetch decide.
    const candidate = base.replace(/\/+$/, '') + '/' + owner + '/' + repo + '@' + rest[0] + '/' + rest.slice(1).join('/')
    return candidate
  }
  if (parsed.hostname === 'github.com' && parts.length >= 5 && parts[2] === 'blob') {
    const [owner, repo, , ref, ...rest] = parts
    return base.replace(/\/+$/, '') + '/' + owner + '/' + repo + '@' + ref + '/' + rest.join('/')
  }
  return null
}

/**
 * Every URL worth trying for one image, best first.
 *
 * The cache key stays the catalog's original URL, so a mirror hit and an origin
 * hit share one entry and switching between them costs nothing.
 */
function imageAttempts (href) {
  const attempts = []
  for (const base of IMAGE_MIRRORS) {
    const mirrored = mirrorUrlFor(href, base)
    if (mirrored !== null) attempts.push(mirrored)
  }
  attempts.push(href)
  return attempts
}

function cachedImage (key) {
  const hit = imageCache.get(key)
  if (hit === undefined) return null
  if (Date.now() - hit.at > (hit.ok ? IMAGE_TTL_MS : IMAGE_FAILURE_TTL_MS)) {
    imageCache.delete(key)
    return null
  }
  return hit
}

function storeImage (key, value) {
  imageCache.set(key, Object.assign({ at: Date.now() }, value))
  while (imageCache.size > IMAGE_CACHE_ENTRIES) {
    const oldest = imageCache.keys().next()
    if (oldest.done === true) break
    imageCache.delete(oldest.value)
  }
}

/**
 * A package name safe to hand to pnpm as one argv element.
 *
 * The name comes back from the browser, so it is re-validated here rather than
 * trusted: only the npm name grammar is accepted (`@scope/name` or `name`, lower
 * case, no slashes beyond the scope, no `..`, no leading dash). That keeps a
 * crafted value from becoming an option, a path, or a second package.
 */
function safePackageName (raw) {
  const name = textOf(raw).trim()
  if (name === '' || name.length > 214) return null
  if (name.slice(0, 1) === '-' || name.indexOf('..') >= 0) return null
  if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) return null
  return name
}

/** Read the profile's install snapshot the helper wrote. */
function readInstalled () {
  try {
    const snapshot = JSON.parse(readFileSync(join(stateDir(), 'installed', encodeURIComponent(profileName()) + '.json'), 'utf8'))
    return snapshot && snapshot.profile === profileName() ? snapshot : null
  } catch (e) {
    return null
  }
}

function repoOf (url) {
  const m = /github\.com\/([^/]+)\/([^/#?]+)/i.exec(textOf(url))
  return m === null ? '' : (m[1] + '/' + m[2]).replace(/\.git$/i, '')
}

/**
 * One catalog entry with its install command already parsed. The regexes used to run
 * per entry per request (3,627 × 2); they now run once per catalog version.
 */
function prepareRow (p, catMap) {
  const install = textOf(p.install)
  const m = /^dsh\s+plugin(?:\s+--profile\s+\S+)?\s+add\s+(.+)$/.exec(install)
  const spec = m === null ? '' : m[1].trim()
  const g = spec === '' ? null : /^(?:github:)?([^/]+\/[^/#?]+)$/i.exec(spec)
  const category = textOf(p.category)
  const label = catMap[category] || {}
  return {
    name: textOf(p.name),
    owner: textOf(p.owner),
    url: textOf(p.url),
    page: textOf(p.page),
    category,
    categoryZh: textOf(label.zh) || category,
    zh: textOf(p.zh),
    en: textOf(p.en),
    npm: textOf(p.npm),
    version: textOf(p.version),
    stars: numOf(p.stars),
    downloads: numOf(p.downloads),
    install,
    added: textOf(p.added),
    icon: typeof p.icon === 'string' ? p.icon : '',
    screenshots: Array.isArray(p.screenshots) ? p.screenshots.filter((u) => typeof u === 'string' && u !== '') : [],
    spec,
    specKey: spec.toLowerCase(),
    specRepo: g === null ? '' : g[1].replace(/\.git$/i, '').toLowerCase(),
    repo: repoOf(p.url).toLowerCase(),
  }
}

/**
 * The installed package a catalog row corresponds to, or '' when none does.
 * @param row - a row from {@link prepareRow}.
 * @param maps - the profile's inventory, from {@link installedMaps}.
 */
function installedOwner (row, maps) {
  if (row.specKey !== '') {
    const direct = maps.bySpec[row.specKey]
    if (direct !== undefined) return direct
    if (row.specRepo !== '' && maps.byRepo[row.specRepo] !== undefined) return maps.byRepo[row.specRepo]
  }
  if (row.repo !== '' && maps.byRepo[row.repo] !== undefined) return maps.byRepo[row.repo]
  return ''
}

/** One row in the shape the browser half reads. Internal fields stay internal. */
function itemOf (row, owner, versions) {
  const installedVersion = owner === '' ? '' : textOf(versions[owner])
  return {
    name: row.name,
    owner: row.owner,
    url: row.url,
    page: row.page,
    category: row.category,
    categoryZh: row.categoryZh,
    zh: row.zh,
    en: row.en,
    npm: row.npm,
    version: row.version,
    stars: row.stars,
    downloads: row.downloads,
    install: row.install,
    added: row.added,
    icon: row.icon,
    screenshots: row.screenshots,
    installed: owner !== '',
    installedAs: owner,
    installedVersion,
    update: owner !== '' && updateState(installedVersion, row.version) === 'update',
  }
}

// Rows and category counts for one catalog version, keyed like the catalog memo.
let preparedMemo = { key: '', rows: null, categories: null }

function preparedCatalog (data, key) {
  if (preparedMemo.key === key && preparedMemo.rows !== null) return preparedMemo
  const catMap = data.categories || {}
  const rows = data.plugins.map((p) => prepareRow(p, catMap))
  const counts = {}
  for (const row of rows) {
    const id = row.category || 'other'
    counts[id] = (counts[id] || 0) + 1
  }
  const categories = Object.keys(counts)
    .map((id) => {
      const c = catMap[id] || {}
      return { id, zh: textOf(c.zh) || id, en: textOf(c.en) || id, count: counts[id] }
    })
    .sort((a, b) => b.count - a.count)
  preparedMemo = { key, rows, categories }
  return preparedMemo
}

// The inventory snapshot, memoised: it changes only when the profile does.
let installedMemo = { at: 0, key: '', result: null }
let installedRefresh = null

function invalidateInstalled () {
  installedMemo = { at: 0, key: '', result: null }
}

/** Changes whenever the profile's manifest does — or when it appears at all. */
function profileKey () {
  try {
    const st = statSync(join(home(), 'profiles', profileName(), 'package.json'))
    return home() + '|' + stateDir() + '|' + profileName() + '|' + String(st.size) + ':' + String(st.mtimeMs)
  } catch (e) {
    return 'absent'
  }
}

/**
 * Re-read the profile's inventory, at most once per INSTALLED_TTL_MS — and
 * immediately whenever the manifest changes, so an install is never reported
 * against a snapshot taken before it.
 */
async function refreshInstalled (force) {
  const now = Date.now()
  const key = profileKey()
  if (!force && installedMemo.result !== null && installedMemo.key === key && now - installedMemo.at < INSTALLED_TTL_MS) {
    return installedMemo.result
  }
  const result = await runHelper(['installed', '--profile', profileName()], 60000)
  installedMemo = { at: Date.now(), key, result }
  return result
}

function startInstalledRefresh () {
  if (installedRefresh !== null) return installedRefresh
  installedRefresh = refreshInstalled(false).finally(() => { installedRefresh = null })
  return installedRefresh
}

/**
 * Use a valid on-disk snapshot immediately and refresh it in the background.
 * The first profile after a fresh install has no snapshot, so that case still waits
 * for the helper; subsequent page opens stay fast across DSH restarts.
 */
async function ensureInstalled (force) {
  const key = profileKey()
  const now = Date.now()
  if (!force && installedMemo.result !== null && installedMemo.key === key && now - installedMemo.at < INSTALLED_TTL_MS) return
  if (!force && readInstalled() !== null) {
    startInstalledRefresh()
    return
  }
  await refreshInstalled(force)
}

function pinnedUpdateSpec (spec, version) {
  if (versionParts(version) === null) return ''
  const m = /^(@[^/\s]+\/[^@\s]+|[^@/\s:]+)(?:@[^\s]+)?$/.exec(spec)
  return m === null ? '' : m[1] + '@' + version
}

const exactVersion = value => typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value)

/** Resolve npm's latest tag before pnpm can silently select an older release. */
async function resolveRegistryInstall (spec) {
  const m = /^(@[a-z0-9._-]+\/[a-z0-9._-]+|[a-z0-9._-]+)(?:@([^\s]+))?$/i.exec(spec)
  if (m === null) return { spec }
  const name = m[1]
  let version = m[2]
  if (version === undefined || version === 'latest') {
    try {
      const response = await fetch('https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest', {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
        cache: 'no-store',
      })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      const manifest = await response.json()
      if (manifest.name !== name || !exactVersion(manifest.version)) throw new Error('registry 返回的包名或版本无效')
      version = manifest.version
    } catch (e) {
      throw new Error('无法确认 ' + name + ' 的 npm 最新版本，已取消安装：' + textOf(e && e.message))
    }
    spec = name + '@' + version
  }
  return { spec, name, version: exactVersion(version) ? version : '' }
}

function installedMaps (installed) {
  const bySpec = {}
  const byRepo = {}
  const specs = installed && installed.specs ? installed.specs : {}
  for (const key of Object.keys(specs)) {
    bySpec[textOf(key).toLowerCase()] = textOf(key)
    const spec = textOf(specs[key])
    const m = /(?:github:|git\+https:\/\/github\.com\/|https:\/\/github\.com\/)([^/]+)\/([^/#?]+)/i.exec(spec)
    if (m !== null) byRepo[(m[1] + '/' + m[2]).replace(/\.git$/i, '').toLowerCase()] = textOf(key)
  }
  const dirs = installed && Array.isArray(installed.dirNames) ? installed.dirNames : []
  for (const d of dirs) {
    const k = textOf(d).toLowerCase()
    if (bySpec[k] === undefined) bySpec[k] = textOf(d)
  }
  return { bySpec, byRepo }
}

/**
 * Register the market's routes.
 * @param ctx - host context that composes `webServer`.
 */
export function apply (ctx) {
  configureRuntime(ctx)
  // `shell` is only needed for installs, so it is read per request: the route must
  // mount even on a profile that has not composed it yet.
  ctx.inject(['webServer'], (host) => {
    configureRuntime(host)
    host.effect(() => {
      const disposes = []

      disposes.push(host.webServer.register({
        kind: 'exact',
        path: ROUTE_LIST,
        handler: async (request, response) => {
          const foreign = foreignCaller(request)
          if (foreign !== '') {
            sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
            return
          }
          if (request.method !== 'GET') {
            response.writeHead(405, { allow: 'GET' })
            response.end()
            return
          }
          try {
            const url = new URL(request.url, 'http://127.0.0.1')
            const bypass = url.searchParams.get('bypass') === '1'
            const category = textOf(url.searchParams.get('category')).trim()
            const q = textOf(url.searchParams.get('q')).trim().toLowerCase()
            const sort = safeSort(url.searchParams.get('sort'))
            const only = safeOnly(url.searchParams.get('only'))
            const limit = safeInt(url.searchParams.get('limit'), 100, 1, 5000)
            const offset = safeInt(url.searchParams.get('offset'), 0, 0, 1000000)

            // A fresh cache is exactly what the helper would have decided; spawning it
            // (~150 ms on Windows) only to be told so is pure cost. There is no
            // `sourceUrl` parameter: the UI never sent one, and taking a URL to fetch
            // from a query string is an open door on a route that has no session.
            const cached = readCatalog()
            let summary
            if (!bypass && cached.ok === true) {
              summary = cachedSummary(cached.data)
              if (Date.now() - numOf(cached.data.fetchedAt) >= CATALOG_CACHE_MS) {
                summary.note = '目录缓存已过期，正在后台更新；本次先显示本地内容'
                startCatalogRefresh()
              }
            } else {
              summary = await runHelper(bypass ? ['catalog', '--force', '1'] : ['catalog'], 300000)
              if (summary.ok !== true) {
                sendJson(response, 502, {
                  ok: false,
                  message: summary.message || '无法获取插件目录',
                  detail: (summary.tried || []).join(' | ') || summary.stderr || '',
                })
                return
              }
            }

            // Refresh the inventory so the installed badges are current.
            await ensureInstalled(bypass)
            const snapshot = readInstalled()
            const maps = installedMaps(snapshot)
            const versions = snapshot && snapshot.versions ? snapshot.versions : {}

            const catalog = readCatalog()
            if (catalog.ok !== true) {
              sendJson(response, 500, { ok: false, message: catalog.message })
              return
            }
            const prepared = preparedCatalog(catalog.data, catalog.key)
            const all = prepared.rows

            // 'unknown' is its own answer, not a silent "up to date": a plugin the
            // catalog does not carry a version for cannot be judged either way.
            const verdictOf = (row) => {
              const owner = installedOwner(row, maps)
              if (owner === '') return { owner, state: '' }
              return { owner, state: updateState(textOf(versions[owner]), row.version) }
            }

            let installedTotal = 0
            let updatableTotal = 0
            let unknownTotal = 0
            const claimed = new Set()
            for (const row of all) {
              const v = verdictOf(row)
              if (v.owner === '') continue
              claimed.add(v.owner.toLowerCase())
              installedTotal += 1
              if (v.state === 'update') updatableTotal += 1
              else if (v.state === 'unknown') unknownTotal += 1
            }
            // Unlisted bundles are also unknown. Other profile dependencies are not
            // necessarily plugins, so they must not inflate this count.
            const bundles = snapshot && Array.isArray(snapshot.bundles) ? snapshot.bundles : []
            for (const name of bundles) {
              if (!claimed.has(textOf(name).toLowerCase())) unknownTotal += 1
            }

            let rows = all
            if (category !== '') rows = rows.filter((r) => r.category === category)
            if (only === 'installed') rows = rows.filter((r) => installedOwner(r, maps) !== '')
            if (only === 'notinstalled') rows = rows.filter((r) => installedOwner(r, maps) === '')
            if (only === 'updatable') rows = rows.filter((r) => verdictOf(r).state === 'update')
            if (q !== '') {
              rows = rows.filter((r) =>
                r.name.toLowerCase().indexOf(q) >= 0 ||
                r.zh.toLowerCase().indexOf(q) >= 0 ||
                r.en.toLowerCase().indexOf(q) >= 0 ||
                r.owner.toLowerCase().indexOf(q) >= 0)
            }
            const matched = rows.length
            const sorted = rows.slice().sort((a, b) => {
              if (sort === 'downloads') return b.downloads - a.downloads
              if (sort === 'name') return a.name.localeCompare(b.name)
              if (sort === 'added') return b.added.localeCompare(a.added)
              return b.stars - a.stars
            })
            const page = sorted.slice(offset, offset + limit).map((r) => itemOf(r, installedOwner(r, maps), versions))

            sendJson(response, 200, {
              ok: true,
              payload: {
                items: page,
                categories: prepared.categories,
                count: page.length,
                total: numOf(summary.count) || all.length,
                matched,
                installedTotal,
                updatableTotal,
                unknownTotal,
                offset,
                sort,
                only,
                category,
                q,
                catalogFromCache: summary.fromCache === true,
                fetchedAt: numOf(summary.fetchedAt),
                catalogUpdated: textOf(summary.updated),
                source: textOf(summary.source),
                note: textOf(summary.note),
              },
            })
          } catch (e) {
            sendJson(response, 500, { ok: false, message: textOf(e && e.message) })
          }
        },
      }))

      disposes.push(host.webServer.register({
        kind: 'exact',
        path: ROUTE_INSTALL,
        handler: async (request, response) => {
          // THE route that most needs this guard: it runs pnpm. See foreignCaller.
          const foreign = foreignCaller(request)
          if (foreign !== '') {
            sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
            return
          }
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }
          try {
            if (!isJsonRequest(request)) {
              sendJson(response, 415, { ok: false, message: 'Content-Type 必须是 application/json' })
              return
            }
            const raw = await readBody(request)
            let body = {}
            try { body = raw === '' ? {} : JSON.parse(raw) } catch (e) { body = {} }
            const requestedSpec = safeSpec(body.install)
            if (requestedSpec === null) {
              sendJson(response, 400, { ok: false, message: '安装命令无法解析或不安全，已拒绝执行' })
              return
            }
            let spec = requestedSpec
            const update = body.update === true
            let forceUpdate = false
            if (update) {
              const catalog = readCatalog()
              const row = catalog.ok === true
                ? preparedCatalog(catalog.data, catalog.key).rows.find(candidate => candidate.install === body.install)
                : null
              if (row === null || row === undefined || versionParts(row.version) === null) {
                sendJson(response, 400, { ok: false, message: '目录中没有可用于更新的版本信息，请先重新获取目录' })
                return
              }
              spec = pinnedUpdateSpec(requestedSpec, row.version)
              if (spec === '') {
                // Git and other non-registry specs cannot take an npm version suffix.
                // Force pnpm to resolve the source again instead of reusing its lock.
                spec = requestedSpec
                forceUpdate = true
              }
            }
            if (installInProgress) {
              sendJson(response, 409, { ok: false, message: '已有插件正在安装，请等待完成后重试' })
              return
            }
            if (reloadInProgress) {
              sendJson(response, 409, { ok: false, message: '正在重载 profile，完成后再安装插件' })
              return
            }
            installInProgress = true
            try {
              const started = Date.now()
              const target = await resolveRegistryInstall(spec)
              spec = target.spec
              const helperArgs = ['install', spec, '--profile', profileName()]
              if (forceUpdate) helperArgs.push('--force', '1')
              const result = await runHelper(helperArgs, 900000)
              const took = Math.round((Date.now() - started) / 1000)
              // `install` prints no result marker, so the exit code is the verdict.
              if (result.ok === true || result.exitCode === 0) {
                // The badge must not stay stale for the TTL after a successful install.
                const refreshed = await refreshInstalled(true)
                if (refreshed.ok !== true) invalidateInstalled()
                if (target.version) {
                  const snapshot = refreshed.ok === true ? readInstalled() : null
                  const actual = snapshot && snapshot.versions ? snapshot.versions[target.name] : ''
                  if (actual !== target.version) {
                    sendJson(response, 500, {
                      ok: false, spec, seconds: took,
                      message: '安装未通过版本校验：期望 ' + target.version + '，实际 ' + (actual || '无法读取') + '。请重试安装。',
                      log: textOf(result.stdout).slice(-4000),
                    })
                    return
                  }
                }
                sendJson(response, 200, { ok: true, spec, seconds: took, log: textOf(result.stdout).slice(-4000) })
                return
              }
              const code = typeof result.exitCode === 'number' ? result.exitCode : null
              sendJson(response, 500, {
                ok: false,
                spec,
                seconds: took,
                message: code === null ? (result.message || '安装失败') : ('安装失败：pnpm 退出码 ' + String(code)),
                log: (textOf(result.stderr) + '\n' + textOf(result.stdout)).slice(-4000),
              })
            } finally {
              installInProgress = false
            }
          } catch (e) {
            sendJson(response, 500, { ok: false, message: textOf(e && e.message) })
          }
        },
      }))

      disposes.push(host.webServer.register({
        kind: 'exact',
        path: ROUTE_RELOAD,
        handler: async (request, response) => {
          const foreign = foreignCaller(request)
          if (foreign !== '') {
            sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
            return
          }
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }
          try {
            if (!isJsonRequest(request)) {
              sendJson(response, 415, { ok: false, message: 'Content-Type 必须是 application/json' })
              return
            }
            await readBody(request)
            if (installInProgress) {
              sendJson(response, 409, { ok: false, message: '正在安装插件，完成后再重载 profile' })
              return
            }
            if (reloadInProgress) {
              sendJson(response, 409, { ok: false, message: '已有一次 profile 重载在进行中' })
              return
            }
            // HMR is the supported way to apply a newly installed bundle without a
            // restart: it reads the same profile patches the launcher booted, replaces
            // changed modules, and reconciles new entries. Headless profiles disable
            // it; there the caller must restart DSH instead.
            const hmr = typeof host.get === 'function' ? host.get('hmr') : null
            if (!hmr || typeof hmr.runExclusive !== 'function' || typeof hmr.reconcileProfile !== 'function') {
              sendJson(response, 503, { ok: false, message: '当前 profile 未启用 HMR，无法一键重载；请重启 DSH。' })
              return
            }
            reloadInProgress = true
            try {
              // reconcileProfile throws unless it runs inside runExclusive: HMR uses
              // that transaction to serialize module replacement with its file watches.
              const result = await hmr.runExclusive(() => hmr.reconcileProfile())
              const refreshed = await refreshInstalled(true)
              if (refreshed.ok !== true) invalidateInstalled()
              sendJson(response, 200, {
                ok: true,
                warnings: result && Array.isArray(result.warnings) ? result.warnings : [],
                pending: result && Array.isArray(result.pending) ? result.pending : [],
                restartReason: result && result.restartReason ? String(result.restartReason) : '',
              })
            } finally {
              reloadInProgress = false
            }
          } catch (e) {
            sendJson(response, 500, { ok: false, message: '重载 profile 失败：' + textOf(e && e.message) })
          }
        },
      }))

      disposes.push(host.webServer.register({
        kind: 'exact',
        path: ROUTE_UNINSTALL,
        handler: async (request, response) => {
          // Removes files from the profile, so it carries the same cross-site guard
          // as install: no other origin may make this Host delete a package.
          const foreign = foreignCaller(request)
          if (foreign !== '') {
            sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
            return
          }
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }
          try {
            if (!isJsonRequest(request)) {
              sendJson(response, 415, { ok: false, message: 'Content-Type 必须是 application/json' })
              return
            }
            const raw = await readBody(request)
            let body = {}
            try { body = raw === '' ? {} : JSON.parse(raw) } catch (e) { body = {} }
            const name = safePackageName(body.name)
            if (name === null) {
              sendJson(response, 400, { ok: false, message: '包名不合法，已拒绝' })
              return
            }
            // Only a package this profile actually declares can be removed. Without
            // this the route would be a general "delete any name from node_modules"
            // lever; with it, the caller can undo an install and nothing else.
            const refreshedInstalled = await refreshInstalled(true)
            const snapshot = refreshedInstalled.ok === true ? readInstalled() : null
            const declared = snapshot !== null && snapshot.specs !== undefined && typeof snapshot.specs === 'object'
              ? snapshot.specs
              : null
            if (declared === null) {
              sendJson(response, 503, { ok: false, message: '无法读取已安装列表，已拒绝卸载' })
              return
            }
            if (Object.hasOwn(declared, name) !== true) {
              sendJson(response, 404, { ok: false, message: '该插件未安装在此 profile 中：' + name })
              return
            }
            if (installInProgress) {
              sendJson(response, 409, { ok: false, message: '已有插件正在安装，请等待完成后重试' })
              return
            }
            if (reloadInProgress) {
              sendJson(response, 409, { ok: false, message: '正在重载 profile，完成后再卸载插件' })
              return
            }
            installInProgress = true
            try {
              const started = Date.now()
              const result = await runHelper(['uninstall', name, '--profile', profileName()], 300000)
              const took = Math.round((Date.now() - started) / 1000)
              if (result.ok === true || result.exitCode === 0) {
                const refreshed = await refreshInstalled(true)
                if (refreshed.ok !== true) invalidateInstalled()
                // pnpm exits non-zero when the name was never a dependency; that is
                // reported as "not installed" rather than as a failed removal.
                sendJson(response, 200, { ok: true, name, seconds: took, log: textOf(result.stdout).slice(-4000) })
                return
              }
              const code = typeof result.exitCode === 'number' ? result.exitCode : null
              const log = textOf(result.stderr) + '\n' + textOf(result.stdout)
              const notThere = code === 4 || /not an installed dependency/.test(log)
              sendJson(response, notThere ? 404 : 500, {
                ok: false,
                name,
                seconds: took,
                message: notThere
                  ? ('该插件未安装在此 profile 中：' + name)
                  : (code === null ? (result.message || '卸载失败') : ('卸载失败：pnpm 退出码 ' + String(code))),
                log: log.slice(-4000),
              })
            } finally {
              installInProgress = false
            }
          } catch (e) {
            sendJson(response, 500, { ok: false, message: textOf(e && e.message) })
          }
        },
      }))

      disposes.push(host.webServer.register({
        kind: 'exact',
        path: ROUTE_IMAGE,
        handler: async (request, response) => {
          const foreign = foreignCaller(request)
          if (foreign !== '') {
            sendJson(response, 403, { ok: false, message: '已拒绝跨站请求：' + foreign })
            return
          }
          if (request.method !== 'GET' && request.method !== 'HEAD') {
            response.writeHead(405, { allow: 'GET, HEAD' })
            response.end()
            return
          }
          const url = new URL(request.url, 'http://127.0.0.1')
          const target = safeImageUrl(url.searchParams.get('url'))
          if (target === null) {
            sendJson(response, 400, { ok: false, message: '图片地址无效或不在允许的域名内' })
            return
          }
          const key = target.href
          let hit = cachedImage(key)
          if (hit === null) {
            // Try each candidate until one yields an image. A 404 from the mirror
            // (a ref jsDelivr cannot resolve, an unusual path shape) simply moves
            // on to the next attempt; only when every attempt has failed is the
            // failure cached, so a transient mirror outage does not disable the
            // card for the full failure TTL.
            const attempts = imageAttempts(key)
            const whys = []
            let stored = null
            for (const attempt of attempts) {
              const fetched = await httpsGetBuffer(attempt, MAX_IMAGE_BYTES, IMAGE_TIMEOUT_MS)
              if (fetched.ok !== true) {
                whys.push(fetched.why)
                continue
              }
              const type = sniffImageType(fetched.body) || textOf(fetched.contentType).split(';')[0].trim()
              // Only an image is ever re-served: a redirect to an HTML page must
              // not turn this route into a way to read an arbitrary web page.
              if (!type.startsWith('image/')) {
                whys.push('not-image')
                continue
              }
              storeImage(key, { ok: true, body: fetched.body, type })
              stored = cachedImage(key)
              break
            }
            if (stored === null) storeImage(key, { ok: false, why: whys.join(' / ') })
            hit = cachedImage(key)
          }
          if (hit === null || hit.ok !== true) {
            sendJson(response, 502, { ok: false, message: '图片无法读取：' + textOf(hit && hit.why) })
            return
          }
          const headers = {
            'content-type': hit.type,
            'content-length': String(hit.body.length),
            // Immutable per URL: a catalog URL names one commit or a moving HEAD
            // branch, and both change rarely enough for an hour to be safe.
            'cache-control': 'public, max-age=3600',
            'x-content-type-options': 'nosniff',
          }
          response.writeHead(200, headers)
          response.end(request.method === 'HEAD' ? undefined : hit.body)
        },
      }))

      return () => {
        for (const dispose of disposes) {
          try { dispose() } catch (e) { /* already gone */ }
        }
      }
    }, 'dsh-plugin-market-shots: http routes')
  })
}
