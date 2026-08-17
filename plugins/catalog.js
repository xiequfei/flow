export const name = 'catalog'
export const inject = ['layout']

export function apply(ctx) {
  const publish = () => {
    ctx.layout.send({
      plugins: ctx.plugins.map(({ name, status, inject, error }) => ({
        name,
        status,
        inject,
        error: error ? String(error.message ?? error) : null,
      })),
      harness: ctx.get('harness')
        ? { url: ctx.harness.url, error: ctx.harness.error }
        : null,
      oauth: snapshotOauth(ctx.get('oauth')),
    })
  }
  publish()
  ctx.on('plugin/update', publish)
  ctx.on('harness/change', publish)
  ctx.on('oauth/change', publish)
  ctx.on('service/provide', publish)
}

function snapshotOauth(relays) {
  if (!relays) return null
  const out = {}
  for (const id of ['grok', 'chatgpt', 'claude']) {
    const r = relays[id]
    out[id] = r ? { authed: Boolean(r.authed), error: r.error || null } : null
  }
  return out
}
