// dsh-web-remote / lib/jobs.js
// 后台任务登记表：下载/安装不再阻塞事件循环，且能报进度。
const registry = new Map()

export function startJob(id, kind, runner) {
  const job = { id, kind, state: 'running', startedAt: Date.now(), finishedAt: 0, received: 0, total: 0, message: '', error: '', result: null }
  registry.set(id, job)
  Promise.resolve()
    .then(() => runner(job))
    .then((result) => {
      job.state = 'done'
      job.result = result || null
      job.finishedAt = Date.now()
      job.message = job.message || '完成'
    })
    .catch((error) => {
      job.state = 'failed'
      job.error = String((error && error.message) || error)
      job.finishedAt = Date.now()
    })
  return job
}

export function listJobs() {
  const now = Date.now()
  const out = []
  for (const [id, job] of registry) {
    // 完成超过 60 秒的自动清理
    if (job.finishedAt && now - job.finishedAt > 60000) { registry.delete(id); continue }
    out.push({
      id: job.id, kind: job.kind, state: job.state,
      received: job.received, total: job.total,
      percent: job.total ? Math.min(100, Math.round((job.received / job.total) * 100)) : (job.state === 'done' ? 100 : 0),
      indeterminate: !job.total && job.state === 'running',
      message: job.message, error: job.error,
      authUrl: job.authUrl || (job.result && job.result.authUrl) || ''
    })
  }
  return out
}

export function getJob(id) { return registry.get(id) || null }

export function isRunning(kind) {
  for (const job of registry.values()) if (job.kind === kind && job.state === 'running') return true
  return false
}

// 流式下载：边下边记进度
export async function downloadWithProgress(url, target, job) {
  const fs = await import('node:fs')
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error('下载失败 HTTP ' + res.status)
  job.total = Number(res.headers.get('content-length') || 0)
  job.message = '正在下载 ' + Math.round(job.total / 1048576) + 'MB'
  const chunks = []
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(Buffer.from(value))
    job.received += value.length
    job.message = '已下载 ' + (job.received / 1048576).toFixed(1) + 'MB' + (job.total ? ' / ' + (job.total / 1048576).toFixed(1) + 'MB' : '')
  }
  fs.writeFileSync(target, Buffer.concat(chunks))
  return { bytes: job.received, path: target }
}
