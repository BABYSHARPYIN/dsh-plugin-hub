#!/usr/bin/env node
// Source contracts, NOT browser/React rendering or visual verification.
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
const source = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

test('PLUGIN HUB names sidebar, main view and both locale metadata titles', () => {
  assert.match(source, /label: 'PLUGIN HUB'/)
  assert.match(source, /className: 'dsxpm-page-title'[^\n]+\['PLUGIN HUB'\]/)
  for (const lang of ['zh','en']) assert.equal(JSON.parse(read('locale/' + lang + '.json')).meta.title, 'PLUGIN HUB')
  assert.match(pkg.description, /PLUGIN HUB/)
})
test('stable routes, slots and installation payload retained', () => {
  assert.equal(pkg.name, 'dsh-plugin-market-shots')
  for (const route of ['list','install','uninstall','reload','image?url=']) assert.ok(source.includes('/dsh-plugin-market/' + route))
  assert.match(source, /key: 'dsh-plugin-market'/)
  assert.match(source, /id: 'dsh-plugin-market'/)
  assert.match(source, /JSON.stringify\(\{ install: spec, name, version, update: update === true \}\)/)
  assert.match(source, /item.installedAs \|\| item.name/)
})
test('responsive card grid, scoped container queries and reduced-motion fallback', () => {
  assert.match(source, /grid-template-columns:repeat\(auto-fill,minmax\(min\(100%,/)
  assert.match(source, /container-type:inline-size/)
  assert.match(source, /@container/)
  assert.match(source, /prefers-reduced-motion:reduce/)
  assert.match(source, /:focus-visible/)
})
test('CSS colors use theme tokens, not literal light-only colors', () => {
  const css = source.slice(source.indexOf('const CSS ='), source.indexOf('function insertCss'))
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i)
})
test('search is named and ignores IME composition', () => {
  assert.match(source, /'aria-label': '搜索插件'/)
  assert.match(source, /isComposing/)
  for (const label of ['插件分类','排序方式','安装范围']) assert.ok(source.includes("'aria-label': '" + label + "'"))
})
test('segmented controls use pressed buttons instead of incomplete ARIA tabs', () => {
  assert.match(source, /'aria-pressed': tab === 'all'/)
  assert.doesNotMatch(source, /role: 'tab(?:list)?'/)
})
test('uninstall confirmation fails closed', () => {
  assert.match(source, /let go = false/)
  assert.doesNotMatch(source, /catch \(e\) \{ go = true \}/)
})
test('loading, errors and empty state are distinguishable', () => {
  assert.match(source, /'aria-busy': loading \|\| more/)
  assert.match(source, /role: 'alert'/)
  assert.match(source, /role: 'status'/)
  assert.match(source, /!loading && error === '' && list.length === 0/)
  assert.match(source, /dsxpm-skeleton/)
})
test('native modal dialog provides focus containment and returns focus', () => {
  assert.match(source, /showModal\(\)/)
  assert.match(source, /returnFocus\.focus\(\)/)
  assert.match(source, /'aria-label': '上一张截图'/)
  assert.match(source, /'aria-label': '下一张截图'/)
  assert.match(source, /onError: function \(\) \{ setFailed\(true\) \}/)
})
test('injected style has lifecycle cleanup', () => {
  assert.match(source, /return function \(\) \{ tag\.remove\(\) \}/)
})
test('sort participates in clear-filter state and loading blocks stale actions', () => {
  assert.match(source, /const filtersActive =[^\n]+sort !== 'stars'/)
  assert.match(source, /disabled: loading \|\| busy !== '' \|\| reloading/)
})
