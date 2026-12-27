# npmx-forges-proxy

The [forges-proxy](https://github.com/serhalp/forges-proxy) instance that serves git forge data
(repos, releases, contributors, and so on) to [npmx.dev](https://npmx.dev). It's a public, read-only
instance running on [Netlify Server](https://docs.netlify.com/build/server/), with responses cached
in Netlify's durable CDN cache.

Live at <https://npmx-forges-proxy.netlify.app/>
([`/_docs`](https://npmx-forges-proxy.netlify.app/_docs)).

## Configuration

Set in the Netlify site's environment variables:

- `FORGES_PROXY_PUBLIC=1`: public, read-only mode.
- `FORGES_GITHUB_TOKEN`: a token from a GitHub service account that can only read public
  repositories, for higher rate limits. Mark it as secret.
- `FORGES_SOURCEHUT_TOKEN`: a SourceHut personal access token, required because SourceHut has no
  anonymous API. Use an account with no private repos or trackers, and grant only these read-only
  grants: `PROFILE`, `REPOSITORIES`, and `OBJECTS` on git.sr.ht; `PROFILE`, `TRACKERS`, `TICKETS`,
  and `EVENTS` on todo.sr.ht; `PROFILE`, `LISTS`, `EMAILS`, and `PATCHES` on lists.sr.ht; and
  `PROFILE`, `JOBS`, and `LOGS` on builds.sr.ht. It expires after a year. Mark it as secret.
- `FORGES_TANGLED_ENABLED=1`: serves Tangled anonymously. Tangled reads reach caller-chosen hosts,
  so it's important to pass `guardedFetch` from `@forges-proxy/server/node` as `fetch` in
  `netlify/server/index.ts` to avoid Server-Side Request Forgery (SSRF) gaps.

Forges without credentials that allow anonymous reads are enabled with their defaults. See
[Configure](https://github.com/serhalp/forges-proxy#configure) for other `FORGES_*` variables.

Netlify Server requires a credit-based plan. The Node.js version Netlify runs is set in
`.node-version`.

## Caching

Responses are cached in Netlify's durable CDN cache for 6 hours, then revalidate in the background
on the next request (Stale-While-Revalidate). When the CDN revalidates, upstream requests send
`If-None-Match` with the last `ETag`, stored for 2 days in the
[Cache API](https://docs.netlify.com/build/caching/cache-api/), so unchanged GitHub data comes back
as a `304` that doesn't count against the rate limit. This is an important aspect of what makes this
scalable.

Only the `args` and `raw` query parameters are part of the CDN cache key.

## Routes

This instance serves only `repos.get`, `repos.contributors`, `releases.get`, `releases.getByTag`,
`releases.latest`, and `releases.list`. Everything else answers `501`, though `/_meta` and
`/openapi.json` still list it. To serve another read, add it to `SERVED` in
`netlify/server/index.ts` once you know how much data one request can return.

## Development

```sh
pnpm install
pnpm typecheck
pnpm format
```

The server is [`@forges-proxy/server`](https://npmx.dev/package/@forges-proxy/server), configured in
`netlify/server/index.ts`. Renovate keeps it up to date.
