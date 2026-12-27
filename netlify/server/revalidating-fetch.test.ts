import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { revalidatingFetch, type ResponseStore } from "./revalidating-fetch.ts"

const TEST_URL = "https://api.github.com/repos/unjs/ungh"

function memoryStore() {
  const entries = new Map<string, Response>()
  const store: ResponseStore = {
    async match(key) {
      return entries.get(key)?.clone()
    },
    async put(key, response) {
      entries.set(key, response)
    },
  }
  return { entries, store: async () => store }
}

/** Drops entries past their `max-age`, as the Cache API does. */
function expiringStore() {
  const entries = new Map<string, { response: Response; expires: number }>()
  let puts = 0
  const store: ResponseStore = {
    async match(key) {
      const found = entries.get(key)
      return found && found.expires > Date.now() ? found.response.clone() : undefined
    },
    async put(key, response) {
      puts++
      const maxAge = /max-age=(\d+)/.exec(response.headers.get("cache-control") ?? "")?.[1]
      entries.set(key, { response, expires: Date.now() + Number(maxAge) * 1000 })
    },
  }
  return { puts: () => puts, store: async () => store }
}

function upstream(respond: (request: Request) => Response) {
  const requests: Request[] = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    requests.push(request)
    return respond(request)
  }
  return { requests, fetch }
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json; charset=utf-8", etag: 'W/"a"', ...headers },
  })

describe("revalidatingFetch", () => {
  it("revalidates with the stored ETag and answers a 304 with the stored body", async () => {
    const { store } = memoryStore()
    const { requests, fetch } = upstream((request) =>
      request.headers.get("if-none-match") === 'W/"a"'
        ? new Response(null, { status: 304, headers: { "x-ratelimit-remaining": "4999" } })
        : json({ stars: 1 }, { link: '<https://api.github.com/x?page=2>; rel="next"' }),
    )
    const cachedFetch = revalidatingFetch(store, { fetch })

    const first = await cachedFetch(TEST_URL)
    assert.deepEqual(await first.json(), { stars: 1 })
    assert.equal(requests[0]?.headers.get("if-none-match"), null)

    const second = await cachedFetch(TEST_URL)
    assert.equal(requests[1]?.headers.get("if-none-match"), 'W/"a"')
    assert.equal(second.status, 200)
    assert.deepEqual(await second.json(), { stars: 1 })
    assert.equal(second.headers.get("x-ratelimit-remaining"), "4999")
    assert.equal(second.headers.get("content-type"), "application/json; charset=utf-8")
    assert.equal(second.headers.get("link"), '<https://api.github.com/x?page=2>; rel="next"')
  })

  it("renews an entry on a 304 once half its retention has passed", async (t) => {
    const HOUR = 60 * 60 * 1000
    t.mock.timers.enable({ apis: ["Date"], now: 0 })
    const expiring = expiringStore()
    const { requests, fetch } = upstream((request) =>
      request.headers.get("if-none-match") === 'W/"a"'
        ? new Response(null, { status: 304 })
        : json({ stars: 1 }, { link: '<https://api.github.com/x?page=2>; rel="next"' }),
    )
    const cachedFetch = revalidatingFetch(expiring.store, { fetch })

    await cachedFetch(TEST_URL)
    t.mock.timers.tick(24 * HOUR)
    await cachedFetch(TEST_URL)
    assert.equal(expiring.puts(), 1, "renewed too early")

    // 10 more days, read every 6 hours as when the CDN revalidates.
    for (let i = 0; i < 40; i++) {
      t.mock.timers.tick(6 * HOUR)
      const response = await cachedFetch(TEST_URL)
      assert.deepEqual(await response.json(), { stars: 1 })
      assert.equal(response.headers.get("link"), '<https://api.github.com/x?page=2>; rel="next"')
    }
    const full = requests.filter((request) => !request.headers.has("if-none-match"))
    assert.equal(full.length, 1)
    assert.equal(expiring.puts(), 9)
  })

  it("answers a 304 when renewing the entry fails", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 0 })
    const errors: unknown[] = []
    const { store } = memoryStore()
    const { fetch } = upstream((request) =>
      request.headers.has("if-none-match") ? new Response(null, { status: 304 }) : json({ ok: 1 }),
    )
    const options = { fetch, onError: (error: unknown) => errors.push(error) }
    await revalidatingFetch(store, options)(TEST_URL)
    t.mock.timers.tick(47 * 60 * 60 * 1000)
    const cache = await store()
    const readOnly: ResponseStore = {
      match: (key) => cache.match(key),
      put: async () => Promise.reject(new Error("full")),
    }
    const response = await revalidatingFetch(async () => readOnly, options)(TEST_URL)
    assert.deepEqual(await response.json(), { ok: 1 })
    assert.equal(errors.length, 1)
  })

  it("replaces the stored body when upstream changed", async () => {
    const { store } = memoryStore()
    let stars = 1
    const { fetch } = upstream(() => json({ stars }, { etag: `W/"${stars}"` }))
    const cachedFetch = revalidatingFetch(store, { fetch })

    await cachedFetch(TEST_URL)
    stars = 2
    assert.deepEqual(await (await cachedFetch(TEST_URL)).json(), { stars: 2 })
    stars = 3
    assert.deepEqual(await (await cachedFetch(TEST_URL)).json(), { stars: 3 })
  })

  it("keys on Accept", async () => {
    const { entries, store } = memoryStore()
    const { fetch } = upstream(() => json({}))
    const cachedFetch = revalidatingFetch(store, { fetch })

    await cachedFetch(TEST_URL, { headers: { accept: "application/vnd.github+json" } })
    await cachedFetch(TEST_URL, { headers: { accept: "application/vnd.github.raw" } })
    assert.equal(entries.size, 2)
  })

  it("doesn't store non-JSON, non-200, or ETag-less responses", async () => {
    const { entries, store } = memoryStore()
    const responses = [
      new Response("bytes", {
        headers: { "content-type": "application/octet-stream", etag: '"b"' },
      }),
      json({ message: "Not Found" }, { etag: '"c"' }),
      new Response("{}", { headers: { "content-type": "application/json" } }),
    ]
    const statuses = [200, 404, 200]
    let index = 0
    const { fetch } = upstream(() => {
      const response = responses[index]!
      return new Response(response.body, { status: statuses[index++], headers: response.headers })
    })
    const cachedFetch = revalidatingFetch(store, { fetch })

    for (let i = 0; i < responses.length; i++) await cachedFetch(`${TEST_URL}/${i}`)
    assert.equal(entries.size, 0)
  })

  it("passes forges' own conditional requests through", async () => {
    const { entries, store } = memoryStore()
    const { requests, fetch } = upstream(() => new Response(null, { status: 304 }))
    const cachedFetch = revalidatingFetch(store, { fetch })

    const response = await cachedFetch(TEST_URL, { headers: { "if-none-match": 'W/"z"' } })
    assert.equal(response.status, 304)
    assert.equal(requests[0]?.headers.get("if-none-match"), 'W/"z"')
    assert.equal(entries.size, 0)
  })

  it("falls back to a plain fetch when the store fails", async () => {
    const errors: unknown[] = []
    const { fetch } = upstream(() => json({ ok: true }))
    const cachedFetch = revalidatingFetch(async () => Promise.reject(new Error("no cache")), {
      fetch,
      onError: (error) => errors.push(error),
    })

    assert.deepEqual(await (await cachedFetch(TEST_URL)).json(), { ok: true })
    assert.equal(errors.length, 1)
  })
})
