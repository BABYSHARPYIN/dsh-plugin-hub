import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, readdirSync, openSync, closeSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { gunzipSync } from 'node:zlib'
import https from 'node:https'

const MARKER = '__MARKET_JSON__'
// WHY THE NPM TARBALL AND NOT THE SITE'S plugins.json: the site serves the SAME
// catalog, but this bundle needs each entry's `screenshots` (and `icon`), and the
// npm package is the only copy that reliably answers fast. The site host took
// 60 s and the jsDelivr copy 120 s on the network this was built on, for the
// same JSON; the registry tarball takes about 5 s and is the canonical publish.
const CATALOG_URL = 'https://awesome-dsh-plugin.com/plugins.json'
const MIRROR = 'https://gh-proxy.com/'
const CDN = 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog@latest/plugins.json'
const NPM_REGISTRY = 'https://registry.npmjs.org'
const NPM_MIRROR = 'https://registry.npmmirror.com'
const PACKAGE_NAME = 'dsh-plugin-catalog'
/** Ceiling on any single HTTP read, so a hostile or broken source cannot fill memory. */
const MAX_HTTP_BYTES = 64 * 1024 * 1024
const CACHE_MS = 3600000
const PROFILE_DEFAULT = process.env.DSH_PROFILE || 'web'

const HOME = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh')
const STATE_DIR = process.env.DSH_MARKET_DIR || join(HOME, '.dsh-plugin-market')
const CATALOG_PATH = join(STATE_DIR, 'catalog.json')

function parseArgs(argv) {
  const flags = {}
  const rest = []
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a.slice(0, 2) === '--') { flags[a.slice(2)] = argv[i + 1]; i += 1 } else rest.push(a)
  }
  return { flags, rest }
}

const parsed = parseArgs(process.argv.slice(2))
const flags = parsed.flags
const action = parsed.rest[0] || ''

const out = (value) => console.log(MARKER + JSON.stringify(value))

function ensureDir() {
  try {
    if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true })
    return true
  } catch (e) {
    return false
  }
}

/**
 * One catalog entry, reduced to what a card draws.
 *
 * `screenshots` and `icon` are kept because the card shows the plugin's own
 * preview: the catalog carries them for 3 619 of 15 082 entries, and dropping
 * them here is what made every card text-only.
 */
function slim(p) {
  const d = p.description && typeof p.description === 'object' ? p.description : { zh: p.description || '', en: '' }
  const shots = Array.isArray(p.screenshots) ? p.screenshots : []
  return {
    name: p.name || '',
    owner: p.owner || '',
    url: p.url || '',
    page: p.page || '',
    category: p.category || '',
    zh: (d.zh || '').slice(0, 300),
    en: (d.en || '').slice(0, 300),
    npm: p.npm || '',
    version: p.version || '',
    stars: typeof p.stars === 'number' ? p.stars : 0,
    downloads: typeof p.downloads === 'number' ? p.downloads : 0,
    install: p.install || '',
    added: p.added || '',
    icon: typeof p.icon === 'string' ? p.icon : '',
    screenshots: shots.filter((u) => typeof u === 'string' && u !== '').slice(0, 4),
  }
}

/**
 * One HTTP GET, streaming into a Buffer.
 *
 * WHY NOT global fetch: on the network this was built on, `fetch().arrayBuffer()`
 * pulled the 7 MB catalog tarball in ~54 s while `https.get` streaming the same
 * bytes took ~6 s. Node's fetch buffers through a different path, and the whole
 * market's first paint waited on it.
 *
 * @param {string} url - absolute http(s) URL.
 * @param {object} [opts] - `accept`, an Accept header value; `timeoutMs`.
 * @returns {{status: number, buf: Buffer}} the response, redirects followed.
 */
function httpGet(url, opts = {}) {
  const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 60000
  const accept = typeof opts.accept === 'string' ? opts.accept : 'application/json, */*'
  return new Promise((resolve, reject) => {
    const go = (target, hops) => {
      let settled = false
      const fail = (why) => {
        if (settled) return
        settled = true
        reject(new Error(why))
      }
      const req = https.get(target, {
        headers: { 'user-agent': 'dsh-plugin-market-shots', accept, 'accept-encoding': 'identity' },
        timeout: timeoutMs,
      }, (res) => {
        const status = typeof res.statusCode === 'number' ? res.statusCode : 0
        const location = res.headers.location
        if (status >= 300 && status < 400 && typeof location === 'string' && hops < 5) {
          res.resume()
          settled = true
          go(new URL(location, target).href, hops + 1)
          return
        }
        const chunks = []
        let total = 0
        res.on('data', (chunk) => {
          total += chunk.length
          if (total > MAX_HTTP_BYTES) {
            req.destroy()
            fail('response too large')
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          if (settled) return
          settled = true
          resolve({ status, buf: Buffer.concat(chunks) })
        })
        res.on('error', (e) => fail(e.message))
      })
      req.on('timeout', () => { req.destroy(); fail('timeout') })
      req.on('error', (e) => fail(e.message))
    }
    go(url, 0)
  })
}

async function getJson(url) {
  let got
  try {
    got = await httpGet(url)
  } catch (e) {
    return { ok: false, why: (e && e.message) || 'net' }
  }
  if (got.status !== 200) return { ok: false, why: 'http' + got.status }
  try {
    return { ok: true, data: JSON.parse(got.buf.toString('utf8')) }
  } catch (e) {
    return { ok: false, why: 'bad-json' }
  }
}

function parseJson(buffer) {
  try {
    return { ok: true, data: JSON.parse(buffer.toString('utf8')) }
  } catch (e) {
    return { ok: false, why: 'bad-json' }
  }
}

/** The `plugins.json` member of a gzipped npm tarball. */
const CATALOG_MEMBER = 'package/plugins.json'

/**
 * Read the catalog from the `dsh-plugin-catalog` npm tarball.
 *
 * The package ships `plugins.json` (22 MB raw, 7 MB gzipped) as its only data
 * member. It is read here with `zlib.gunzipSync` and a minimal tar walk rather
 * than through npm or pnpm: the helper runs on the bare Node process and must
 * not depend on a package manager being on PATH.
 *
 * @param {string} registry - registry base URL, without a trailing slash.
 * @returns the members' JSON bytes plus the catalog version, or a reason.
 */
async function getCatalogTarball(registry) {
  // The registry root only: the package name is appended here, once.
  const meta = await getJson(registry.replace(/\/+$/, '') + '/' + PACKAGE_NAME)
  if (!meta.ok) return { ok: false, why: meta.why }
  const latest = (meta.data['dist-tags'] || {}).latest
  const entry = typeof latest === 'string' ? (meta.data.versions || {})[latest] : undefined
  const tarball = entry && entry.dist ? entry.dist.tarball : ''
  if (typeof tarball !== 'string' || !/^https?:/.test(tarball)) return { ok: false, why: 'no-tarball' }
  let got
  try {
    got = await httpGet(tarball, { accept: 'application/octet-stream', timeoutMs: 180000 })
  } catch (e) {
    return { ok: false, why: (e && e.message) || 'net' }
  }
  if (got.status !== 200) return { ok: false, why: 'tarball-http' + got.status }
  let tar
  try {
    tar = gunzipSync(got.buf)
  } catch (e) {
    return { ok: false, why: 'bad-gzip' }
  }
  const member = untarMember(tar, CATALOG_MEMBER)
  if (member === null) return { ok: false, why: 'no-member' }
  return { ok: true, bytes: member, version: typeof latest === 'string' ? latest : '' }
}

/**
 * One member's bytes out of an inflated tar stream, or `null`.
 *
 * A tar header is 512 bytes: the name at 0, the octal size at 124, and the
 * payload at the next 512-byte boundary, padded up to a 512 multiple. Only
 * regular files are walked, which is all an npm package holds.
 * @param {Buffer} tar - the inflated tar stream.
 * @param {string} wanted - the exact member path.
 * @returns {Buffer | null} the member, or null when the archive ends without it.
 */
function untarMember(tar, wanted) {
  let at = 0
  while (at + 512 <= tar.length) {
    const name = tar.toString('utf8', at, at + 100).replace(/\0.*$/, '')
    if (name === '') return null
    const sizeText = tar.toString('utf8', at + 124, at + 136).replace(/\0.*$/, '').trim()
    const size = parseInt(sizeText, 8)
    if (!isFinite(size) || size < 0) return null
    const bodyAt = at + 512
    if (name === wanted) return tar.subarray(bodyAt, bodyAt + size)
    at = bodyAt + Math.ceil(size / 512) * 512
  }
  return null
}

async function fetchCatalog() {
  const custom = flags.url === undefined ? '' : String(flags.url).trim()
  const requested = custom !== '' ? custom : CATALOG_URL

  // The npm package is tried FIRST: it is the canonical publish of this exact
  // JSON, it answers in seconds where the site and its CDN took 60–120 s on the
  // network this was built on, and it is the copy that carries `screenshots`.
  const attempts = custom === '' ? [{ name: 'npm-tarball', url: 'tgz:' + NPM_REGISTRY }] : []
  attempts.push({ name: 'official', url: requested })
  if (MIRROR !== '') attempts.push({ name: 'mirror', url: MIRROR + requested })
  if (CDN !== '') attempts.push({ name: 'cdn', url: CDN })
  if (custom === '') attempts.push({ name: 'npm-tarball-mirror', url: 'tgz:' + NPM_MIRROR })

  const tried = []
  for (const attempt of attempts) {
    try {
      let data = null
      let version = ''
      if (attempt.url.slice(0, 4) === 'tgz:') {
        const got = await getCatalogTarball(attempt.url.slice(4))
        if (!got.ok) { tried.push(attempt.name + '=' + got.why); continue }
        const file = parseJson(got.bytes)
        if (!file.ok) { tried.push(attempt.name + '=' + file.why); continue }
        data = file.data
        version = got.version
      } else {
        const got = await getJson(attempt.url)
        if (!got.ok) { tried.push(attempt.name + '=' + got.why); continue }
        data = got.data
        version = (data && data.updated) || ''
      }
      if (!data || !Array.isArray(data.plugins)) { tried.push(attempt.name + '=bad-shape'); continue }

      const payload = {
        version,
        updated: data.updated || '',
        fetchedAt: Date.now(),
        categories: data.categories || {},
        plugins: data.plugins.map(slim),
      }
      if (!ensureDir()) { tried.push(attempt.name + '=no-state-dir'); continue }
      writeFileSync(CATALOG_PATH, JSON.stringify(payload))
      return {
        ok: true, source: attempt.name, tried, version, updated: payload.updated,
        count: payload.plugins.length, path: CATALOG_PATH, bytes: statSync(CATALOG_PATH).size,
      }
    } catch (e) {
      tried.push(attempt.name + '=' + (e && e.message ? e.message : 'error'))
    }
  }
  return { ok: false, tried }
}

function loadCache() {
  try {
    if (!existsSync(CATALOG_PATH)) return null
    const j = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'))
    if (!j || !Array.isArray(j.plugins)) return null
    return j
  } catch (e) {
    return null
  }
}

async function doCatalog() {
  const force = String(flags.force || '') === '1'
  let cache = loadCache()
  const ageMs = cache ? Date.now() - (cache.fetchedAt || 0) : Infinity
  const isFresh = cache && !force && ageMs < CACHE_MS
  let note = ''
  let source = 'local'
  let tried = []
  let bytes = 0

  if (!isFresh) {
    const got = await fetchCatalog()
    tried = got.tried || []
    if (got.ok) {
      source = got.source
      bytes = got.bytes
      cache = loadCache()
    } else if (cache) {

      source = 'local'
      note = '目录重新获取失败，继续使用本地目录（已保存 ' + Math.round(ageMs / 60000) + ' 分钟；' + tried.join(' | ') + '）'
    } else {
      return { ok: false, message: '无法获取插件目录：' + tried.join(' | ') }
    }
  }
  if (!cache) cache = loadCache()
  if (!cache) return { ok: false, message: '目录缓存不可读' }
  try { bytes = statSync(CATALOG_PATH).size } catch (e) { bytes = 0 }
  return {
    ok: true, source, tried, fromCache: !!isFresh, version: cache.version || '',
    updated: cache.updated || '', fetchedAt: cache.fetchedAt || 0,
    ageMs: isFinite(ageMs) ? ageMs : 0, count: (cache.plugins || []).length,
    path: CATALOG_PATH, bytes, note,
  }
}

function doInstalled() {
  const profile = flags.profile || PROFILE_DEFAULT
  const profileDir = join(HOME, 'profiles', profile)
  const pkgPath = join(profileDir, 'package.json')
  if (!existsSync(pkgPath)) return { ok: false, message: '没有找到 profile：' + profileDir }
  let manifest = {}
  try {
    manifest = JSON.parse(readFileSync(pkgPath, 'utf8'))
  } catch (e) {
    return { ok: false, message: 'profile package.json 解析失败：' + (e && e.message) }
  }

  const deps = manifest.dependencies || {}
  const specs = {}
  for (const name of Object.keys(deps)) specs[name] = typeof deps[name] === 'string' ? deps[name] : name

  const dirNames = []
  const nm = join(profileDir, 'node_modules')
  try {
    for (const entry of readdirSync(nm, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (entry.name.slice(0, 1) === '.') continue
      if (entry.name.slice(0, 1) === '@') {
        try {
          for (const sub of readdirSync(join(nm, entry.name), { withFileTypes: true })) {
            if (sub.isDirectory()) dirNames.push(entry.name + '/' + sub.name)
          }
        } catch (e) {  }
      } else {
        dirNames.push(entry.name)
      }
    }
  } catch (e) {  }

  const bundles = (manifest.dsh && manifest.dsh.profile && manifest.dsh.profile.bundles) || []

  const versions = {}
  for (const name of Object.keys(deps).concat(bundles)) {
    if (versions[name] !== undefined) continue
    try {
      const m = JSON.parse(readFileSync(join(nm, name, 'package.json'), 'utf8'))
      if (m && typeof m.version === 'string' && m.version !== '') versions[name] = m.version
    } catch (e) {  }
  }

  const payload = {
    profile,
    profileDir,
    generatedAt: Date.now(),
    bundles,
    specs,
    dirNames,
    versions,
  }
  if (!ensureDir()) return { ok: false, message: '无法创建状态目录' }
  const installedPath = join(STATE_DIR, 'installed', encodeURIComponent(profile) + '.json')
  mkdirSync(dirname(installedPath), { recursive: true })
  writeFileSync(installedPath, JSON.stringify(payload))
  return {
    ok: true, profile, specCount: Object.keys(specs).length, dirCount: dirNames.length,
    versionCount: Object.keys(versions).length,
    path: installedPath, specs: Object.keys(specs),
  }
}

function modulesYaml(profileDir) {
  try {
    return readFileSync(join(profileDir, 'node_modules', '.modules.yaml'), 'utf8')
  } catch (e) {
    return ''
  }
}

function readJsonEnv(name, fallback) {
  try {
    const value = process.env[name]
    return value === undefined || value === '' ? fallback : JSON.parse(value)
  } catch (e) {
    return fallback
  }
}

function packageManager() {
  const command = process.env.DSH_PACKAGE_MANAGER_COMMAND
  if (typeof command === 'string' && command !== '') {
    const args = readJsonEnv('DSH_PACKAGE_MANAGER_ARGS', [])
    const extraEnv = readJsonEnv('DSH_PACKAGE_MANAGER_ENV', {})
    return {
      command,
      args: Array.isArray(args) ? args : [],
      env: Object.assign({}, process.env, extraEnv && typeof extraEnv === 'object' ? extraEnv : {}),
    }
  }
  const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (!existsSync(npmCli)) return null
  return {
    command: process.execPath,
    args: [npmCli, 'exec', '--yes'],
    env: Object.assign({}, process.env),
    npmCli,
  }
}

/**
 * The pnpm major version this profile was created with.
 *
 * Pinning the same major avoids a lockfile rewrite (and the version drift that
 * comes with it) when the marketplace runs pnpm for a profile the shell made.
 */
function pnpmSpec(profileDir) {
  const major = /pnpm@(\d+)\./.exec(modulesYaml(profileDir))
  return major === null ? 'pnpm' : 'pnpm@' + major[1]
}

function installTargetNames(spec, before, after) {
  const npm = /^(@[^/\s]+\/[^@\s]+|[^@/:\s]+)(?:@[^\s]+)?$/.exec(spec)
  const npmName = npm ? npm[1] : ''
  const repoOf = value => {
    const match = /^(?:github:|(?:git\+)?https:\/\/github\.com\/|git@github\.com:)?([^@/:]+\/[^/#?]+)(?:[#?].*)?$/.exec(value)
    if (!match) return ''
    const subdir = /(?:#|&)path:([^&]+)/.exec(value)
    return match[1].replace(/\.git$/i, '').toLowerCase() + (subdir ? '#path:' + subdir[1] : '')
  }
  const repo = repoOf(spec)
  const oldDeps = before.dependencies || {}
  return Object.keys(after.dependencies || {}).filter(name =>
    !Object.hasOwn(oldDeps, name) || name === npmName ||
    (repo !== '' && repoOf(after.dependencies[name]) === repo))
}

function doInstall() {
  const spec = parsed.rest[1] || ''
  const profile = flags.profile || PROFILE_DEFAULT
  const forceUpdate = String(flags.force || '') === '1'
  const profileDir = join(HOME, 'profiles', profile)
  if (!existsSync(join(profileDir, 'package.json'))) {
    console.error('market: no profile at ' + profileDir)
    process.exit(2)
  }
  if (spec === '') {
    console.error('market: no spec')
    process.exit(2)
  }
  const manager = packageManager()
  if (manager === null) {
    console.error('market: no usable package manager was provided by DSH and npm-cli.js is unavailable')
    process.exit(3)
  }
  const manifestPath = join(profileDir, 'package.json')
  const before = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const beforeDeps = new Set(Object.keys(before.dependencies || {}))

  const env = Object.assign({}, process.env, {
    npm_config_yes: 'true',
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',

    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'url.https://github.com/.insteadOf',
    GIT_CONFIG_VALUE_0: 'git+ssh://git@github.com/',
  })

  const baseArgs = ['add', spec, '-w', '--dir', profileDir]
  const updateArgs = forceUpdate ? ['--force'] : []

  function runPnpm (extraArgs) {
    if (!ensureDir()) return { status: 1, error: null, output: '无法创建状态目录' }
    const runDir = join(STATE_DIR, '.runs')
    let ofd = 0
    let efd = 0
    const tag = 'install-' + Date.now() + '-' + process.pid
    const outPath = join(runDir, tag + '.out')
    const errPath = join(runDir, tag + '.err')
    try {
      mkdirSync(runDir, { recursive: true })
      ofd = openSync(outPath, 'w')
      efd = openSync(errPath, 'w')
    } catch (e) {
      if (ofd !== 0) closeSync(ofd)
      if (efd !== 0) closeSync(efd)
      return { status: 1, error: null, output: '无法创建运行目录：' + (e && e.message) }
    }
    let r
    try {

      const commandArgs = manager.npmCli
        ? manager.args.concat(['--package=' + pnpmSpec(profileDir), '--', 'pnpm'])
        : manager.args
      r = spawnSync(
        manager.command,
        commandArgs.concat(baseArgs).concat(extraArgs || []),
        { cwd: profileDir, stdio: ['ignore', ofd, efd], env: Object.assign({}, env, manager.env) },
      )
    } finally {
      closeSync(ofd)
      closeSync(efd)
    }
    const read = (p) => { try { return readFileSync(p, 'utf8') } catch (e) { return '' } }
    const output = read(outPath) + read(errPath)
    try { rmSync(outPath, { force: true }) } catch (e) {  }
    try { rmSync(errPath, { force: true }) } catch (e) {  }
    return { status: r.status, error: r.error, output }
  }

  let result = runPnpm(updateArgs)

  if (result.error === null || result.error === undefined) {
    if (result.status !== 0 && result.output.includes('ERR_PNPM_IGNORED_BUILDS')) {
      console.log('market: pnpm refused because a dependency has an unreviewed build script.')
      console.log('market: retrying with --ignore-scripts (nothing gets built, nothing is approved).')
      console.log('market: to build such a package deliberately, run `pnpm approve-builds` in the profile.')
      const retry = runPnpm(updateArgs.concat(['--ignore-scripts']))
      result = { status: retry.status, error: retry.error, output: result.output + '\n' + retry.output }
    }
  }

  if (result.output !== '') console.log(result.output)
  if (result.error) {
    console.error('market: spawn failed: ' + result.error.message)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status === null ? 1 : result.status)

  const after = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const bundles = (after.dsh && after.dsh.profile && after.dsh.profile.bundles) || []
  let changed = false
  for (const name of installTargetNames(spec, before, after)) {
    let isBundle = false
    try {
      const m = JSON.parse(readFileSync(join(profileDir, 'node_modules', name, 'package.json'), 'utf8'))
      isBundle = !!(m.dsh && m.dsh.bundle)
    } catch (e) {
      isBundle = false
    }
    if (isBundle && bundles.indexOf(name) < 0) {
      bundles.push(name)
      changed = true
    }
  }
  if (changed) {
    after.dsh = Object.assign({}, after.dsh, {
      profile: Object.assign({}, after.dsh && after.dsh.profile, { bundles }),
    })
    writeFileSync(manifestPath, JSON.stringify(after, null, 2) + '\n')
    console.log('market: updated dsh.profile.bundles')
  }
  const added = Object.keys(after.dependencies || {}).filter((n) => !beforeDeps.has(n))
  console.log('market: installed=[' + added.join(', ') + ']')
  console.log('market: bundles=[' + bundles.join(', ') + ']')
  process.exit(0)
}

/**
 * Remove one installed package from the profile.
 *
 * WHY BOTH STEPS: `pnpm remove` only drops `dependencies`; the profile's
 * `dsh.profile.bundles` list is what actually makes DSH load a bundle, so a
 * package left in that list stays active (and fails to resolve) after removal.
 * The list is therefore pruned in the same pass, and only for the package being
 * removed — an unrelated bundle name is never touched.
 */
function doUninstall() {
  const name = parsed.rest[1] || ''
  const profile = flags.profile || PROFILE_DEFAULT
  const profileDir = join(HOME, 'profiles', profile)
  const manifestPath = join(profileDir, 'package.json')
  if (!existsSync(manifestPath)) {
    console.error('market: no profile at ' + profileDir)
    process.exit(2)
  }
  if (name === '') {
    console.error('market: no package name')
    process.exit(2)
  }
  // The name arrives from a browser request, so it is validated against the
  // profile's own dependency list rather than trusted as an argument. This also
  // blocks a crafted name (`../..`, a flag, a second package) from reaching pnpm.
  let before
  try {
    before = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (e) {
    console.error('market: profile package.json is unreadable: ' + (e && e.message))
    process.exit(2)
  }
  const deps = before.dependencies || {}
  if (!Object.hasOwn(deps, name)) {
    console.error('market: not an installed dependency: ' + name)
    process.exit(4)
  }
  const manager = packageManager()
  if (manager === null) {
    console.error('market: no usable package manager was provided by DSH and npm-cli.js is unavailable')
    process.exit(3)
  }

  const env = Object.assign({}, process.env, {
    npm_config_yes: 'true',
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
  })

  function runPnpm (extraArgs) {
    if (!ensureDir()) return { status: 1, error: null, output: '无法创建状态目录' }
    const runDir = join(STATE_DIR, '.runs')
    let ofd = 0
    let efd = 0
    const tag = 'uninstall-' + Date.now() + '-' + process.pid
    const outPath = join(runDir, tag + '.out')
    const errPath = join(runDir, tag + '.err')
    try {
      mkdirSync(runDir, { recursive: true })
      ofd = openSync(outPath, 'w')
      efd = openSync(errPath, 'w')
    } catch (e) {
      if (ofd !== 0) closeSync(ofd)
      if (efd !== 0) closeSync(efd)
      return { status: 1, error: null, output: '无法创建运行目录：' + (e && e.message) }
    }
    let r
    try {
      const commandArgs = manager.npmCli
        ? manager.args.concat(['--package=' + pnpmSpec(profileDir), '--', 'pnpm'])
        : manager.args
      // `--dir` plus an explicit name: no spec syntax, so nothing here can be
      // reinterpreted as a version, a range, or a git source.
      r = spawnSync(
        manager.command,
        commandArgs.concat(['remove', name, '-w', '--dir', profileDir]).concat(extraArgs || []),
        { cwd: profileDir, stdio: ['ignore', ofd, efd], env: Object.assign({}, env, manager.env) },
      )
    } finally {
      closeSync(ofd)
      closeSync(efd)
    }
    const read = (p) => { try { return readFileSync(p, 'utf8') } catch (e) { return '' } }
    const output = read(outPath) + read(errPath)
    try { rmSync(outPath, { force: true }) } catch (e) {  }
    try { rmSync(errPath, { force: true }) } catch (e) {  }
    return { status: r.status, error: r.error, output }
  }

  const result = runPnpm([])
  if (result.output !== '') console.log(result.output)
  if (result.error) {
    console.error('market: spawn failed: ' + result.error.message)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status === null ? 1 : result.status)

  const after = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const bundles = (after.dsh && after.dsh.profile && after.dsh.profile.bundles) || []
  const kept = bundles.filter((b) => b !== name)
  if (kept.length !== bundles.length) {
    after.dsh = Object.assign({}, after.dsh, {
      profile: Object.assign({}, after.dsh && after.dsh.profile, { bundles: kept }),
    })
    writeFileSync(manifestPath, JSON.stringify(after, null, 2) + '\n')
    console.log('market: removed ' + name + ' from dsh.profile.bundles')
  }
  console.log('market: uninstalled=[' + name + ']')
  console.log('market: bundles=[' + kept.join(', ') + ']')
  process.exit(0)
}

if (action === 'catalog') {
  out(await doCatalog())
} else if (action === 'installed') {
  out(doInstalled())
} else if (action === 'install') {
  doInstall()
} else if (action === 'uninstall') {
  doUninstall()
} else {
  console.error('market: unknown action')
  process.exit(2)
}
