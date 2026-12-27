import type { createServer } from "@forges-proxy/server"

type FetchLike = NonNullable<NonNullable<Parameters<typeof createServer>[0]>["fetch"]>

/** The subset of the Cache API's `Cache` used here. */
export interface ResponseStore {
  match(key: string): Promise<Response | undefined>
  put(key: string, response: Response): Promise<void>
}

/** Keep entries well past the CDN's TTL, so a CDN revalidation can still send `If-None-Match`. */
const RETENTION_SECONDS = 2 * 24 * 60 * 60
const ETAG_HEADER = "x-upstream-etag"
const STORED_AT_HEADER = "x-stored-at"
// Headers forges reads from a body response; a `304` carries fresh rate-limit headers itself.
const BODY_HEADERS = ["content-type", "link"]

/**
 * Wraps `fetch` so repeat upstream GETs send `If-None-Match` with the last stored `ETag`. GitHub
 * doesn't count an authenticated `304` against the primary rate limit. A `304` is answered with
 * the stored body as a `200`, so forges never sees it. An entry still in use past half its retention
 * is stored again on its next `304`, so data that never changes doesn't expire.
 */
export function revalidatingFetch(
  store: () => Promise<ResponseStore>,
  {
    fetch = globalThis.fetch,
    onError = () => {},
  }: {
    fetch?: FetchLike
    onError?: (error: unknown) => void
  } = {},
): FetchLike {
  const swallow = (error: unknown) => {
    onError(error)
    return undefined
  }
  return async (input, init) => {
    const headers = new Headers(init?.headers)
    // Leave forges' own conditional requests (list polling) alone.
    if (
      (init?.method ?? "GET").toUpperCase() !== "GET" ||
      headers.has("if-none-match") ||
      headers.has("if-modified-since")
    ) {
      return fetch(input, init)
    }

    const key = cacheKey(input, headers)
    const cache = await store().catch(swallow)
    const cached = await cache?.match(key).catch(swallow)
    const etag = cached?.headers.get(ETAG_HEADER)
    if (etag) headers.set("if-none-match", etag)

    const response = await fetch(input, { ...init, headers })
    if (response.status === 304 && cached && etag) {
      const responseHeaders = new Headers(response.headers)
      for (const name of BODY_HEADERS) {
        const value = cached.headers.get(name)
        if (value !== null) responseHeaders.set(name, value)
      }
      responseHeaders.delete("content-length")
      if (!cache || !isHalfSpent(cached)) {
        return new Response(cached.body, { status: 200, headers: responseHeaders })
      }
      const body = await cached.text()
      await cache.put(key, entry(body, etag, cached.headers)).catch(swallow)
      return new Response(body, { status: 200, headers: responseHeaders })
    }

    const upstreamEtag = response.headers.get("etag")
    // Only JSON: release asset downloads and other streams would be buffered in full.
    if (
      !cache ||
      response.status !== 200 ||
      !upstreamEtag ||
      !response.headers.get("content-type")?.includes("json")
    ) {
      return response
    }
    const body = await response.text()
    await cache.put(key, entry(body, upstreamEtag, response.headers)).catch(swallow)
    // `fetch` already decoded the body, so drop the encoding headers that described it.
    const responseHeaders = new Headers(response.headers)
    responseHeaders.delete("content-encoding")
    responseHeaders.delete("content-length")
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    })
  }
}

function entry(body: string, etag: string, from: Headers): Response {
  const headers = new Headers({
    // The Cache API only stores `public` responses with a `max-age`.
    "cache-control": `public, max-age=${RETENTION_SECONDS}`,
    [ETAG_HEADER]: etag,
    [STORED_AT_HEADER]: String(Date.now()),
  })
  for (const name of BODY_HEADERS) {
    const value = from.get(name)
    if (value !== null) headers.set(name, value)
  }
  return new Response(body, { headers })
}

/** Also true for entries stored before `STORED_AT_HEADER` existed. */
function isHalfSpent(cached: Response): boolean {
  const storedAt = Number(cached.headers.get(STORED_AT_HEADER))
  return Date.now() - storedAt > (RETENTION_SECONDS * 1000) / 2
}

// Forges vary `Accept` per verb (e.g. raw file contents), and so does the response.
function cacheKey(input: string, headers: Headers): string {
  const url = new URL(input)
  url.searchParams.append("__accept", headers.get("accept") ?? "")
  return url.toString()
}
