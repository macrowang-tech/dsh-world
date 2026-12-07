/**
 * world —— 世界 / 窗（服务端）
 *
 * 每半小时拍一张屏幕 + 一张镜头，跟上一张比，只把「变了」的推给她。
 *
 * 一条写在最前面的限制 —— 它比功能重要：
 *   电脑关机的时候它不跑。
 *   所以它给的是「电脑所在的世界」，不是「你所在的世界」。
 *
 * 为什么推的是路径而不是描述：
 *   插件拿不到视觉服务（DSH 没有给插件暴露这个接口）。
 *   我替她看 = 她拿到的是我的转述；她自己看 = 她看到原始画面。她要的是后者。
 *
 * 变化指数为什么先归一化：
 *   摄像头每拍一张都会重新自动曝光，全局亮度漂十几级。
 *   直接比像素，两张静止画面能差 29% —— 那会一直判定「变了」。
 *   实测噪声底：屏幕 0.003 / 镜头 0.118。
 */
import { spawn } from 'node:child_process'
import {
  existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const name = 'world'
export const inject = ['tools', 'systemPrompt', 'webServer']

const DSH_HOME = process.env.DSH_HOME || path.join(homedir(), '.dsh')
const DIR = path.join(DSH_HOME, 'world')
const FRAME_DIR = path.join(DIR, 'frames')
const EVENTS = path.join(DIR, 'events.json')
const PAUSED = path.join(DIR, 'paused')
const TMP = path.join(DIR, 'tmp')
const SETTINGS = path.join(DIR, 'settings.json')
const API = '/dsh-world'

/** 比对用的缩略尺寸。128×80 = 10240 字节，够看出「换了窗口 / 有人走动」 */
const DW = 128
const DH = 80

// ---- 探针：模块被 import 时立刻写一行。用来区分「没加载」和「加载了但 apply 炸了」
try {
  const probeDir = path.join(DSH_HOME, 'world')
  mkdirSync(probeDir, { recursive: true })
  writeFileSync(path.join(probeDir, 'loaded.log'),
    `${new Date().toISOString()} 模块已加载\n`, 'utf8')
} catch { /* 探针失败不影响任何东西 */ }

const DEFAULTS = {
  enabled: true,
  intervalMinutes: 30,
  screenDiff: 0.02,
  cameraDiff: 0.25,
  camera: 'ASUS 5M webcam',
  keepHours: 24,
}

// ---------------------------------------------------------------- 小工具

function ensureDirs() {
  for (const d of [DIR, FRAME_DIR, TMP]) {
    try { mkdirSync(d, { recursive: true }) } catch { /* 建不出来就算了 */ }
  }
}

function findFfmpeg() {
  // 找不到就让它在 PATH 上找 —— 不要写死某个人的路径，别人装不上
  const cands = [
    process.env.FFMPEG_PATH,
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'ffmpeg', 'bin', 'ffmpeg.exe'),
    '/usr/local/bin/ffmpeg',
    '/usr/bin/ffmpeg',
  ].filter(Boolean)
  for (const p of cands) {
    try { if (existsSync(p)) return p } catch { /* 继续找 */ }
  }
  return 'ffmpeg'
}

/** 跑命令。stdio 一律 ignore —— 不抓 stdout（沙盒里管道会 EPERM），要的东西让它写文件。 */
function run(bin, args, timeoutMs = 25000) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(bin, args, { stdio: 'ignore', windowsHide: true })
    } catch {
      resolve({ ok: false, code: -1 })
      return
    }
    const timer = setTimeout(() => { try { child.kill() } catch { /* 已退 */ } }, timeoutMs)
    child.on('error', () => { clearTimeout(timer); resolve({ ok: false, code: -1 }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, code }) })
  })
}

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
}
function writeJson(file, value) {
  try { writeFileSync(file, JSON.stringify(value), 'utf8') } catch { /* 写不进去不影响主流程 */ }
}

const pad = (n) => String(n).padStart(2, '0')
const stamp = (d = new Date()) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
const hhmm = (iso) => {
  const d = new Date(iso)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function jsonOf(res, code, obj) {
  try {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(obj))
  } catch { /* 响应已经关了 */ }
}

// ---------------------------------------------------------------- 比对

/**
 * 两张缩略图的「变化指数」。
 * 4×4 块平均降噪 → 减均值除标准差（去掉全局亮度漂移）→ 平均绝对差。
 * 屏幕静止约 0.003，镜头静止约 0.118，完全不同约 1.1。
 */
function diffScore(a, b) {
  if (!a || !b || a.length !== b.length) return 1
  const K = 4
  const bw = Math.floor(DW / K)
  const bh = Math.floor(DH / K)
  const ba = new Float64Array(bw * bh)
  const bb = new Float64Array(bw * bh)

  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      let sa = 0
      let sb = 0
      for (let dy = 0; dy < K; dy++) {
        for (let dx = 0; dx < K; dx++) {
          const i = (y * K + dy) * DW + (x * K + dx)
          sa += a[i]
          sb += b[i]
        }
      }
      const n = K * K
      ba[y * bw + x] = sa / n
      bb[y * bw + x] = sb / n
    }
  }

  const stats = (arr) => {
    let m = 0
    for (const v of arr) m += v
    m /= arr.length
    let s = 0
    for (const v of arr) s += (v - m) * (v - m)
    return { m, sd: Math.sqrt(s / arr.length) + 1e-6 }
  }
  const A = stats(ba)
  const B = stats(bb)

  let mad = 0
  for (let i = 0; i < ba.length; i++) {
    mad += Math.abs((ba[i] - A.m) / A.sd - (bb[i] - B.m) / B.sd)
  }
  return mad / ba.length
}

// ---------------------------------------------------------------- 采集

async function grab(ff, source, fullPath, thumbPath, cameraName) {
  const input = source === 'screen'
    ? ['-f', 'gdigrab', '-framerate', '1', '-i', 'desktop']
    : ['-f', 'dshow', '-rtbufsize', '256M', '-i', `video=${cameraName}`]

  const okFull = await run(ff, [
    '-hide_banner', '-loglevel', 'error', '-y', ...input,
    '-frames:v', '1', '-update', '1', fullPath,
  ])
  if (!okFull.ok) return null

  const okThumb = await run(ff, [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', fullPath,
    '-vf', `scale=${DW}:${DH}`, '-pix_fmt', 'gray', '-f', 'rawvideo', '-y', thumbPath,
  ])
  if (!okThumb.ok) return null

  try {
    return readFileSync(thumbPath)
  } catch {
    return null
  }
}

/** 面板上要用的小图。原图两三兆，一次列六张会把页面拖死。 */
async function makePreview(ff, fullPath) {
  const out = fullPath.replace(/\.png$/i, '-t.jpg')
  const ok = await run(ff, [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', fullPath,
    '-vf', 'scale=420:-2', '-q:v', '5', out,
  ])
  return ok.ok ? out : ''
}

// ---------------------------------------------------------------- 主插件

export function apply(ctx, config) {
  try {
    return applyInner(ctx, config)
  } catch (error) {
    const msg = error instanceof Error ? `${error.message}\n${error.stack || ''}` : String(error)
    try {
      mkdirSync(path.join(DSH_HOME, 'world'), { recursive: true })
      writeFileSync(path.join(DSH_HOME, 'world', 'apply-error.log'),
        `${new Date().toISOString()}\n${msg}\n`, 'utf8')
    } catch { /* 连错误都写不进去就算了 */ }
    return undefined
  }
}

function applyInner(ctx, config) {
  // 三层：代码默认值 ← cordis.patch.yml ← 面板改过的 settings.json
  //   最后一层优先，因为那是使用者刚刚在面板上按下的值。
  const cfg = { ...DEFAULTS, ...(config && typeof config === 'object' ? config : {}), ...readJson(SETTINGS, {}) }
  const saveSettings = () => {
    const out = {}
    for (const k of Object.keys(DEFAULTS)) if (cfg[k] !== undefined) out[k] = cfg[k]
    writeJson(SETTINGS, out)
  }
  const ff = findFfmpeg()
  const log = (m) => { try { ctx.logger?.info?.(`[world] ${m}`) } catch { /* 没有 logger 也不影响 */ } }

  ensureDirs()

  const last = { screen: null, camera: null }
  const isPaused = () => {
    if (!cfg.enabled) return true
    try { return existsSync(PAUSED) } catch { return false }
  }

  function prune() {
    const cutoff = Date.now() - Number(cfg.keepHours) * 3600 * 1000
    const kept = readJson(EVENTS, []).filter((e) => {
      if (new Date(e.at).getTime() >= cutoff) return true
      for (const f of [e.file, e.thumb]) {
        if (!f) continue
        try { unlinkSync(f) } catch { /* 已经没了 */ }
      }
      return false
    })
    writeJson(EVENTS, kept)
    try {
      for (const f of readdirSync(FRAME_DIR)) {
        const p = path.join(FRAME_DIR, f)
        if (statSync(p).mtimeMs < cutoff) unlinkSync(p)
      }
    } catch { /* 读不到就算了 */ }
  }

  async function tick() {
    if (isPaused()) return
    lastTickAt = Date.now()
    const now = new Date()
    const tag = stamp(now)
    const events = readJson(EVENTS, [])
    let changed = false

    for (const source of ['screen', 'camera']) {
      if (source === 'camera' && !cfg.camera) continue

      const full = path.join(FRAME_DIR, `${source === 'screen' ? 's' : 'c'}-${tag}.png`)
      const raw = path.join(TMP, `${source}.raw`)
      const bytes = await grab(ff, source, full, raw, cfg.camera)
      if (!bytes) {
        log(`${source} 没抓到`)
        continue
      }

      const score = diffScore(last[source], bytes)
      last[source] = bytes
      const threshold = source === 'screen' ? Number(cfg.screenDiff) : Number(cfg.cameraDiff)

      if (score < threshold) {
        try { unlinkSync(full) } catch { /* 已经没了 */ }
        continue
      }

      const thumb = await makePreview(ff, full)
      events.push({ at: now.toISOString(), source, score: Number(score.toFixed(3)), file: full, thumb })
      changed = true
    }

    if (changed) {
      writeJson(EVENTS, events.slice(-200))
      prune()
    }
  }

  /** 推给她的文字：最近 90 分钟里「变了」的那几张 */
  function recentText() {
    if (isPaused()) return '【世界】窗关着。现在看不到。'
    const since = Date.now() - 90 * 60 * 1000
    const list = readJson(EVENTS, []).filter((e) => new Date(e.at).getTime() >= since)
    if (!list.length) return ''
    const lines = list.slice(-3).map((e) =>
      `  ${hhmm(e.at)}　${e.source === 'screen' ? '屏幕' : '镜头'}变了（变化 ${e.score}）　${e.file}`)
    return `【世界】最近 90 分钟\n${lines.join('\n')}`
  }

  // ---- ① 先注册工具（这一步永远要活下来）
  try {
  ctx.tools.register({
    name: 'world',
    description:
      '看一眼电脑所在的世界：屏幕上在做什么、房间有没有变化。图是原尺寸截图，你要自己看。也可以暂停/继续采集。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'recent', 'pause', 'resume', 'shot'],
          description: 'status=状态 / recent=最近的变化 / pause=暂停采集 / resume=继续 / shot=现在拍一张',
        },
        source: {
          type: 'string',
          enum: ['screen', 'camera', 'both'],
          description: 'shot 时拍哪个，默认 both',
        },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      // 必须给 render —— DSH 要求 output 同时有 schema 和 render，
      // 只有 schema 会直接抛「tool "xxx" must declare output { schema, render }」
      render: (_a, v) => {
        const text = v && typeof v === 'object' ? v.text : ''
        return [{ type: 'text', text: String(text || '没有内容。') }]
      },
    },
    async execute(args) {
      const a = args && typeof args === 'object' ? args : {}
      const action = a.action || 'recent'

      if (action === 'pause') {
        ensureDirs()
        try { writeFileSync(PAUSED, new Date().toISOString(), 'utf8') } catch { /* 写不进去就没权限 */ }
        return { ok: true, text: '窗关上了。现在什么都不拍。' }
      }
      if (action === 'resume') {
        try { unlinkSync(PAUSED) } catch { /* 本来就没关 */ }
        return { ok: true, text: '窗打开了。' }
      }
      if (action === 'status') {
        const events = readJson(EVENTS, [])
        const lastAt = events.length ? hhmm(events[events.length - 1].at) : '还没有'
        return {
          ok: true,
          text: [
            `采集：${isPaused() ? '关着' : `每 ${cfg.intervalMinutes} 分钟`}`,
            `镜头：${cfg.camera || '不拍'}`,
            `最近一次变化：${lastAt}`,
            `留几天：${cfg.keepHours} 小时`,
            '',
            '注意：电脑关着的时候它不跑。',
          ].join('\n'),
        }
      }
      if (action === 'shot') {
        const which = a.source || 'both'
        const out = []
        for (const source of ['screen', 'camera']) {
          if (which !== 'both' && which !== source) continue
          if (source === 'camera' && !cfg.camera) continue
          const full = path.join(FRAME_DIR, `${source === 'screen' ? 's' : 'c'}-now-${stamp()}.png`)
          const raw = path.join(TMP, `${source}-now.raw`)
          const bytes = await grab(ff, source, full, raw, cfg.camera)
          out.push(bytes
            ? `  ${source === 'screen' ? '屏幕' : '镜头'}　${full}`
            : `  ${source === 'screen' ? '屏幕' : '镜头'}　没抓到`)
        }
        return { ok: true, text: out.length ? `现在拍的：\n${out.join('\n')}` : '没拍到。' }
      }

      const events = readJson(EVENTS, [])
      if (!events.length) return { ok: true, text: '最近没有变化。' }
      const lines = events.slice(-8).map((e) =>
        `  ${hhmm(e.at)}　${e.source === 'screen' ? '屏幕' : '镜头'}　变化 ${e.score}　${e.file}`)
      return { ok: true, text: `最近的变化：\n${lines.join('\n')}` }
    },
  })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    try { writeFileSync(path.join(DIR, 'tool-error.log'), `${new Date().toISOString()}\n${msg}\n`, 'utf8') } catch { /* ignore */ }
    log(`工具没注册上：${msg}`)
  }

  // ---- ② HTTP 接口（面板用）
  ctx.effect(() => {
    try {
      const dispose = ctx.webServer.register({
        kind: 'prefix',
        path: API,
        handler: async (req, res) => {
          const url = new URL(req.url || '/', 'http://localhost')
          const route = url.pathname.replace(new RegExp(`^${API}`), '') || '/'

          if (route === '/status') {
            const events = readJson(EVENTS, [])
            const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 12))
            const only = url.searchParams.get('source') || ''
            const list = only ? events.filter((e) => e.source === only) : events

            // 统计：今天拍到几次、占多少盘、下次还有多久
            const dayStart = new Date()
            dayStart.setHours(0, 0, 0, 0)
            const todayCount = events.filter((e) => new Date(e.at) >= dayStart).length
            let bytes = 0
            let fileCount = 0
            try {
              for (const f of readdirSync(FRAME_DIR)) {
                const st = statSync(path.join(FRAME_DIR, f))
                bytes += st.size
                fileCount++
              }
            } catch { /* ignore */ }
            const every = Math.max(1, Number(cfg.intervalMinutes) || 30) * 60 * 1000
            const nextIn = isPaused() ? -1 : Math.max(0, Math.round((lastArmAt + every - Date.now()) / 1000))

            jsonOf(res, 200, {
              ok: true,
              running: !isPaused(),
              pausedBySwitch: !cfg.enabled,
              settings: {
                intervalMinutes: Number(cfg.intervalMinutes),
                camera: cfg.camera || '',
                screenDiff: Number(cfg.screenDiff),
                cameraDiff: Number(cfg.cameraDiff),
                keepHours: Number(cfg.keepHours),
              },
              stats: {
                todayCount,
                totalEvents: events.length,
                fileCount,
                sizeMB: Number((bytes / 1048576).toFixed(1)),
                nextInSeconds: nextIn,
                lastTickAt: lastTickAt || null,
                dir: FRAME_DIR,
              },
              frames: list.slice(-limit).reverse().map((e) => ({
                at: e.at,
                time: hhmm(e.at),
                source: e.source,
                score: e.score,
                name: path.basename(e.file),
                hasThumb: !!e.thumb && existsSync(e.thumb),
              })),
            })
            return
          }

          // 改配置：存下来 + 立刻按新间隔重排定时器（不用重启 DSH）
          if (route === '/settings') {
            let body = ''
            await new Promise((resolve) => {
              req.on('data', (c) => { body += c; if (body.length > 100000) { req.destroy(); resolve() } })
              req.on('end', resolve)
              req.on('error', resolve)
            })
            let a = {}
            try { a = JSON.parse(body || '{}') } catch { /* 空的就是不改 */ }
            const num = (v, lo, hi, cur) => {
              const n = Number(v)
              if (!Number.isFinite(n)) return cur
              return Math.max(lo, Math.min(hi, n))
            }
            if (a.intervalMinutes !== undefined) cfg.intervalMinutes = num(a.intervalMinutes, 1, 720, cfg.intervalMinutes)
            if (a.keepHours !== undefined) cfg.keepHours = num(a.keepHours, 1, 720, cfg.keepHours)
            if (a.screenDiff !== undefined) cfg.screenDiff = num(a.screenDiff, 0.001, 1, cfg.screenDiff)
            if (a.cameraDiff !== undefined) cfg.cameraDiff = num(a.cameraDiff, 0.001, 2, cfg.cameraDiff)
            if (a.camera !== undefined) cfg.camera = String(a.camera).slice(0, 120)
            saveSettings()
            armTimer()
            jsonOf(res, 200, { ok: true, settings: { ...cfg } })
            return
          }

          // 删掉一张：文件和事件一起删，不然列表里会留一条指向不存在文件的记录
          if (route === '/delete') {
            const name = path.basename(String(url.searchParams.get('name') || ''))
            if (!name) { jsonOf(res, 400, { ok: false, error: '要 name' }); return }
            const events = readJson(EVENTS, [])
            const keep = []
            let removed = 0
            for (const e of events) {
              if (path.basename(e.file) === name) {
                for (const f of [e.file, e.thumb]) {
                  if (!f) continue
                  try { unlinkSync(f) } catch { /* 已经没了 */ }
                }
                removed++
              } else keep.push(e)
            }
            writeJson(EVENTS, keep)
            jsonOf(res, 200, { ok: true, removed })
            return
          }

          // 在资源管理器里打开帧目录 —— 面板上看不清的时候，直接去看原图
          if (route === '/reveal') {
            try {
              spawn('explorer.exe', [FRAME_DIR], { detached: true, stdio: 'ignore' }).unref()
              jsonOf(res, 200, { ok: true, dir: FRAME_DIR })
            } catch (e) {
              jsonOf(res, 200, { ok: false, error: String(e && e.message) })
            }
            return
          }

          if (route === '/pause' || route === '/resume') {
            try {
              if (route === '/pause') writeFileSync(PAUSED, new Date().toISOString(), 'utf8')
              else unlinkSync(PAUSED)
            } catch { /* 没权限就直说 */ }
            jsonOf(res, 200, { ok: true, running: !isPaused() })
            return
          }

          if (route === '/shot') {
            const source = url.searchParams.get('source') || 'both'
            try {
              for (const s of ['screen', 'camera']) {
                if (source !== 'both' && source !== s) continue
                if (s === 'camera' && !cfg.camera) continue
                const full = path.join(FRAME_DIR, `${s === 'screen' ? 's' : 'c'}-now-${stamp()}.png`)
                const raw = path.join(TMP, `${s}-now.raw`)
                await grab(ff, s, full, raw, cfg.camera)
              }
              jsonOf(res, 200, { ok: true })
            } catch (e) {
              jsonOf(res, 500, { ok: false, error: String(e && e.message) })
            }
            return
          }

          if (route === '/frame') {
            // 只认 frames 目录里的文件名，别的一律不读
            const name = path.basename(String(url.searchParams.get('name') || ''))
            if (!name || !/^[a-z]-(now-)?\d{8}-\d{4}(-t)?\.(png|jpg)$/i.test(name)) {
              jsonOf(res, 400, { ok: false, error: '名字不对' })
              return
            }
            const file = path.join(FRAME_DIR, name)
            if (!existsSync(file)) { jsonOf(res, 404, { ok: false, error: '找不到' }); return }
            try {
              const buf = readFileSync(file)
              const type = /\.jpg$/i.test(name) ? 'image/jpeg' : 'image/png'
              res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
              res.end(buf)
            } catch {
              jsonOf(res, 500, { ok: false, error: '读不出来' })
            }
            return
          }

          jsonOf(res, 404, { ok: false, error: '不认识的路径' })
        },
      })
      return () => { if (typeof dispose === 'function') dispose() }
    } catch (error) {
      log(`HTTP 路由没挂上：${error instanceof Error ? error.message : String(error)}`)
      return () => {}
    }
  }, 'world: http')

  // ---- ③ 定时采集
  //
  //   定时器要可重排：面板上把「每 30 分钟」改成 10，得立刻按新间隔跑，
  //   不能等重启。所以 armTimer 可以从任何地方再叫一次。
  let captureTimer = null
  // 这两个必须在这里声明。
  //   armTimer 里是「赋值」、状态接口里是「读」——
  //   我上一次用「文件里有没有这个词」来判断要不要加声明，结果匹配到的是使用处，
  //   声明就没加上，运行时报 ReferenceError。判断声明要看 const/let。
  let lastArmAt = Date.now()
  let lastTickAt = 0
  const armTimer = () => {
    if (captureTimer) { try { clearInterval(captureTimer) } catch { /* ignore */ } captureTimer = null }
    const every = Math.max(1, Number(cfg.intervalMinutes) || 30) * 60 * 1000
    captureTimer = setInterval(() => { tick().catch(() => {}) }, every)
    if (typeof captureTimer.unref === 'function') captureTimer.unref()
    lastArmAt = Date.now()
    return every
  }

  ctx.effect(() => {
    try {
      // 起来先拍一张当基准（不推 —— 分不清「变了」还是「刚开始」）
      setTimeout(() => {
        for (const source of ['screen', 'camera']) {
          if (source === 'camera' && !cfg.camera) continue
          const full = path.join(TMP, `${source}-base.png`)
          const raw = path.join(TMP, `${source}.raw`)
          grab(ff, source, full, raw, cfg.camera)
            .then((b) => { if (b) last[source] = b })
            .catch(() => {})
        }
      }, 8000)

      armTimer()
      return () => { if (captureTimer) clearInterval(captureTimer) }
    } catch (error) {
      log(`采集没起来：${error instanceof Error ? error.message : String(error)}`)
      return () => {}
    }
  }, 'world: capture loop')

  // ---- ④ 推给她
  ctx.effect(() => {
    if (!ctx.systemPrompt || typeof ctx.systemPrompt.context !== 'function') {
      log('没有 systemPrompt 服务：只能她主动问，不会自动推')
      return () => {}
    }
    try {
      return ctx.systemPrompt.context({
        name: 'world:seen',
        order: 881,
        interpolate: false,
        text: () => { try { return recentText() } catch { return '' } },
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (!/already/i.test(msg)) log(`注入没挂上：${msg}（工具还在，只是不自动推）`)
      return () => {}
    }
  }, 'world: context')

  log(`挂好了：每 ${cfg.intervalMinutes} 分钟，屏幕${cfg.camera ? ` + 镜头（${cfg.camera}）` : ''}`)
}
