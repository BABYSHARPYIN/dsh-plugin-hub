/**
 * dsh-plugin-market-shots browser half.
 *
 * A DSH client bundle: the shell's module loader runs this file, which only
 * registers a factory. The factory returns a Cordis plugin (`inject` + `apply`)
 * whose `apply` registers a left-sidebar entry and its matching main view.
 *
 * Differences from the dynamic-plugin form of this UI, all forced by the bundle
 * contract:
 *   - React arrives through `require("react")`, not as an injected global.
 *   - The slot service arrives as a Cordis service (`ctx.slots`), not `ctx.get`.
 *   - There is no package-private `host.call`; the host half is reached over its
 *     three HTTP routes instead (see index.js for why).
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-market-shots',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')

    const API_LIST = '/dsh-plugin-market/list'
    const API_INSTALL = '/dsh-plugin-market/install'
    const API_UNINSTALL = '/dsh-plugin-market/uninstall'
    const API_RELOAD = '/dsh-plugin-market/reload'
    const API_IMAGE = '/dsh-plugin-market/image?url='
    const PAGE = 100
    const LIST_URL = 'https://github.com/awesome-dsh-plugin/awesome-dsh-plugin'
    const SRC_URL = 'https://awesome-dsh-plugin.com/plugins.json'

    /**
     * One catalog image through the Host's proxy.
     *
     * The page talks to the Host rather than to `raw.githubusercontent.com`
     * directly because the Host keeps fetched bytes: the catalog carries
     * screenshots for 3 619 of 15 082 entries, and a page that hit GitHub per
     * card would pay the same slow read on every render.
     */
    function imageUrl (source) {
      if (typeof source !== 'string' || source === '') return ''
      return API_IMAGE + encodeURIComponent(source)
    }

    // Isolated lifecycle helper: no React/DOM rendering needed to test it.
    function watchMore (target, load, env) {
      if (!target) return function () {}
      const root = target.closest('.dsxpm-page-scroll')
      let active = true
      if (typeof env.IntersectionObserver === 'function') {
        const observer = new env.IntersectionObserver(function (entries) {
          if (active && entries.some(entry => entry.target === target && entry.isIntersecting)) load()
        }, { root, rootMargin: '600px 0px' })
        observer.observe(target)
        return function () { active = false; observer.disconnect() }
      }
      const scroll = root || env
      function check () {
        const bottom = root ? root.getBoundingClientRect().bottom : env.innerHeight
        if (active && target.getBoundingClientRect().top <= bottom + 600) load()
      }
      scroll.addEventListener('scroll', check, { passive: true })
      env.addEventListener('resize', check)
      check()
      return function () {
        active = false
        scroll.removeEventListener('scroll', check)
        env.removeEventListener('resize', check)
      }
    }

    const CSS = `
.dsxpm-page{height:100%;min-height:0;min-width:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",sans-serif;container-type:inline-size}
.dsxpm-page *,.dsxpm-viewer *{box-sizing:border-box}
.dsxpm-page-scroll{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain}
.dsxpm-page-content{width:100%;max-width:1600px;margin:0 auto;padding:24px clamp(16px,2.5vw,32px) 40px}
.dsxpm-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;margin-bottom:20px}
.dsxpm-eyebrow{font-size:11px;letter-spacing:.14em;font-weight:650;color:var(--dsw-alias-label-secondary);margin:0 0 8px}
.dsxpm-page-title{font-size:clamp(28px,4vw,36px);letter-spacing:-.055em;line-height:1.08;font-weight:750;margin:0}
.dsxpm-intro{color:var(--dsw-alias-label-secondary);font-size:14px;line-height:1.6;margin:10px 0 0;max-width:540px;text-wrap:pretty}
.dsxpm-brand-mark{display:flex;align-items:center;justify-content:center;width:48px;height:48px;flex-shrink:0;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-brand-primary)}
.dsxpm-root{display:flex;flex-direction:column;gap:12px;color:var(--dsw-alias-label-primary);font-size:13px;min-width:0}
.dsxpm-navigation{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px}
.dsxpm-tabs{display:flex;flex-wrap:wrap;gap:4px;width:fit-content;padding:5px;border:1px solid var(--dsw-alias-border-l1);border-radius:15px;background:var(--dsw-alias-bg-layer-2)}
.dsxpm-tab{cursor:pointer;border:1px solid transparent;border-radius:10px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;line-height:1.4;min-height:38px;padding:8px 16px;transition:background .16s ease,color .16s ease,transform .12s ease}
.dsxpm-tab:hover{color:var(--dsw-alias-label-primary)}
.dsxpm-tab-on{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l1);font-weight:650;box-shadow:0 2px 4px color-mix(in srgb,var(--dsw-alias-border-l2) 25%,transparent)}
.dsxpm-tab-n{display:inline-block;font-variant-numeric:tabular-nums;font-size:11px;margin-left:7px;padding:1px 6px;border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.dsxpm-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;min-width:0}
.dsxpm-utility{display:flex;flex-wrap:wrap;gap:8px}
.dsxpm-btn,.dsxpm-viewer-close{cursor:pointer;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:11px;min-height:38px;padding:8px 14px;font:inherit;font-size:12px;line-height:1.4;transition:background .16s ease,border-color .16s ease,transform .12s ease;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:6px}
.dsxpm-btn:hover:not(:disabled),.dsxpm-viewer-close:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.dsxpm-btn:active:not(:disabled),.dsxpm-tab:active,.dsxpm-viewer-close:active:not(:disabled){transform:scale(.97)}
.dsxpm-btn:disabled,.dsxpm-viewer-close:disabled{opacity:.5;cursor:not-allowed}
.dsxpm-btn-on{border-color:transparent;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-brand-primary);font-weight:650;border-radius:999px;min-width:76px}
.dsxpm-search{display:flex;align-items:center;gap:10px;padding:8px 8px 8px 18px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:17px;min-width:0}
.dsxpm-search-symbol{color:var(--dsw-alias-label-secondary);flex-shrink:0}
.dsxpm-input{flex:1;min-width:0;width:100%;background:transparent;border:0;padding:10px 4px;color:var(--dsw-alias-label-primary);font:inherit;font-size:15px;border-radius:5px}
.dsxpm-input::placeholder{color:var(--dsw-alias-label-secondary);opacity:1}
.dsxpm-select{min-width:0;max-width:100%;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:10px;min-height:38px;padding:8px 28px 8px 12px;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.dsxpm-page :is(button,a,input,select):focus-visible,.dsxpm-viewer :is(button,a):focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:3px}
.dsxpm-meta{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.dsxpm-results-heading{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px;margin-top:10px}
.dsxpm-section-title{font-size:21px;font-weight:700;letter-spacing:-.025em;margin:0}
.dsxpm-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,240px),1fr));gap:12px;min-width:0}
.dsxpm-card{border:1px solid var(--dsw-alias-border-l1);border-radius:16px;padding:14px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:10px;min-width:0;overflow:hidden;transition:border-color .2s ease,box-shadow .2s ease}
.dsxpm-card:hover{border-color:var(--dsw-alias-border-l2);box-shadow:0 6px 22px color-mix(in srgb,var(--dsw-alias-border-l2) 18%,transparent)}
.dsxpm-card-shot{padding-top:0}
.dsxpm-thumb{flex-shrink:0;width:calc(100% + 28px);margin:0 -14px;height:auto;max-height:112px;aspect-ratio:16/9;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);border-radius:0;overflow:hidden;background:var(--dsw-alias-bg-layer-2);cursor:zoom-in;position:relative;display:flex;align-items:center;justify-content:center;padding:0}
.dsxpm-thumb img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .3s ease}
.dsxpm-thumb:hover img{transform:scale(1.025)}
.dsxpm-thumb-empty{cursor:default;color:var(--dsw-alias-label-secondary);font-size:12px;text-align:center;padding:16px}
.dsxpm-thumb-more{position:absolute;right:12px;bottom:12px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:3px 8px;font-size:11px;line-height:1.4}
.dsxpm-icon{width:30px;height:30px;border-radius:8px;object-fit:contain;flex:0 0 auto;background:var(--dsw-alias-bg-layer-2);padding:4px}
.dsxpm-monogram{display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-brand-primary);font-size:15px;font-weight:700}
.dsxpm-name-row{display:flex;align-items:center;gap:8px;min-width:0}
.dsxpm-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px}
.dsxpm-name{font-weight:650;font-size:14px;line-height:1.45;letter-spacing:-.015em;overflow-wrap:anywhere;margin:0}
.dsxpm-desc{color:var(--dsw-alias-label-secondary);line-height:1.55;overflow-wrap:anywhere;font-size:13px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.dsxpm-tags{display:flex;flex-wrap:wrap;gap:5px;align-items:center;color:var(--dsw-alias-label-secondary);font-size:11px;overflow-wrap:anywhere}
.dsxpm-chip{background:var(--dsw-alias-bg-layer-2);border:1px solid transparent;border-radius:6px;padding:2px 6px;max-width:100%}
.dsxpm-cat{color:var(--dsw-alias-label-secondary)}
.dsxpm-installed{color:var(--dsw-alias-state-success-primary)}
.dsxpm-update{color:var(--dsw-alias-state-warn-primary);font-weight:600}
.dsxpm-btn-danger{color:var(--dsw-alias-state-error-primary)}
.dsxpm-link{color:var(--dsw-alias-brand-primary);text-decoration:none;cursor:pointer;font-size:12px;line-height:1.5;padding:6px 0}
.dsxpm-link:hover{text-decoration:underline}
.dsxpm-card-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:auto;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l1)}
.dsxpm-notice{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);padding:16px 18px;border-radius:14px;line-height:1.65}
.dsxpm-empty{text-align:center;padding:48px 20px;border:1px dashed var(--dsw-alias-border-l2);border-radius:22px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);line-height:1.8}
.dsxpm-empty strong{display:block;font-size:19px;font-weight:650;color:var(--dsw-alias-label-primary);margin-bottom:8px}
.dsxpm-log{white-space:pre-wrap;overflow-wrap:anywhere;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.6;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:12px;max-height:220px;overflow:auto;margin-top:8px}
.dsxpm-skeleton{min-height:180px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:16px;padding:14px;display:flex;flex-direction:column;gap:10px}
.dsxpm-skeleton span{display:block;height:14px;background:var(--dsw-alias-bg-layer-2);border-radius:6px;animation:dsxpm-pulse 1.5s ease-in-out infinite}
.dsxpm-skeleton span:first-child{width:60%;height:34px}.dsxpm-skeleton span:last-child{width:40%}
@keyframes dsxpm-pulse{50%{opacity:.45}}
.dsxpm-viewer{position:fixed;inset:0;z-index:60;width:min(1160px,calc(100% - 40px));max-width:100%;max-height:calc(100dvh - 40px);margin:auto;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:22px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);padding:20px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.dsxpm-viewer[open]{display:flex;flex-direction:column;align-items:center;gap:16px}
.dsxpm-viewer::backdrop{background:color-mix(in srgb,var(--dsw-alias-bg-base) 80%,transparent);backdrop-filter:blur(12px)}
.dsxpm-viewer img{max-width:100%;max-height:calc(100dvh - 180px);object-fit:contain;border-radius:12px;background:var(--dsw-alias-bg-layer-2)}
.dsxpm-viewer-bar{display:flex;flex-wrap:wrap;justify-content:center;gap:10px;align-items:center;max-width:100%;font-size:12px}
.dsxpm-viewer-count{overflow-wrap:anywhere;min-width:0;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
@container (max-width:600px){.dsxpm-page-content{padding:20px 14px 32px}.dsxpm-heading{gap:14px;margin-bottom:18px}.dsxpm-brand-mark{width:48px;height:48px;border-radius:14px}.dsxpm-intro{font-size:14px}.dsxpm-tab{padding:8px 10px}.dsxpm-navigation{align-items:stretch}.dsxpm-tabs{width:100%}.dsxpm-tab{flex:1}.dsxpm-bar .dsxpm-select{flex:1}.dsxpm-card{border-radius:16px}.dsxpm-list{gap:12px}.dsxpm-btn,.dsxpm-select,.dsxpm-tab{min-height:44px}}
@media (max-width:500px){.dsxpm-viewer{width:calc(100% - 16px);max-height:calc(100dvh - 16px);padding:12px;border-radius:16px}.dsxpm-viewer-close{min-height:44px}.dsxpm-viewer-count{flex-basis:100%;text-align:center;order:-1}}
@media (prefers-reduced-motion:reduce){.dsxpm-page *,.dsxpm-viewer *{animation:none!important;transition:none!important;scroll-behavior:auto!important}.dsxpm-thumb:hover img,.dsxpm-btn:active,.dsxpm-tab:active{transform:none}}
`

    function insertCss () {
      if (typeof document === 'undefined') return
      const id = 'dsh-plugin-market-shots/styles.css'
      const previous = document.querySelector('style[data-plugin-css=' + JSON.stringify(id) + ']')
      if (previous) previous.remove()
      const tag = document.createElement('style')
      tag.dataset.plugin = 'dsh-plugin-market-shots'
      tag.dataset.pluginCss = id
      tag.textContent = CSS
      document.head.appendChild(tag)
      return function () { tag.remove() }
    }

    const el = (type, props, children) => React.createElement.apply(null, [type, props].concat(children === undefined ? [] : children))

    /**
     * One card thumbnail, with its own failure fallback.
     *
     * A catalog image can be missing, renamed, or behind a slow read; when any
     * of that happens the card keeps its geometry and says so, instead of
     * leaving a broken-image glyph in the list.
     */
    function Thumb (props) {
      const source = props.source
      const [failed, setFailed] = React.useState(false)
      React.useEffect(function () { setFailed(false) }, [source])
      if (!source || failed) {
        return el('div', { className: 'dsxpm-thumb dsxpm-thumb-empty' }, [props.emptyText || '无截图'])
      }
      return el('button', {
        type: 'button',
        className: 'dsxpm-thumb',
        title: props.title || '点击查看大图',
        'aria-label': props.title || '查看插件截图',
        onClick: function (event) {
          event.stopPropagation()
          if (typeof props.onOpen === 'function') props.onOpen()
        },
      }, [
        el('img', {
          key: 'img',
          src: imageUrl(source),
          alt: '',
          loading: 'lazy',
          decoding: 'async',
          referrerPolicy: 'no-referrer',
          onError: function () { setFailed(true) },
        }),
        props.more > 1 ? el('span', { key: 'more', className: 'dsxpm-thumb-more' }, ['+' + String(props.more - 1)]) : null,
      ])
    }

    /** Full-screen viewer for one plugin's screenshots, opened from a thumbnail. */
    function Viewer (props) {
      const shots = props.shots
      const [index, setIndex] = React.useState(0)
      const [failed, setFailed] = React.useState(false)
      const dialog = React.useRef(null)
      const close = React.useRef(props.onClose)
      close.current = props.onClose
      React.useEffect(function () { setIndex(0); setFailed(false) }, [props.open, props.name])
      React.useEffect(function () { setFailed(false) }, [index])
      React.useEffect(function () {
        if (!props.open || !dialog.current) return undefined
        const node = dialog.current
        const returnFocus = document.activeElement
        node.showModal()
        function onKey (event) {
          if (event.key === 'ArrowRight') { event.preventDefault(); setIndex(i => Math.min(i + 1, shots.length - 1)) }
          else if (event.key === 'ArrowLeft') { event.preventDefault(); setIndex(i => Math.max(i - 1, 0)) }
        }
        node.addEventListener('keydown', onKey)
        return function () {
          node.removeEventListener('keydown', onKey)
          node.close()
          if (returnFocus && returnFocus.isConnected) returnFocus.focus()
        }
      }, [props.open, props.name, shots.length])
      if (!props.open || shots.length === 0) return null
      const current = shots[Math.min(index, shots.length - 1)]
      return el('dialog', {
        ref: dialog, className: 'dsxpm-viewer', 'aria-label': '插件截图：' + String(props.name || ''),
        onCancel: function (event) { event.preventDefault(); close.current() },
        onClick: function (event) { if (event.target === event.currentTarget) close.current() },
      }, [
        failed ? el('div', { key: 'failed', role: 'status', className: 'dsxpm-empty' }, ['暂时无法加载这张截图。可切换截图，或打开详情页查看。'])
          : el('img', { key: current, src: imageUrl(current), alt: props.name + ' 的截图 ' + String(index + 1), referrerPolicy: 'no-referrer', onError: function () { setFailed(true) } }),
        el('div', { key: 'bar', className: 'dsxpm-viewer-bar' }, [
          el('button', { key: 'prev', type: 'button', className: 'dsxpm-viewer-close', 'aria-label': '上一张截图', disabled: index <= 0,
            onClick: function () { setIndex(i => Math.max(i - 1, 0)) } }, ['←']),
          el('span', { key: 'n', className: 'dsxpm-viewer-count', role: 'status' }, [props.name + ' · ' + String(index + 1) + ' / ' + shots.length]),
          el('button', { key: 'next', type: 'button', className: 'dsxpm-viewer-close', 'aria-label': '下一张截图', disabled: index >= shots.length - 1,
            onClick: function () { setIndex(i => Math.min(i + 1, shots.length - 1)) } }, ['→']),
          el('a', { key: 'page', className: 'dsxpm-viewer-close', href: String(props.page || props.url || LIST_URL), target: '_blank', rel: 'noreferrer' }, ['详情页 ↗']),
          el('button', { key: 'close', type: 'button', autoFocus: true, className: 'dsxpm-viewer-close', onClick: () => close.current() }, ['关闭 · Esc']),
        ]),
      ])
    }

    function fmt (n) {
      const v = typeof n === 'number' ? n : Number(n)
      if (!isFinite(v) || v <= 0) return '0'
      if (v >= 1000000) return (v / 1000000).toFixed(1).replace(/\.0$/, '') + 'M'
      if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
      return String(v)
    }

    function age (ts) {
      if (!ts) return ''
      const mins = Math.floor((Date.now() - Number(ts)) / 60000)
      if (!isFinite(mins) || mins < 0) return ''
      if (mins < 1) return '刚刚'
      if (mins < 60) return mins + ' 分钟前'
      const h = Math.floor(mins / 60)
      if (h < 24) return h + ' 小时前'
      return Math.floor(h / 24) + ' 天前'
    }

    const textOf = (v) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : String(v))

    async function getList (query) {
      const params = new URLSearchParams({
        category: query.category,
        q: query.q,
        sort: query.sort,
        only: query.only,
        limit: String(PAGE),
        offset: String(query.offset),
      })
      if (query.bypass) params.set('bypass', '1')
      const res = await fetch(API_LIST + '?' + params.toString(), { headers: { accept: 'application/json' } })
      const body = await res.json().catch(() => null)
      if (body === null) return { ok: false, message: 'Host 返回了无法解析的内容（HTTP ' + res.status + '）' }
      return body
    }

    async function postInstall (spec, name, version, update) {
      const res = await fetch(API_INSTALL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ install: spec, name, version, update: update === true }),
      })
      const body = await res.json().catch(() => null)
      if (body === null) return { ok: false, message: 'Host 返回了无法解析的内容（HTTP ' + res.status + '）' }
      return body
    }

    async function postUninstall (name) {
      const res = await fetch(API_UNINSTALL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      const body = await res.json().catch(() => null)
      if (body === null) return { ok: false, message: 'Host 返回了无法解析的内容（HTTP ' + res.status + '）' }
      return body
    }

    async function postReload () {
      const res = await fetch(API_RELOAD, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      const body = await res.json().catch(() => null)
      if (body === null) return { ok: false, message: 'Host 返回了无法解析的内容（HTTP ' + res.status + '）' }
      return body
    }

    // The three catalog ranges are tabs inside one sidebar page.
    function MarketPage () {
      const [tab, setTab] = React.useState('all')
      const installedMode = tab === 'installed'
      const updatableMode = tab === 'updatable'
      // Every tab but the first pins the range it shows; writing `only` here is what
      // makes the query effect below fire with the new value.
      const tabOnly = installedMode ? 'installed' : updatableMode ? 'updatable' : 'all'
      const [list, setList] = React.useState([])
      const [cats, setCats] = React.useState([])
      const [loading, setLoading] = React.useState(true)
      const [more, setMore] = React.useState(false)
      const [error, setError] = React.useState('')
      const [detail, setDetail] = React.useState('')
      const [meta, setMeta] = React.useState('')
      const [srcNote, setSrcNote] = React.useState('')
      const [saveAge, setSaveAge] = React.useState('')
      const [search, setSearch] = React.useState('')
      const [appliedSearch, setAppliedSearch] = React.useState('')
      const [category, setCategory] = React.useState('')
      const [sort, setSort] = React.useState('stars')
      const [only, setOnly] = React.useState('all')
      const [zh, setZh] = React.useState(true)
      const [total, setTotal] = React.useState(0)
      const [installedTotal, setInstalledTotal] = React.useState(0)
      const [updatableTotal, setUpdatableTotal] = React.useState(0)
      const [unknownTotal, setUnknownTotal] = React.useState(0)
      const [adv, setAdv] = React.useState(false)
      const [busy, setBusy] = React.useState('')
      const [job, setJob] = React.useState(null)
      const [reloading, setReloading] = React.useState(false)
      const [reloadNote, setReloadNote] = React.useState('')
      // The screenshot viewer: null while closed, otherwise the images of the
      // plugin whose thumbnail was clicked.
      const [viewer, setViewer] = React.useState(null)

      // Latest filter values, read by reference. The dynamic-plugin form of this UI
      // had to hand-roll this because reads went through a stale render closure and
      // two in-flight requests could resolve out of order; with real React hooks a
      // ref is the idiomatic answer to the same two hazards.
      const latest = React.useRef({ category: '', q: '', sort: 'stars', only: 'all', seq: 0 })
      const requestPending = React.useRef(false)
      const moreTarget = React.useRef(null)

      // Switching tabs changes the effective range. Writing `only` here is what makes
      // the query effect below fire with the new value.
      function switchTab (next) {
        if (next === tab) return
        setTab(next)
        const nextOnly = next === 'installed' ? 'installed' : next === 'updatable' ? 'updatable' : 'all'
        latest.current.only = nextOnly
        setOnly(nextOnly)
      }

      function setFilter (patch) {
        if (patch.category !== undefined) { latest.current.category = patch.category; setCategory(patch.category) }
        if (patch.q !== undefined) { latest.current.q = patch.q.trim(); setSearch(patch.q); setAppliedSearch(patch.q.trim()) }
        if (patch.sort !== undefined) { latest.current.sort = patch.sort; setSort(patch.sort) }
        if (patch.only !== undefined) { latest.current.only = patch.only; setOnly(patch.only) }
      }

      const query = React.useCallback(function (offset, append, bypass) {
        if (append && requestPending.current) return
        requestPending.current = true
        const cur = latest.current
        cur.seq += 1
        const myId = cur.seq
        const requestedOnly = cur.only
        if (append) setMore(true)
        else { setLoading(true); setList([]); setMore(false) }
        setError('')
        setDetail('')
        getList({
          category: cur.category,
          q: String(cur.q).trim(),
          sort: cur.sort,
          only: requestedOnly,
          offset,
          bypass: bypass === true,
        }).then(function (res) {
          // Only the newest request may write state.
          if (myId !== latest.current.seq) return
          requestPending.current = false
          setLoading(false)
          setMore(false)
          if (res && res.ok === true && res.payload) {
            const p = res.payload
            const items = p.items || []
            // Functional update: keeps this callback free of a `list` dependency, so
            // it never reads a stale page.
            if (append) setList(function (prev) { return prev.concat(items) })
            else setList(items)
            setCats(p.categories || [])
            setTotal(p.matched === undefined ? items.length : p.matched)
            // Catalog changes must not cause an endless empty-page request loop.
            if (items.length === 0) setTotal(offset)
            setInstalledTotal(p.installedTotal === undefined ? 0 : p.installedTotal)
            setUpdatableTotal(p.updatableTotal === undefined ? 0 : p.updatableTotal)
            setUnknownTotal(p.unknownTotal === undefined ? 0 : p.unknownTotal)
            setSaveAge(p.fetchedAt ? ('本地目录保存于 ' + age(p.fetchedAt) + '（超 1 小时自动重新获取）') : '')
            setMeta(requestedOnly === 'installed'
              ? ('已安装 ' + String(p.installedTotal === undefined ? 0 : p.installedTotal) + ' 个（目录共 ' + String(p.total) + ' 个）')
              : requestedOnly === 'updatable'
                ? ('可更新 ' + String(p.updatableTotal === undefined ? 0 : p.updatableTotal) +
                   ' 个（已安装 ' + String(p.installedTotal === undefined ? 0 : p.installedTotal) + ' 个，目录共 ' + String(p.total) + ' 个）')
                : ('目录 ' + String(p.total) + ' 个' + (p.catalogUpdated ? '（数据 ' + String(p.catalogUpdated) + '）' : '')))
            setSrcNote(p.note ? String(p.note) : (p.source === 'mirror' ? '官方域名不可达，已走镜像通道' : ''))
          } else {
            if (!append) setList([])
            setError(res && res.message ? String(res.message) : '获取目录失败')
            setDetail(res && res.detail ? String(res.detail) : '')
            if (!append) { setMeta(''); setSrcNote(''); setSaveAge('') }
          }
        }, function (e) {
          if (myId !== latest.current.seq) return
          requestPending.current = false
          setLoading(false)
          setMore(false)
          setError('请求 Host 失败：' + String((e && e.message) || e))
        })
      }, [])

      // Filters are applied on the host, so every change must re-query immediately
      // with the new values rather than wait for a later render.
      //
      // This effect also covers the MOUNT. A separate `useEffect(…, [])` alongside it
      // fired on the first render too, issuing the identical request a second time —
      // two host round trips per page open, and nothing to show for the first one.
      React.useEffect(function () { query(0, false, false) }, [category, sort, only, appliedSearch])
      React.useEffect(function () {
        if (loading || more || error !== '' || list.length >= total) return
        return watchMore(moreTarget.current, function () { query(list.length, true, false) }, window)
      }, [query, loading, more, error, list.length, total])
      React.useEffect(function () {
        return function () { latest.current.seq += 1 }
      }, [])

      function submitSearch () {
        setFilter({ q: search })
        // Changed keywords are queried by the effect; submitting the same keyword
        // still explicitly refreshes its first page.
        if (search.trim() === appliedSearch) query(0, false, false)
      }

      function install (item) {
        const spec = String(item.name || '')
        setBusy(spec)
        setJob(null)
        setError('')
        setDetail('')
        postInstall(String(item.install || ''), spec, String(item.version || ''), item.update === true).then(function (res) {
          setBusy('')
          if (res && res.ok === true) {
            setJob({ spec: spec, kind: item.update ? '更新' : '安装', seconds: res.seconds, log: res.log || '' })
            query(0, false, false)
          } else {
            setError(res && res.message ? String(res.message) : '安装失败')
            setDetail(res && res.log ? String(res.log) : '')
          }
        }, function (e) {
          setBusy('')
          setError('请求 Host 失败：' + String((e && e.message) || e))
        })
      }

      function uninstall (item) {
        // The row identifies the installed package, which is not always the
        // catalog's own name (a scoped package installed under another name, a
        // repo spec). Removing the wrong name would be invisible until reload.
        const pkg = String(item.installedAs || item.name || '')
        if (pkg === '') return
        // Deleting files is worth one confirmation, and a native confirm keeps the
        // card's own layout untouched.
        let go = false
        try { go = window.confirm('卸载 ' + pkg + '？\n\n这会从 profile 中移除该插件及其依赖，然后需要重载 profile 生效。') } catch (e) { setError('无法显示卸载确认，已取消操作。'); return }
        if (!go) return
        setBusy(String(item.name || ''))
        setJob(null)
        setError('')
        setDetail('')
        postUninstall(pkg).then(function (res) {
          setBusy('')
          if (res && res.ok === true) {
            setJob({ spec: pkg, kind: '卸载', seconds: res.seconds, log: res.log || '' })
            query(0, false, false)
          } else {
            setError(res && res.message ? String(res.message) : '卸载失败')
            setDetail(res && res.log ? String(res.log) : '')
          }
        }, function (e) {
          setBusy('')
          setError('请求 Host 失败：' + String((e && e.message) || e))
        })
      }

      function reloadProfile () {
        if (reloading) return
        setReloading(true)
        setError('')
        setDetail('')
        setReloadNote('')
        postReload().then(function (res) {
          setReloading(false)
          if (!res || res.ok !== true) {
            setError(res && res.message ? String(res.message) : '重载 profile 失败')
            if (res && res.detail) setDetail(String(res.detail))
            return
          }
          const pending = Array.isArray(res.pending) ? res.pending.length : 0
          if (res.restartReason || pending > 0) {
            setReloadNote('profile 配置已重载，但有 ' + (pending > 0 ? String(pending) + ' 个模块' : '部分模块') + '需要重启 DSH 才能生效。')
            query(0, false, false)
            return
          }
          setReloadNote('profile 已重载，正在刷新页面…')
          setTimeout(function () {
            try { window.location.reload() } catch (e) { /* keep the note if the shell has no location */ }
          }, 800)
        }, function (e) {
          setReloading(false)
          setError('请求 Host 失败：' + String((e && e.message) || e))
        })
      }

      function resetFilters () {
        // `only` is pinned by whichever tab is open, so clearing the other filters
        // must not switch the range back to "all".
        setFilter({ q: '', category: '', sort: 'stars', only: tabOnly })
      }

      const filtersActive = sort !== 'stars' || search.trim() !== '' || appliedSearch !== '' || category !== '' || (tabOnly === 'all' && only !== 'all')
      const catLabels = {}
      for (const c of cats) catLabels[c.id] = c.zh || c.en || c.id

      // In-page tabs. Each count rides on its label so the tab itself says how many
      // there are, without opening it.
      const tabBar = el('div', { key: 'tabs', className: 'dsxpm-tabs', role: 'group', 'aria-label': '插件浏览范围' }, [
        el('button', {
          key: 't-all',
          type: 'button',
          'aria-pressed': tab === 'all' ? 'true' : 'false',
          className: 'dsxpm-tab' + (tab === 'all' ? ' dsxpm-tab-on' : ''),
          onClick: function () { switchTab('all') },
        }, ['全部插件']),
        el('button', {
          key: 't-installed',
          type: 'button',
          'aria-pressed': installedMode ? 'true' : 'false',
          className: 'dsxpm-tab' + (installedMode ? ' dsxpm-tab-on' : ''),
          onClick: function () { switchTab('installed') },
        }, ['已安装', el('span', { key: 'n', className: 'dsxpm-tab-n' }, [String(installedTotal)])]),
        el('button', {
          key: 't-updatable',
          type: 'button',
          'aria-pressed': updatableMode ? 'true' : 'false',
          className: 'dsxpm-tab' + (updatableMode ? ' dsxpm-tab-on' : ''),
          onClick: function () { switchTab('updatable') },
        }, ['可更新', el('span', { key: 'n', className: 'dsxpm-tab-n' }, [String(updatableTotal)])]),
      ])

      const utility = [
        el('button', { key: 'r', type: 'button', className: 'dsxpm-btn', disabled: loading || more, title: '跳过缓存，重新获取目录', onClick: function () { query(0, false, true) } }, [loading ? '刷新中…' : '刷新目录']),
        el('button', { key: 'reload', type: 'button', className: 'dsxpm-btn', disabled: reloading || busy !== '', title: '重新组合当前 profile，让插件变更生效', onClick: reloadProfile }, [reloading ? '重载中…' : '重载 profile']),
      ]
      const searchBar = el('div', { key: 'search', className: 'dsxpm-search', role: 'search', 'aria-label': '搜索社区插件' }, [
        el('svg', { key: 'icon', className: 'dsxpm-search-symbol', width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true }, [el('circle', { key: 'c', cx: 10.5, cy: 10.5, r: 6.5 }), el('path', { key: 'p', d: 'm16 16 4 4' })]),
        el('input', { key: 'q', type: 'search', className: 'dsxpm-input', 'aria-label': '搜索插件', placeholder: '发现下一个好用的插件', value: search,
          onChange: function (e) { setSearch(e.target.value) },
          onKeyDown: function (e) { if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.isComposing && e.keyCode !== 229) submitSearch() },
        }),
        el('button', { key: 'go', type: 'button', className: 'dsxpm-btn dsxpm-btn-on', disabled: loading, onClick: submitSearch }, ['搜索']),
      ])
      const bar = []
      const catOpts = [el('option', { key: 'all', value: '' }, ['全部分类'])]
      cats.forEach(function (c) { catOpts.push(el('option', { key: c.id, value: c.id }, [String(c.zh || c.en || c.id) + '（' + String(c.count) + '）'])) })
      bar.push(el('select', { key: 'c', className: 'dsxpm-select', 'aria-label': '插件分类', value: category, onChange: function (e) { setFilter({ category: e.target.value }) } }, catOpts))
      bar.push(el('select', { key: 's', className: 'dsxpm-select', 'aria-label': '排序方式', value: sort, onChange: function (e) { setFilter({ sort: e.target.value }) } }, [
        el('option', { key: 'st', value: 'stars' }, ['最受欢迎']),
        el('option', { key: 'dl', value: 'downloads' }, ['下载最多']),
        el('option', { key: 'nm', value: 'name' }, ['按名称']),
        el('option', { key: 'ad', value: 'added' }, ['最新收录']),
      ]))
      if (tabOnly === 'all') bar.push(el('select', { key: 'o', className: 'dsxpm-select', 'aria-label': '安装范围', value: only, onChange: function (e) { setFilter({ only: e.target.value }) } }, [
        el('option', { key: 'a', value: 'all' }, ['全部状态']),
        el('option', { key: 'i', value: 'installed' }, ['仅已安装']),
        el('option', { key: 'n', value: 'notinstalled' }, ['仅未安装']),
      ]))
      if (filtersActive) bar.push(el('button', { key: 'cl', type: 'button', className: 'dsxpm-btn', disabled: loading, onClick: resetFilters }, ['清除筛选']))
      bar.push(el('button', { key: 'z', type: 'button', className: 'dsxpm-btn', 'aria-label': zh ? '简介语言：中文，切换为英文' : '简介语言：英文，切换为中文', onClick: function () { setZh(!zh) } }, [zh ? '简介 · 中文' : '简介 · EN']))
      bar.push(el('button', { key: 'a', type: 'button', className: 'dsxpm-btn', 'aria-expanded': adv, 'aria-controls': 'dsxpm-source-settings', onClick: function () { setAdv(!adv) } }, [adv ? '收起来源' : '目录来源']))
      const kids = [el('div', { key: 'nav', className: 'dsxpm-navigation' }, [tabBar, el('div', { key: 'utility', className: 'dsxpm-utility' }, utility)]), searchBar, el('div', { key: 'bar', className: 'dsxpm-bar' }, bar)]

      if (adv) {
        kids.push(el('div', { key: 'adv', id: 'dsxpm-source-settings', className: 'dsxpm-notice dsxpm-bar' }, [
          el('span', { key: 'l', className: 'dsxpm-meta' }, ['目录地址：' + SRC_URL]),
          el('a', { key: 'g', className: 'dsxpm-btn', href: LIST_URL, target: '_blank', rel: 'noreferrer', style: { textDecoration: 'none' } }, ['awesome 列表 ↗']),
        ]))
      }

      kids.push(el('div', { key: 'results-heading', className: 'dsxpm-results-heading' }, [el('h2', { key: 'title', className: 'dsxpm-section-title' }, [installedMode ? '为你就位' : updatableMode ? '保持最新' : '探索社区插件']), el('span', { key: 'meta', className: 'dsxpm-meta' }, [loading ? '正在整理目录…' : meta])]))
      // State the blind spot rather than hiding it: a plugin the catalog carries no
      // version for — or has never heard of at all — cannot be judged either way, so
      // an empty list here must not be read as "everything is current".
      if (updatableMode && unknownTotal > 0) {
        kids.push(el('div', { key: 'unk', className: 'dsxpm-meta' }, ['另有 ' + String(unknownTotal) + ' 个已安装插件无法判断（目录里没有版本信息，或没有收录）']))
      }
      if (adv && saveAge !== '') kids.push(el('div', { key: 'age', className: 'dsxpm-meta' }, [saveAge]))
      if (srcNote !== '') kids.push(el('div', { key: 'src', className: 'dsxpm-meta', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, [srcNote]))
      if (reloadNote !== '') kids.push(el('div', { key: 'reload-note', className: 'dsxpm-notice', role: 'status' }, [reloadNote]))
      if (error !== '') kids.push(el('div', { key: 'err', role: 'alert', className: 'dsxpm-notice', style: { color: 'var(--dsw-alias-state-error-primary)' } }, [error]))
      if (detail !== '') kids.push(el('div', { key: 'det', className: 'dsxpm-log' }, [detail]))

      if (job !== null) {
        const box = [el('div', { key: 't', style: { fontWeight: 600 } }, [(job.kind || '安装') + '完成：' + job.spec + '（' + String(job.seconds) + ' 秒）'])]
        box.push(el('div', { key: 'n', className: 'dsxpm-meta' }, ['请点上方「重载 profile」让刚安装的插件生效；没有 HMR 时仍需重启 DSH。']))
        if (job.log) box.push(el('div', { key: 'l', className: 'dsxpm-log' }, [String(job.log)]))
        kids.push(el('div', { key: 'job', className: 'dsxpm-notice', role: 'status' }, [el('div', { className: 'dsxpm-info' }, box)]))
      }

      if (!loading && error === '' && list.length === 0) {
        const filtered = appliedSearch !== '' || category !== ''
        kids.push(el('div', { key: 'empty', className: 'dsxpm-empty', role: 'status' }, [installedMode
          ? (filtered ? '已安装的插件里没有匹配项。' : '还没有安装插件。打开「全部插件」，发现适合你的工具。')
          : updatableMode
            ? (filtered ? '可更新的插件里没有匹配项。' : '没有可更新的插件。')
            : (only === 'installed' ? '没有已安装的插件。' : '暂无数据或没有匹配的插件。')]))
      }

      // Cards are keyed by name AND index: plugin names are not unique in the
      // catalog (one 100-item page repeated a name four times), and a name-only key
      // makes React reuse the wrong nodes.
      const cards = list.map(function (it, idx) {
        const spec = String(it.name || '')
        const isBusy = busy === spec
        const tags = []
        if (it.installed) tags.push(el('span', { key: 'in', className: 'dsxpm-chip dsxpm-installed' }, ['已安装' + (it.installedAs && it.installedAs !== spec ? '：' + String(it.installedAs) : '')]))
        tags.push(el('span', { key: 'cat', className: 'dsxpm-chip dsxpm-cat' }, [String(catLabels[it.category] || it.category || '未分类')]))
        if (it.stars) tags.push(el('span', { key: 'st', className: 'dsxpm-chip' }, ['★ ' + fmt(it.stars)]))
        if (it.downloads) tags.push(el('span', { key: 'dl', className: 'dsxpm-chip' }, ['↓ ' + fmt(it.downloads)]))
        // One version chip, not two: when there is an update it carries both sides.
        if (it.update) {
          tags.push(el('span', { key: 'v', className: 'dsxpm-chip dsxpm-update' }, [
            '可更新 ' + String(it.version) + (it.installedVersion ? '（当前 ' + String(it.installedVersion) + '）' : ''),
          ]))
        } else if (it.version) {
          tags.push(el('span', { key: 'v', className: 'dsxpm-chip' }, ['v' + String(it.version)]))
        }
        if (it.added) tags.push(el('span', { key: 'ad', className: 'dsxpm-chip' }, ['收录 ' + String(it.added)]))
        const detailsLink = el('a', { key: 'lk', className: 'dsxpm-link', 'aria-label': '查看 ' + spec + ' 的详情（新窗口）', href: String(it.page || it.url || LIST_URL), target: '_blank', rel: 'noreferrer' }, ['了解更多 ↗'])
        const desc = zh ? (it.zh || it.en || '（无简介）') : (it.en || it.zh || '(no description)')
        // The catalog carries up to four preview images per plugin; one shows on
        // the card and the rest count in the "+N" badge and the viewer.
        const shots = Array.isArray(it.screenshots) ? it.screenshots : []
        const hasShot = shots.length > 0
        const nameRow = [el('h3', { key: 'n', className: 'dsxpm-name' }, [spec])]
        if (it.icon) {
          nameRow.unshift(el('img', {
            key: 'i', className: 'dsxpm-icon', src: imageUrl(it.icon), alt: '',
            loading: 'lazy', decoding: 'async', onError: function (event) { event.currentTarget.style.display = 'none' },
          }))
        }
        if (!it.icon) nameRow.unshift(el('span', { key: 'fallback', className: 'dsxpm-icon dsxpm-monogram', 'aria-hidden': true }, [spec.replace(/^@/, '').slice(0, 2).toUpperCase()]))
        const body = el('div', { className: 'dsxpm-info' }, [
          el('div', { className: 'dsxpm-name-row' }, nameRow),
          el('div', { className: 'dsxpm-desc', title: String(desc) }, [String(desc)]),
          el('div', { className: 'dsxpm-tags' }, tags),
        ])
        // An installed row gets a destructive action, an updatable one the update,
        // and anything else the install. Keeping one primary button per card means
        // "重新安装" is not offered as a way to unstick a broken install — reload or
        // uninstall covers that, and both say what they do.
        const action = it.update
          ? el('button', {
            key: 'update', type: 'button', 'aria-label': '更新 ' + spec,
            className: 'dsxpm-btn dsxpm-btn-on',
            disabled: loading || busy !== '' || reloading,
            onClick: function () { install(it) },
          }, [isBusy ? '更新中…' : '更新'])
          : it.installed
            ? el('button', {
              key: 'remove', type: 'button', 'aria-label': '卸载 ' + spec,
              className: 'dsxpm-btn dsxpm-btn-danger',
              disabled: loading || busy !== '' || reloading,
              title: '从 profile 中移除 ' + String(it.installedAs || it.name || ''),
              onClick: function () { uninstall(it) },
            }, [isBusy ? '卸载中…' : '卸载'])
            : el('button', {
              key: 'add', type: 'button', 'aria-label': '安装 ' + spec,
              className: 'dsxpm-btn dsxpm-btn-on',
              disabled: loading || busy !== '' || reloading,
              onClick: function () { install(it) },
            }, [isBusy ? '安装中…' : '安装'])
        const footer = el('div', { key: 'footer', className: 'dsxpm-card-footer' }, [detailsLink, action])
        return el('article', {
          'aria-label': spec,
          key: spec + '#' + String(idx),
          className: 'dsxpm-card' + (it.installed ? ' dsxpm-card-on' : '') + (hasShot ? ' dsxpm-card-shot' : ''),
        }, hasShot
          ? [
              el(Thumb, {
                key: 'thumb',
                source: shots[0],
                more: shots.length,
                title: '查看 ' + spec + ' 的截图（' + String(shots.length) + ' 张）',
                onOpen: function () { setViewer({ name: spec, shots: shots, page: String(it.page || it.url || LIST_URL) }) },
              }),
              body,
              footer,
            ]
          : [body, footer])

      })
      if (busy !== '') kids.push(el('div', { key: 'busy', role: 'status', className: 'dsxpm-meta' }, ['正在处理 ' + busy + '，完成前请勿关闭或重复操作。']))
      const skeletons = [0, 1, 2].map(i => el('div', { key: i, className: 'dsxpm-skeleton', 'aria-hidden': true }, [el('span', { key: 'a' }), el('span', { key: 'b' }), el('span', { key: 'c' }), el('span', { key: 'd' })]))
      if (loading) kids.push(el('div', { key: 'loading', role: 'status', className: 'dsxpm-meta' }, ['正在加载插件，请稍候…']))
      kids.push(el('div', { key: 'list', className: 'dsxpm-list', 'aria-busy': loading || more }, loading ? skeletons : cards))
      if (error !== '') kids.push(el('div', { key: 'retry', className: 'dsxpm-bar' }, [el('button', { type: 'button', className: 'dsxpm-btn', disabled: loading || more, onClick: () => list.length > 0 ? query(list.length, true, false) : query(0, false, false) }, [list.length > 0 ? '重试加载更多' : '重新获取目录'])]))

      if (!loading && error === '' && list.length < total) {
        kids.push(el('div', { key: 'morebar', ref: moreTarget, role: 'status', className: 'dsxpm-meta' }, [
          more ? '正在加载更多插件…' : ('继续向下滚动，自动加载（还剩 ' + String(total - list.length) + ' 个）'),
        ]))
      } else if (!loading && error === '' && list.length > 0) {
        kids.push(el('div', { key: 'end', role: 'status', className: 'dsxpm-meta' }, ['已显示全部 ' + String(list.length) + ' 个插件']))
      }

      return el('div', { className: 'dsxpm-root' }, kids.concat([
        el(Viewer, {
          key: 'viewer',
          open: viewer !== null,
          name: viewer === null ? '' : viewer.name,
          shots: viewer === null ? [] : viewer.shots,
          page: viewer === null ? '' : viewer.page,
          onClose: function () { setViewer(null) },
        }),
      ]))
    }

    const inject = ['slots']

    function MarketView () {
      return el('section', { className: 'dsxpm-page', 'aria-label': 'PLUGIN HUB' }, [
        el('div', { className: 'dsxpm-page-scroll' }, [
          el('div', { className: 'dsxpm-page-content' }, [
            el('header', { className: 'dsxpm-heading' }, [
              el('div', { key: 'copy' }, [
                el('p', { key: 'eyebrow', className: 'dsxpm-eyebrow' }, ['MADE FOR YOUR HARNESS']),
                el('h1', { key: 'title', className: 'dsxpm-page-title', 'data-window-drag': true }, ['PLUGIN HUB']),
                el('p', { key: 'intro', className: 'dsxpm-intro' }, ['好工具，让灵感走得更远。探索、安装与管理来自社区的插件，打造顺手的 Harness。']),
              ]),
              el('div', { key: 'mark', className: 'dsxpm-brand-mark', 'aria-hidden': true }, [el(MarketIcon, { size: 32 })]),
            ]),
            el(MarketPage),
          ]),
        ]),
      ])
    }

    function MarketIcon (props) {
      const size = props && typeof props.size === 'number' ? props.size : 20
      return el('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, [
        el('rect', { key: 'a', x: 3, y: 3, width: 7, height: 7, rx: 2 }),
        el('rect', { key: 'b', x: 14, y: 3, width: 7, height: 7, rx: 2 }),
        el('rect', { key: 'c', x: 3, y: 14, width: 7, height: 7, rx: 2 }),
        el('path', { key: 'd', d: 'M17.5 14v7M14 17.5h7' }),
      ])
    }

    function apply (ctx) {
      ctx.effect(() => insertCss(), 'dsh-plugin-market-shots: styles')
      // The host selects main views by the matching sidebar entry id / view key.
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: 'dsh-plugin-market',
      }, MarketView))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: 'dsh-plugin-market',
        order: 25,
        label: 'PLUGIN HUB',
      }, MarketIcon))
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
