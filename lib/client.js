// world —— 世界 / 窗（网页半边 v2）
//
// 为什么要有这一页：
//   它一直在拍屏幕和房间。这件事不该只让她能关 ——
//   小綱也得能一眼看见「在拍什么、拍到了什么」，而且不用经过她就能关。
//
// v1 只有四件事：看在不在跑 / 看最近六张 / 暂停 / 现在拍一张。
// v2 补的是「日常真的会用到的」：
//   · 配置能改（间隔、阈值、镜头、保留时长）—— 改完立刻生效，不用重启
//   · 统计（今天拍到几次、占多少盘、下次还有多久）
//   · 历史可翻（只看屏幕 / 只看镜头）
//   · 单张可删、目录可打开
//
// 一条没变的：这是她的东西，界面只做「看」和「关」，不做「替她看」。

window.__ModuleLoader__.load({
  id: 'world',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const inject = ['slots']
    const h = React.createElement

    const B = '/dsh-world'
    const KEY = 'world'

    const S = {
      wrap: { height: '100%', overflowY: 'auto', padding: '10px 10px 26px', fontSize: 12, lineHeight: 1.55 },
      card: { borderRadius: 9, border: '1px solid rgba(0,0,0,.10)', background: 'rgba(255,255,255,.62)', padding: '9px 10px', marginBottom: 8 },
      label: { fontSize: 11, opacity: 0.66 },
      row: { display: 'flex', gap: 6, alignItems: 'center' },
      btn: { padding: '6px 9px', borderRadius: 7, border: '1px solid rgba(0,0,0,.16)',
             background: 'rgba(255,255,255,.85)', font: 'inherit', fontSize: 12, cursor: 'pointer', color: '#1e1e2a' },
      btnMain: { padding: '6px 9px', borderRadius: 7, border: '1px solid #1e1e2a',
                 background: '#1e1e2a', color: '#f4efe4', font: 'inherit', fontSize: 12, cursor: 'pointer' },
      btnSm: { padding: '3px 7px', borderRadius: 6, border: '1px solid rgba(0,0,0,.16)',
               background: 'rgba(255,255,255,.85)', font: 'inherit', fontSize: 11, cursor: 'pointer', color: '#1e1e2a' },
      num: { width: 62, padding: '3px 5px', borderRadius: 6, border: '1px solid rgba(0,0,0,.14)',
             background: 'rgba(255,255,255,.85)', font: 'inherit', fontSize: 11, textAlign: 'center', color: '#1e1e2a' },
      txt: { flex: 1, minWidth: 0, padding: '4px 7px', borderRadius: 6, border: '1px solid rgba(0,0,0,.14)',
             background: 'rgba(255,255,255,.85)', font: 'inherit', fontSize: 11, color: '#1e1e2a' },
      dot: (on) => ({ width: 8, height: 8, borderRadius: 4, background: on ? '#3f9e6b' : '#b9b2a4', display: 'inline-block', marginRight: 6 }),
      thumb: { width: '100%', display: 'block', borderRadius: 7, border: '1px solid rgba(0,0,0,.10)', cursor: 'zoom-in', background: '#e6e8ec' },
      meta: { fontSize: 11, opacity: 0.72, marginTop: 3, display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
      empty: { fontSize: 12, opacity: 0.55, padding: '16px 6px', textAlign: 'center' },
      err: { fontSize: 11, color: '#b03a2e', marginTop: 5 },
      stat: { display: 'flex', justifyContent: 'space-between', fontSize: 11, opacity: 0.8, padding: '1px 0' },
      item: { marginBottom: 9 },
    }

    const get = (p, o) => fetch(B + p, o).then((r) => r.json())
    const post = (p, body) =>
      fetch(B + p, {
        method: 'POST',
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      }).then((r) => r.json())

    const fmtAgo = (sec) => {
      if (sec < 0) return '—'
      if (sec < 60) return `${sec} 秒后`
      const m = Math.round(sec / 60)
      if (m < 60) return `${m} 分钟后`
      const hh = Math.floor(m / 60)
      return `${hh} 小时 ${m % 60} 分后`
    }

    function Panel() {
      const [st, setSt] = React.useState(null)
      const [err, setErr] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [zoom, setZoom] = React.useState('')
      const [filter, setFilter] = React.useState('')
      const [showCfg, setShowCfg] = React.useState(false)
      const [draft, setDraft] = React.useState(null)

      const load = React.useCallback(() => {
        const q = filter ? `&source=${filter}` : ''
        get(`/status?limit=14${q}`)
          .then((r) => {
            if (r && r.ok) {
              setSt(r)
              setDraft((d) => d || r.settings)   // 第一次填草稿，之后不覆盖正在编辑的值
            } else setErr('读不到状态')
          })
          .catch((e) => setErr(String(e && e.message)))
      }, [filter])

      React.useEffect(() => {
        load()
        const t = setInterval(load, 10000)
        return () => clearInterval(t)
      }, [load])

      const act = (p, body) => {
        setBusy(true)
        setErr('')
        post(p, body)
          .then(() => load())
          .catch((e) => setErr(String(e && e.message)))
          .finally(() => setBusy(false))
      }

      const saveCfg = () => {
        if (!draft) return
        setBusy(true)
        post('/settings', {
          intervalMinutes: Number(draft.intervalMinutes),
          keepHours: Number(draft.keepHours),
          screenDiff: Number(draft.screenDiff),
          cameraDiff: Number(draft.cameraDiff),
          camera: draft.camera,
        })
          .then((r) => {
            if (r && r.ok) {
              setShowCfg(false)
              setDraft(null)          // 让下一次 load 重新填
              load()
            } else setErr('保存失败')
          })
          .catch((e) => setErr(String(e && e.message)))
          .finally(() => setBusy(false))
      }

      const delFrame = (name) => {
        setBusy(true)
        post(`/delete?name=${encodeURIComponent(name)}`)
          .then(() => load())
          .catch((e) => setErr(String(e && e.message)))
          .finally(() => setBusy(false))
      }

      if (!st) return h('div', { style: S.wrap }, h('div', { style: S.empty }, err || '读取中…'))

      const frames = st.frames || []
      const stats = st.stats || {}
      const cfgv = draft || st.settings || {}

      return h('div', { style: S.wrap },
        // ── 状态
        h('div', { style: S.card },
          h('div', { style: { fontSize: 13, marginBottom: 5 } },
            h('span', { style: S.dot(st.running) }),
            st.running ? `在拍 · 每 ${st.settings.intervalMinutes} 分钟` : '关着 · 什么都不拍',
          ),
          st.running
            ? h('div', { style: S.stat }, h('span', { style: S.label }, '下一张'), h('span', null, fmtAgo(stats.nextInSeconds)))
            : null,
          h('div', { style: S.stat }, h('span', { style: S.label }, '今天'), h('span', null, `${stats.todayCount || 0} 张`)),
          h('div', { style: S.stat }, h('span', { style: S.label }, '占用'), h('span', null, `${stats.sizeMB || 0} MB · ${stats.fileCount || 0} 个文件`)),
          h('div', { style: S.stat }, h('span', { style: S.label }, '镜头'), h('span', null, st.settings.camera || '不拍')),
        ),

        // ── 操作
        h('div', { style: { ...S.row, marginBottom: 8 } },
          h('button', {
            style: st.running ? S.btn : S.btnMain,
            disabled: busy,
            onClick: () => act(st.running ? '/pause' : '/resume'),
          }, st.running ? '暂停' : '继续'),
          h('button', { style: S.btn, disabled: busy, onClick: () => act('/shot') }, busy ? '…' : '现在拍一张'),
          h('button', { style: S.btn, onClick: () => act('/reveal') }, '打开目录'),
        ),

        // ── 设置（可折叠）
        h('div', { style: S.card },
          h('div', { style: { ...S.row, cursor: 'pointer' }, onClick: () => setShowCfg(!showCfg) },
            h('span', { style: { fontSize: 12 } }, showCfg ? '▾ 设置' : '▸ 设置'),
            h('span', { style: { flex: 1 } }),
            h('span', { style: S.label }, `阈值 ${st.settings.screenDiff} / ${st.settings.cameraDiff}`),
          ),
          showCfg
            ? h('div', { style: { marginTop: 7, paddingTop: 7, borderTop: '1px dashed rgba(0,0,0,.14)' } },
                h('div', { style: { ...S.row, marginBottom: 5 } },
                  h('span', { style: { width: 62, ...S.label } }, '每几分钟'),
                  h('input', {
                    style: S.num, type: 'number', min: 1, max: 720, value: cfgv.intervalMinutes,
                    onChange: (e) => setDraft({ ...cfgv, intervalMinutes: e.target.value }),
                  }),
                  h('span', { style: { width: 58, ...S.label, textAlign: 'right' } }, '保留小时'),
                  h('input', {
                    style: S.num, type: 'number', min: 1, max: 720, value: cfgv.keepHours,
                    onChange: (e) => setDraft({ ...cfgv, keepHours: e.target.value }),
                  }),
                ),
                h('div', { style: { ...S.row, marginBottom: 5 } },
                  h('span', { style: { width: 62, ...S.label } }, '屏幕阈值'),
                  h('input', {
                    style: S.num, type: 'number', step: '0.005', min: 0.001, max: 1, value: cfgv.screenDiff,
                    onChange: (e) => setDraft({ ...cfgv, screenDiff: e.target.value }),
                  }),
                  h('span', { style: { width: 58, ...S.label, textAlign: 'right' } }, '镜头阈值'),
                  h('input', {
                    style: S.num, type: 'number', step: '0.01', min: 0.001, max: 2, value: cfgv.cameraDiff,
                    onChange: (e) => setDraft({ ...cfgv, cameraDiff: e.target.value }),
                  }),
                ),
                h('div', { style: { ...S.row, marginBottom: 6 } },
                  h('span', { style: { width: 62, ...S.label } }, '镜头'),
                  h('input', {
                    style: S.txt, type: 'text', value: cfgv.camera || '',
                    placeholder: '留空 = 不拍镜头',
                    onChange: (e) => setDraft({ ...cfgv, camera: e.target.value }),
                  }),
                ),
                h('div', { style: { ...S.row } },
                  h('button', { style: S.btnMain, onClick: saveCfg, disabled: busy }, '保存（立刻生效）'),
                  h('button', { style: S.btn, onClick: () => { setShowCfg(false); setDraft(null) } }, '取消'),
                ),
                h('div', { style: { ...S.label, marginTop: 6 } },
                  '阈值越小越敏感。屏幕静止时约 0.003，镜头静止时约 0.118（摄像头重新曝光会造成噪声）。'),
              )
            : null,
        ),

        // ── 历史
        h('div', { style: { ...S.row, marginBottom: 6 } },
          h('span', { style: S.label }, `最近 ${frames.length} 次变化`),
          h('span', { style: { flex: 1 } }),
          ...[['', '全部'], ['screen', '屏幕'], ['camera', '镜头']].map(([v, t]) =>
            h('button', {
              key: v || 'all',
              style: filter === v ? S.btnMain : S.btnSm,
              onClick: () => setFilter(v),
            }, t)),
        ),

        frames.length === 0
          ? h('div', { style: S.empty }, st.running ? '还没有「变了」的画面。\n世界一直没动。' : '关着的时候不记录。')
          : h('div', null,
              ...frames.map((f) => h('div', { key: f.at + f.source, style: S.item },
                h('img', {
                  src: B + '/frame?name=' + encodeURIComponent(f.name.replace(/\.png$/i, '-t.jpg')),
                  style: S.thumb, alt: '',
                  onClick: () => setZoom(B + '/frame?name=' + encodeURIComponent(f.name)),
                  onError: (e) => { e.currentTarget.style.display = 'none' },
                }),
                h('div', { style: S.meta },
                  h('span', null, `${f.time} · ${f.source === 'screen' ? '屏幕' : '镜头'}`),
                  h('span', { style: { ...S.row } },
                    h('span', { style: { opacity: 0.75 } }, `变化 ${f.score}`),
                    h('button', { style: S.btnSm, onClick: () => delFrame(f.name) }, '删'),
                  ),
                ),
              )),
            ),

        err ? h('div', { style: S.err }, err) : null,

        h('div', { style: { ...S.label, marginTop: 12 } },
          '电脑关机的时候它不跑。所以这里给的是「电脑所在的世界」。'),

        zoom
          ? h('div', {
              onClick: () => setZoom(''),
              style: { position: 'fixed', inset: 0, background: 'rgba(10,10,14,.88)', zIndex: 9999,
                       display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out', padding: 20 },
            }, h('img', { src: zoom, style: { maxWidth: '100%', maxHeight: '100%', borderRadius: 6 } }))
          : null,
      )
    }

    function Title() { return h('span', { style: { fontSize: 12 } }, '世界') }

    function apply(ctx) {
      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => {
        let disposed = false
        let poll = 0
        let offTab = null
        let offBody = null
        let offTitle = null

        const cleanup = () => {
          disposed = true
          if (poll) { try { clearTimeout(poll) } catch { /* ignore */ } poll = 0 }
          for (const fn of [offBody, offTitle, offTab]) {
            if (typeof fn === 'function') { try { fn() } catch { /* ignore */ } }
          }
          offTab = offBody = offTitle = null
        }

        const attempt = () => {
          if (disposed) return
          const tabs = typeof ctx.get === 'function' ? ctx.get('sidebarRightTabs') : null
          if (!tabs || typeof tabs.register !== 'function') { poll = setTimeout(attempt, 250); return }
          try {
            offTab = tabs.register({
              id: KEY, kind: KEY, keepMounted: true,
              title: () => '世界',
              guide: [{ id: 'world', order: 130, title: () => '世界 · 窗', description: () => '每半小时拍一张屏幕和房间，只推变了的那张' }],
            })
            offBody = ctx.slots.register({ name: 'sidebar.right.pane.tab', key: KEY }, Panel)
            offTitle = ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: KEY }, Title)
          } catch { /* 注册被拒就安静放弃 */ }
        }

        attempt()
        return cleanup
      }), 'world: sidebar tab')
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
