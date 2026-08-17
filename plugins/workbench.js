export const name = 'workbench'
export const inject = ['layout', 'harness']

export function apply(ctx) {
  const show = () => {
    if (ctx.harness.url) ctx.layout.loadMain(ctx.harness.url)
    else if (ctx.harness.error) ctx.layout.showMessage('Harness did not start', ctx.harness.error)
    else ctx.layout.showMessage('Starting DeepSeek Harness…', 'The harness plugin spawns dsh and loads its web surface here.')
  }
  show()
  ctx.on('harness/change', show)
}
