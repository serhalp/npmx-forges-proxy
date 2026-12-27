import assert from "node:assert/strict"
import { it } from "node:test"

delete process.env.FORGES_PROXY_SECRET
process.env.FORGES_PROXY_PUBLIC = "1"
const { default: server } = await import("./index.ts")

const status = async (path: string) =>
  (await server.fetch(new Request(`https://proxy.test${path}`))).status

it("serves only the listed routes, however the path is spelled", async () => {
  for (const verb of [
    "contents.getFile",
    "contents%2EgetFile",
    "%63ontents.getFile",
    "contents.getFile/",
    "releases.downloadAsset",
    "ci.log",
    "contents.compare",
    "repos.contributorStats",
    "threads.reviews",
    "repos.templates",
  ]) {
    assert.equal(await status(`/github/github.com/${verb}?args=%5B%5D`), 501, verb)
  }
  assert.equal(await status("/webhooks/github/github.com"), 501)
})

it("lets browsers read a refusal", async () => {
  const url = "https://proxy.test/github/github.com/contents.getFile"
  const refusal = await server.fetch(new Request(url))
  assert.equal(refusal.headers.get("access-control-allow-origin"), "*")
  const preflight = new Request(url, {
    method: "OPTIONS",
    headers: { origin: "https://app.test", "access-control-request-method": "GET" },
  })
  assert.equal((await server.fetch(preflight)).status, 204)
})

it("still serves other routes", async () => {
  assert.equal(await status("/llms.txt"), 200)
  // 400 is the server's own answer to missing arguments.
  assert.equal(await status("/github/github.com/repos.get"), 400)
})

it("refuses query strings the CDN and server could read differently", async () => {
  for (const query of [
    "args=[]&r%61w=1",
    "args=[]&raw=1&raw=0",
    "args=[]&RAW=1",
    "args=[]&raw=1;x",
  ]) {
    assert.equal(await status(`/github/github.com/repos.get?${query}`), 400, query)
  }
  // Escapes in a value are normal, and get the server's own answer.
  for (const args of ["%5B%5D", "[%22?%22]"]) {
    const url = `https://proxy.test/github/github.com/repos.get?args=${args}`
    const response = await server.fetch(new Request(url))
    assert.doesNotMatch(await response.text(), /must be plain/)
  }
})
