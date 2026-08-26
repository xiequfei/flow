export const name = 'catalog'
export const inject = ['layout']

export function apply(ctx) {
  const publish = () => {
    ctx.layout.send({
      harness: ctx.get('harness')
        ? { url: ctx.harness.url, error: ctx.harness.error }
        : null,
      oauth: Object.values(ctx.get('oauth') ?? {}).map(({ id, label, authed, error }) => ({
        id,
        label,
        authed: !!authed,
        error: error ? String(error).split('\n')[0] : null,
      })),
      failed: ctx.plugins.filter((p) => p.status === 'failed').map((p) => p.name),
      lmstudio: ctx.get('lmstudio')
        ? { peers: ctx.lmstudio.peers, lan: ctx.lmstudio.lan, port: ctx.lmstudio.controlPort }
        : null,
    })
  }
  publish()
  ctx.on('harness/change', publish)
  ctx.on('oauth/change', publish)
  ctx.on('lmstudio/change', publish)
  ctx.on('service/provide', publish)
  ctx.on('plugin/update', publish)
}
