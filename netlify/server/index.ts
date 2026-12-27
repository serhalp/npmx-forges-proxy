import { createServer } from "@forges-proxy/server"
import { purgeCache } from "@netlify/cache"
import { initLogger, log } from "evlog"
import { revalidatingFetch } from "./revalidating-fetch.ts"

initLogger({ env: { service: "forges-proxy" } })

const hasCacheApi = typeof globalThis.caches?.open === "function"
log.info({ message: "upstream revalidation cache", enabled: hasCacheApi })

const server = createServer({
  anonymousForges: true,
  purge: (tags) => purgeCache({ tags }),
  cdnHeaders: ({ tags }) => ({
    "netlify-cdn-cache-control": "public, max-age=21600, stale-while-revalidate=86400, durable",
    "netlify-cache-tag": tags.join(","),
    // The only parameters responses depend on, so others can't be used to skip the cache.
    "netlify-vary": "query=args|raw",
  }),
  ...(hasCacheApi && {
    fetch: revalidatingFetch(() => caches.open("upstream"), {
      onError: (error) => log.warn({ message: "upstream revalidation cache failed", error }),
    }),
  }),
  logger: log,
})

// Only the reads meant for npmx.dev: some others return or fetch unbounded amounts of data in one request.
const SERVED =
  /^\/(?:(?:_meta|_status|_docs|openapi\.json|llms\.txt)?|[^/]+\/[^/]+\/(?:repos\.(?:get|contributors)|releases\.(?:get|getByTag|latest|list)))$/

const refuse = (status: number, name: string, message: string) =>
  Response.json(
    { error: { name, message } },
    { status, headers: { "access-control-allow-origin": "*", "cache-control": "no-store" } },
  )

export default {
  async fetch(request: Request): Promise<Response> {
    // CORS preflights never reach a forge.
    if (request.method === "OPTIONS") {
      return server.fetch(request)
    }
    const { pathname, search } = new URL(request.url)
    if (!SERVED.test(pathname)) {
      return refuse(501, "UnsupportedOperationError", "Not served by this instance")
    }
    // The CDN might read other spellings, such as `r%61w=1`, `RAW=1`, or `raw=1;x`, differently from the server.
    const names = search
      .slice(1)
      .split("&")
      .filter(Boolean)
      .map((pair) => pair.split("=", 1)[0])
    const plain = names.every((name) => /^[a-z\d_-]+$/.test(name)) && !search.includes(";")
    if (!plain || new Set(names).size < names.length) {
      return refuse(
        400,
        "ProxyError",
        "Query parameter names must be plain and unique, and `;` escaped",
      )
    }
    return server.fetch(request)
  },
}

export const config = {}
