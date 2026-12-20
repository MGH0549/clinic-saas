import pg from 'pg'
export function availabilityCache(connectionString: string) {
  const entries = new Map<string, { expires: number; value: Promise<unknown> }>()
  const listener = new pg.Client({ connectionString, connectionTimeoutMillis: 3000 })
  let active = false
  function clear() {
    active = false
    entries.clear()
  }
  listener.on('error', clear)
  listener.on('end', clear)
  listener.on('notification', (event) => {
    for (const key of entries.keys()) if (key.startsWith(event.payload + ':')) entries.delete(key)
  })
  void listener
    .connect()
    .then(() => listener.query('LISTEN availability_changed'))
    .then(() => {
      active = true
    })
    .catch(clear)
  return {
    async close() {
      clear()
      await listener.end()
    },
    async get(key: string, load: () => Promise<unknown>) {
      if (!active) return load()
      const cached = entries.get(key)
      if (cached && cached.expires > Date.now()) return cached.value
      if (entries.size >= 500) entries.delete(entries.keys().next().value!)
      const value = load().catch((err) => {
        entries.delete(key)
        throw err
      })
      entries.set(key, { value, expires: Date.now() + 15000 })
      return value
    },
  }
}
