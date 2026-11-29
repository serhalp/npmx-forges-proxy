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

Forges without credentials that allow anonymous reads are enabled with their defaults. See
[Configure](https://github.com/serhalp/forges-proxy#configure) for other `FORGES_*` variables.

Netlify Server requires a credit-based plan. The Node.js version Netlify runs is set in
`.node-version`.

## Development

```sh
pnpm install
pnpm typecheck
pnpm format
```

The server is [`@forges-proxy/server`](https://npmx.dev/package/@forges-proxy/server), configured in
`netlify/server/index.ts`. Renovate keeps it up to date.
