/** Cordis-shaped Context: plugins, services, inject, events, reversible effects. */

export class Context {
  constructor() {
    this.services = Object.create(null)
    this.plugins = []
    this._pending = []
    this._listeners = new Map()
    this._disposers = []
    this._flushing = null
  }

  get(name) {
    return this.services[name]
  }

  provide(name, value) {
    if (Object.hasOwn(this.services, name)) throw new Error(`already provided: ${name}`)
    this.services[name] = value
    this[name] = value
    this.emit('service/provide', { name })
    const stop = () => {
      if (!Object.hasOwn(this.services, name)) return
      delete this.services[name]
      delete this[name]
      this.emit('service/remove', { name })
    }
    this._disposers.push(stop)
    this._flush()
    return stop
  }

  effect(setup) {
    const dispose = setup()
    if (typeof dispose === 'function') this._disposers.push(dispose)
    return dispose
  }

  on(event, fn) {
    const list = this._listeners.get(event) ?? []
    list.push(fn)
    this._listeners.set(event, list)
    const off = () => {
      const next = (this._listeners.get(event) ?? []).filter((f) => f !== fn)
      this._listeners.set(event, next)
    }
    this._disposers.push(off)
    return off
  }

  emit(event, payload) {
    for (const fn of [...(this._listeners.get(event) ?? [])]) fn(payload)
  }

  async plugin(plugin, config = {}) {
    const name = plugin.name ?? 'anonymous'
    const inject = plugin.inject ?? []
    const rec = { name, inject, config, status: 'pending', error: null, dispose: null }
    this.plugins.push(rec)
    this.emit('plugin/update', rec)
    const mount = async () => {
      if (rec.status === 'mounted' || rec.status === 'failed') return true
      if (inject.some((d) => !Object.hasOwn(this.services, d))) return false
      rec.status = 'mounting'
      this.emit('plugin/update', rec)
      try {
        const dispose = await plugin.apply(this, config)
        rec.dispose = typeof dispose === 'function' ? dispose : () => {}
        rec.status = 'mounted'
      } catch (err) {
        rec.status = 'failed'
        rec.error = err
        rec.dispose = () => {}
      }
      this.emit('plugin/update', rec)
      return true
    }
    if (!(await mount())) this._pending.push(mount)
  }

  async idle() {
    if (this._flushing) await this._flushing
    await this._flush()
  }

  async _flush() {
    if (this._flushing) return this._flushing
    this._flushing = this._flushLoop()
    try {
      await this._flushing
    } finally {
      this._flushing = null
    }
  }

  async _flushLoop() {
    let again = true
    while (again) {
      again = false
      const still = []
      for (const mount of this._pending) {
        if (!(await mount())) still.push(mount)
        else again = true
      }
      this._pending = still
    }
  }

  async dispose() {
    for (const rec of [...this.plugins].reverse()) {
      try {
        await rec.dispose?.()
      } catch {}
    }
    for (const d of this._disposers.reverse()) {
      try {
        await d()
      } catch {}
    }
    this._disposers = []
    this._pending = []
  }
}
