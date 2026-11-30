import { createServer } from "@forges-proxy/server"
import { purgeCache } from "@netlify/cache"
import { initLogger, log } from "evlog"
import { revalidatingFetch } from "./revalidating-fetch.ts"

initLogger({ env: { service: "forges-proxy" } })

const hasCacheApi = typeof globalThis.caches?.open === "function"
log.info({ message: "upstream revalidation cache", enabled: hasCacheApi })

export default createServer({
  anonymousForges: true,
  purge: (tags) => purgeCache({ tags }),
  cdnHeaders: ({ tags }) => ({
    "netlify-cdn-cache-control": "public, max-age=21600, stale-while-revalidate=86400, durable",
    "netlify-cache-tag": tags.join(","),
  }),
  ...(hasCacheApi && {
    fetch: revalidatingFetch(() => caches.open("upstream"), {
      onError: (error) => log.warn({ message: "upstream revalidation cache failed", error }),
    }),
  }),
  logger: log,
})

export const config = {}
