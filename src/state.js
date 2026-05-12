const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000
const AVATAR_TTL_MS  =  1 * 60 * 60 * 1000

class TTLMap {
    constructor(ttlMs = DEFAULT_TTL_MS) {
        this._ttl    = ttlMs
        this._data   = new Map()
        this._timers = new Map()
    }

    set(key, value) {
        if (this._timers.has(key)) clearTimeout(this._timers.get(key))
        this._data.set(key, value)
        this._timers.set(key, setTimeout(() => this.delete(key), this._ttl))
        return this
    }

    get(key)   { return this._data.get(key) }
    has(key)   { return this._data.has(key) }

    delete(key) {
        if (this._timers.has(key)) {
            clearTimeout(this._timers.get(key))
            this._timers.delete(key)
        }
        return this._data.delete(key)
    }

    values()   { return this._data.values() }
    keys()     { return this._data.keys() }
    entries()  { return this._data.entries() }
    get size() { return this._data.size }
}

class TTLSet {
    constructor(ttlMs = DEFAULT_TTL_MS) {
        this._ttl    = ttlMs
        this._timers = new Map()
    }

    add(key) {
        if (this._timers.has(key)) clearTimeout(this._timers.get(key))
        this._timers.set(key, setTimeout(() => this.delete(key), this._ttl))
        return this
    }

    has(key)    { return this._timers.has(key) }

    delete(key) {
        if (this._timers.has(key)) {
            clearTimeout(this._timers.get(key))
            this._timers.delete(key)
        }
        return this
    }
}

export const discordToWA         = new TTLMap()
export const waToDiscord         = new TTLMap()
export const waQuoteStore        = new TTLMap()
export const waMessageMeta       = new TTLMap()
export const waContentCache      = new TTLMap()
export const discordContentCache = new TTLMap()
export const webhookMessageIds   = new TTLMap()
export const avatarCache         = new TTLMap(AVATAR_TTL_MS)
export const editedMsgCache      = new TTLSet(15_000)
