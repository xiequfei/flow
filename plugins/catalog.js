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
    })
  }
  publish()
  ctx.on('harness/change', publish)
  ctx.on('oauth/change', publish)
  ctx.on('service/provide', publish)
}
