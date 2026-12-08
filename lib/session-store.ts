import type { SessionData, SessionDataStore } from "@auth0/nextjs-auth0/types"
import { Redis } from "@upstash/redis"

// Redis expiry for abandoned sessions.
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 3

const KEY_PREFIX = "auth0:session:"

// Atomic update-if-exists, so a rolling write cannot recreate a session that
// logout just deleted.
const UPDATE_IF_EXISTS = `
if redis.call('exists', KEYS[1]) == 1 then
  redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2])
  return 1
end
return 0`

// Kept on globalThis so a hot reload in development does not sign everyone out.
const memorySessions = ((
  globalThis as { __auth0Sessions?: Map<string, SessionData> }
).__auth0Sessions ??= new Map<string, SessionData>())

// Local development only: sessions are lost on restart and not shared between
// serverless instances.
function createMemoryStore(): SessionDataStore {
  return {
    get: async (id) => memorySessions.get(id) ?? null,
    set: async (id, session) => {
      memorySessions.set(id, session)
    },
    delete: async (id) => {
      memorySessions.delete(id)
    },
    update: async (id, session) => {
      if (!memorySessions.has(id)) return false
      memorySessions.set(id, session)
      return true
    },
  }
}

export function createSessionStore(): SessionDataStore {
  const url = process.env.KV_REST_API_URL
  const token = process.env.KV_REST_API_TOKEN

  if (!url?.startsWith("https://") || !token) {
    if (
      process.env.NODE_ENV === "production" &&
      process.env.NEXT_PHASE !== "phase-production-build"
    ) {
      console.warn(
        "KV_REST_API_URL / KV_REST_API_TOKEN are missing or invalid. Falling back to in-memory sessions."
      )
    }
    return createMemoryStore()
  }

  const redis = new Redis({ url, token })

  return {
    async get(id) {
      return redis.get<SessionData>(KEY_PREFIX + id)
    },
    async set(id, session) {
      await redis.set(KEY_PREFIX + id, session, { ex: SESSION_TTL_SECONDS })
    },
    async delete(id) {
      await redis.del(KEY_PREFIX + id)
    },
    async update(id, session) {
      const result = await redis.eval(
        UPDATE_IF_EXISTS,
        [KEY_PREFIX + id],
        [JSON.stringify(session), SESSION_TTL_SECONDS]
      )
      return result === 1
    },
  }
}
