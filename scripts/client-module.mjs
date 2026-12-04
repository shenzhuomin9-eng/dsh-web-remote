// dsh-web-remote / scripts/client-module.mjs
// 把客户端插件按 loader 约定装载一遍：入口 client/index.js 拿 require（含 require.async），
// 子模块 client.<name>.js 从磁盘读、在同一个沙盒里跑、用 factory 取 module.exports ——
// 与浏览器里 `/plugins/<id>/client.<name>.js` + require.async 的行为一致，只是数据源换成文件系统。

import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import vm from 'node:vm'

export function createFakeReact() {
  return {
    createElement(type, props) {
      const children = Array.prototype.slice.call(arguments, 2)
      return { type, props: props || {}, children }
    },
    memo: (fn) => fn,
    Fragment: 'Fragment',
    useState(initial) {
      const value = typeof initial === 'function' ? initial() : initial
      return [value, () => {}]
    },
    useEffect() {},
    useRef(value) {
      return { current: value === undefined ? null : value }
    },
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
}

function makeSandbox(options) {
  const records = []
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => null,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    performance,
    TextEncoder,
    TextDecoder,
    URL,
    Promise,
    Map,
    Set,
    JSON,
    Math,
    Date,
    Object,
    Array,
    String,
    Number,
    isFinite,
    AbortController,
    navigator: { clipboard: { writeText: async () => {} } },
    document: undefined,
    window: {
      __ModuleLoader__: {
        load(record) {
          records.push(record)
        },
      },
      innerWidth: 1280,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      open: () => {},
    },
    ...((options && options.globals) || {}),
  }
  vm.createContext(sandbox)
  return { sandbox, records }
}

function resolveChunk(entryPath, rel) {
  const entryDir = path.dirname(entryPath)
  const pkgRoot = path.basename(entryDir) === 'client' ? path.dirname(entryDir) : entryDir
  const name = String(rel).replace(/^\.\//, '')
  const candidates = [
    path.resolve(pkgRoot, name),
    path.resolve(entryDir, name),
  ]
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  const error = new Error('chunk 不存在: ' + name + '（找过 ' + candidates.join(' / ') + '）')
  error.code = 'CHUNK_NOT_FOUND'
  throw error
}

/**
 * 按 loader 契约装载一个客户端包。
 * @param {URL|string} entryPath client/index.js
 * @param {{ globals?: object, requireImpl?: Function, react?: object }} options
 */
export function loadClientModule(entryPath, options = {}) {
  const entry = typeof entryPath === 'string' ? entryPath : fileURLToPath(entryPath)
  const { sandbox, records } = makeSandbox(options)
  const fakeReact = options.react || createFakeReact()
  const chunks = new Map()

  function baseRequire(name) {
    if (name === 'react') return fakeReact
    throw new Error('client 入口不该 require: ' + name)
  }
  const requireImpl = options.requireImpl || baseRequire

  function loadChunkFile(rel) {
    const key = String(rel)
    if (chunks.has(key)) return chunks.get(key)
    const file = resolveChunk(entry, rel)
    const chunkName = path.basename(file)
    const before = records.length
    vm.runInContext(readFileSync(file, 'utf8'), sandbox, { filename: file })
    const added = records.slice(before)
    const record = added.find((item) => item.chunk === chunkName)
    if (!record) {
      const error = new Error('chunk 没有按 loader 约定注册: ' + chunkName)
      error.code = 'CHUNK_BAD_RECORD'
      throw error
    }
    const exports = record.factory(requireImpl)
    chunks.set(key, exports)
    return exports
  }

  const require = Object.assign(baseRequire, {})
  require.async = (rel) => Promise.resolve().then(() => loadChunkFile(rel))

  vm.runInContext(readFileSync(entry, 'utf8'), sandbox, { filename: entry })
  if (records.length === 0) throw new Error('client 入口没有注册（缺 __ModuleLoader__.load）')
  const entryRecord = records.find((item) => !item.chunk)
  if (!entryRecord) throw new Error('client 入口没有注册一个非 chunk 的模块')
  const entryExports = entryRecord.factory(require)

  return {
    entry: entry,
    exports: entryExports,
    records,
    sandbox,
    chunk: loadChunkFile,
    /** 触发入口的懒加载；返回 styles/qr 两个 chunk 与 createPanel 装配出来的面板命名空间。 */
    async loadAll() {
      const styles = loadChunkFile('./client.styles.js')
      const qr = loadChunkFile('./client.qr.js')
      const sheet = loadChunkFile('./client.sheet.js')
      const connectChunk = loadChunkFile('./client.connect.js')
      const cardsChunk = loadChunkFile('./client.cards.js')
      const apiChunk = loadChunkFile('./client.api.js')
      const deployChunk = loadChunkFile('./client.panel.deploy.js')
      const cardsRenderChunk = loadChunkFile('./client.panel.cards.js')
      const onboardChunk = loadChunkFile('./client.panel.onboard.js')
      const connectRenderChunk = loadChunkFile('./client.panel.connect.js')
      const panelChunk = loadChunkFile('./client.panel.js')
      if (typeof entryExports.loadPanel === 'function') await entryExports.loadPanel()
      const bundle = entryExports.__bundle || {}
      if (bundle.error) throw bundle.error
      return { styles, qr, sheet, apiChunk, connectChunk, cardsChunk, deployChunk, cardsRenderChunk, onboardChunk, connectRenderChunk, panel: bundle.panel || null, panelChunk, ui: bundle.ui || null, connect: bundle.connect || null, cards: bundle.cards || null }
    },
  }
}

function mergeInternals(qr, panel) {
  return Object.assign({}, (qr && qr.__internals) || {}, (panel && panel.__internals) || {})
}

/**
 * 一次装齐：入口 + three chunks，并把面板/二维码/样式的导出并成一份命名空间，
 * 让测试与 p1 契约脚本保持 `mod.buildPanelModel` 这样的老调用方式。
 */
export async function loadBundle(entryPath, options = {}) {
  const loaded = loadClientModule(entryPath, options)
  // 单文件入口（无 chunk / 无 loadPanel）下，命名空间就是入口导出本身。
  if (typeof loaded.exports.loadPanel !== 'function') {
    return { exports: Object.assign({}, loaded.exports), loaded, singleFile: true }
  }
  const parts = await loaded.loadAll()
  const qr = parts.qr || {}
  const panel = parts.panel || {}
  if (!parts.panel) throw new Error('面板没有装配出来（createPanel 未被调用）')
  const exports = Object.assign({}, loaded.exports, qr, panel)
  exports.__internals = mergeInternals(qr, panel)
  exports.__entry = loaded.exports
  exports.__chunks = { qr: qr, styles: parts.styles, panel: panel }
  return { exports, loaded }
}

