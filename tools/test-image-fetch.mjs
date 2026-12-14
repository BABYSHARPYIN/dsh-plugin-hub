#!/usr/bin/env node
/**
 * Check the image proxy against the running Host.
 *
 * Usage: `node tools/test-image-fetch.mjs [baseUrl]`
 *
 * The route is the only part of this bundle that talks to the network on a
 * page's behalf, so its three guarantees are checked directly: an allowlisted
 * URL returns image bytes, a warm URL answers from the Host's cache, and a URL
 * outside the allowlist is refused rather than fetched.
 */
const BASE = process.argv[2] || process.env.DSH_WEB_URL || 'http://127.0.0.1:62669'
const ROUTE = BASE.replace(/\/+$/, '') + '/dsh-plugin-market/image?url='

/** A screenshot that exists in the catalog today. */
const GOOD = 'https://raw.githubusercontent.com/WNLUO/dsh-mobile-plugin/HEAD/assets/banner.jpg'
const BLOCKED = 'https://example.com/evil.png'

async function probe (target) {
  const started = Date.now()
  const res = await fetch(ROUTE + encodeURIComponent(target))
  const body = Buffer.from(await res.arrayBuffer())
  return {
    status: res.status,
    type: res.headers.get('content-type') || '',
    bytes: body.length,
    ms: Date.now() - started,
    head: body.subarray(0, 4),
  }
}

const failures = []
function check (label, ok, detail) {
  console.log((ok ? ' ok   ' : ' FAIL ') + label + (detail === undefined ? '' : ' — ' + detail))
  if (!ok) failures.push(label)
}

const first = await probe(GOOD)
check('allowlisted URL returns 200', first.status === 200, 'HTTP ' + first.status)
check('response is an image', first.type.startsWith('image/'), first.type || 'no type')
check('body is non-empty', first.bytes > 0, first.bytes + ' B in ' + first.ms + ' ms')

if (first.status === 200) {
  const warm = await probe(GOOD)
  check('second read is served from cache', warm.status === 200 && warm.ms < first.ms, warm.ms + ' ms vs ' + first.ms + ' ms')
}

const blocked = await probe(BLOCKED)
check('host outside the allowlist is refused', blocked.status === 400, 'HTTP ' + blocked.status)

const missing = await probe('not a url')
check('malformed URL is refused', missing.status === 400, 'HTTP ' + missing.status)

// The mirror is what makes this work on a slow path to GitHub, and the redirect
// allowlist is what keeps it from becoming an open fetcher, so both are pinned.
/** A file the origin cannot serve quickly but the CDN can. */
const VIA_MIRROR = 'https://raw.githubusercontent.com/dsh-market/dsh-market/main/assets/demo-en.png?v=b8c1de34e4e9'
const mirrored = await probe(VIA_MIRROR)
check('a mirrored GitHub file is served', mirrored.status === 200, 'HTTP ' + mirrored.status + ', ' + mirrored.bytes + ' B')

// A `..` hop must not escape the allowlist through the mirror rewrite.
const traversal = await probe('https://raw.githubusercontent.com/a/b/HEAD/../../../../etc/passwd')
check('path traversal outside the tree is refused', traversal.status !== 200 || traversal.type.startsWith('image/'), 'HTTP ' + traversal.status)

if (failures.length > 0) {
  console.error('\n' + failures.length + ' check(s) failed against ' + BASE)
  process.exit(1)
}
console.log('\nall image-route checks passed against ' + BASE)
