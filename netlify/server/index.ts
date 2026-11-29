import { createServer } from "@forges-proxy/server"
import { purgeCache } from "@netlify/cache"
import { initLogger, log } from "evlog"

initLogger({ env: { service: "forges-proxy" } })

export default createServer({
  anonymousForges: true,
  purge: (tags) => purgeCache({ tags }),
  cdnHeaders: ({ cacheControl, tags }) => ({
    "netlify-cdn-cache-control": `${cacheControl}, durable`,
    "netlify-cache-tag": tags.join(","),
  }),
  logger: log,
})

export const config = {}
