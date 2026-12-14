#!/usr/bin/env node
// Observer lifecycle unit tests + source contracts; not DOM/React visual tests.
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
const source = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
function loadWatcher () {
  const start = source.indexOf('function watchMore (')
  assert.notEqual(start, -1, 'client needs the automatic sentinel watcher')
  return vm.runInNewContext('(' + source.slice(start, source.indexOf('    const CSS =', start)).trim() + ')')
}

test('near-bottom observation uses the actual scroll panel and disconnects stale callbacks', () => {
  const watchMore = loadWatcher()
  let callback, options, observed, disconnected = false, calls = 0
  const root = {}
  const target = { closest: () => root }
  class Observer {
    constructor (cb, opts) { callback = cb; options = opts }
    observe (el) { observed = el }
    disconnect () { disconnected = true }
  }
  const cleanup = watchMore(target, () => calls++, { IntersectionObserver: Observer })
  assert.equal(options.root, root)
  assert.equal(options.rootMargin, '600px 0px')
  assert.equal(observed, target)
  callback([{ target, isIntersecting: false }])
  assert.equal(calls, 0)
  callback([{ target, isIntersecting: true }])
  assert.equal(calls, 1)
  cleanup()
  assert.equal(disconnected, true)
  callback([{ target, isIntersecting: true }])
  assert.equal(calls, 1)
})

test('without IntersectionObserver, scroll/resize checks load near bottom and clean up', () => {
  const watchMore = loadWatcher()
  let bottom = 2000, calls = 0
  const events = new Map(), windowEvents = new Map()
  const root = {
    getBoundingClientRect: () => ({ bottom: 500 }),
    addEventListener: (type, fn) => events.set(type, fn),
    removeEventListener: (type, fn) => { assert.equal(events.get(type), fn); events.delete(type) },
  }
  const target = { closest: () => root, getBoundingClientRect: () => ({ top: bottom }) }
  const env = {
    addEventListener: (type, fn) => windowEvents.set(type, fn),
    removeEventListener: (type, fn) => { assert.equal(windowEvents.get(type), fn); windowEvents.delete(type) },
  }
  const cleanup = watchMore(target, () => calls++, env)
  assert.equal(calls, 0)
  bottom = 1000
  events.get('scroll')()
  assert.equal(calls, 1)
  cleanup()
  assert.equal(events.size, 0)
  assert.equal(windowEvents.size, 0)
})

test('append is single-flight, stale guarded, stops on empty pages, retries in place', () => {
  assert.match(source, /if \(append && requestPending\.current\) return/)
  assert.match(source, /requestPending\.current = true/)
  assert.match(source, /if \(myId !== latest\.current\.seq\) return/)
  assert.match(source, /items\.length === 0/)
  assert.match(source, /setTotal\(offset\)/)
  assert.match(source, /watchMore\(moreTarget\.current/)
  assert.match(source, /\[query, loading, more, error, list\.length, total\]/)
  assert.match(source, /query\(list\.length, true, false\)/)
  assert.match(source, /重试加载更多/)
  assert.doesNotMatch(source, /加载更多（还剩/)
  assert.match(source, /已显示全部/)
  assert.match(source, /latest\.current\.seq \+= 1/)
})

test('real query callback serializes appends and ignores stale filter responses', async () => {
  const start = source.indexOf('function (offset, append, bypass) {')
  assert.notEqual(start, -1)
  const code = source.slice(start, source.indexOf('}, [])', start) + 1)
  const pending = [], state = { list: [{ name: 'first' }] }
  const context = {
    latest: { current: { category: '', q: '', sort: 'stars', only: 'all', seq: 0 } },
    requestPending: { current: false },
    getList: options => new Promise((resolve, reject) => pending.push({ options, resolve, reject })),
    age: () => 'now',
  }
  for (const name of ['More', 'Loading', 'Error', 'Detail', 'List', 'Cats', 'Total', 'InstalledTotal', 'UpdatableTotal', 'UnknownTotal', 'SaveAge', 'Meta', 'SrcNote']) {
    const key = name[0].toLowerCase() + name.slice(1)
    context['set' + name] = value => { state[key] = typeof value === 'function' ? value(state[key]) : value }
  }
  const query = vm.runInNewContext('(' + code + ')', context)
  query(1, true, false)
  query(1, true, false)
  assert.equal(pending.length, 1, 'repeated observer callbacks start only one append')
  query(0, false, false)
  assert.equal(pending.length, 2, 'filter reload supersedes an append')
  pending[0].resolve({ ok: true, payload: { items: [{ name: 'stale' }], matched: 3 } })
  await Promise.resolve()
  assert.equal(state.list.length, 0)
  assert.equal(context.requestPending.current, true, 'old request cannot unlock new one')
  pending[1].resolve({ ok: true, payload: { items: [{ name: 'fresh' }], matched: 3 } })
  await Promise.resolve()
  assert.equal(state.list[0].name, 'fresh')
  assert.equal(context.requestPending.current, false)
  query(1, true, false)
  pending[2].reject(new Error('offline'))
  await Promise.resolve()
  assert.equal(state.list[0].name, 'fresh', 'append failure preserves previous cards')
  assert.match(state.error, /offline/)
  assert.equal(context.requestPending.current, false)
  query(1, true, false)
  assert.equal(pending[3].options.offset, 1, 'retry keeps the current offset')
  pending[3].resolve({ ok: true, payload: { items: [], matched: 3 } })
  await Promise.resolve()
  assert.equal(state.total, 1, 'empty pages stop subsequent automatic loading')
})
