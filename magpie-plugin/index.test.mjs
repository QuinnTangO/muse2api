import assert from "node:assert/strict"
import test from "node:test"

import Muse2ApiAccount from "./index.mjs"

const KEY = "m2a_test"
const RAW = [
  "设置", "通用", "使用情况", "免费版", "周限额重置时间:1月1日", "已使用 15%",
  "额外的使用额度", "从不过期", "已使用 0%(剩余 30 亿个词元)", "升级", "兑现邀请码",
].join("\n")

const ACCOUNTS = {
  accounts: [
    { id: "fcdadeb39bf2", label: "藤田 146", quota: { weekly_used_pct: 15, found: true, raw: RAW } },
    { id: "c232e8966007", label: "石川 987", quota: { weekly_used_pct: 2, found: true, raw: RAW } },
    { id: "877a9bee6a63", label: "青棠小号", quota: {} },
  ],
}

function fakeFetcher(calls = [], payload = ACCOUNTS) {
  return async (url, init) => {
    calls.push({ url, init })
    if (init?.headers?.authorization !== "Bearer " + KEY) {
      return { ok: false, status: 401, json: async () => ({ detail: "bad key" }) }
    }
    return { ok: true, status: 200, json: async () => payload }
  }
}

// host 的 save() 对 api 型登录只存 { type:"api", key, metadata }，这里模拟 getAuth() 的返回
function storedAuth(account, accountID) {
  return {
    type: "api",
    key: KEY,
    metadata: { origin: "http://127.0.0.1:18610", account, accountID, email: account },
  }
}

test("authorize picks an account by label, or the first one when left blank", async () => {
  const plugin = await Muse2ApiAccount({}, { fetcher: fakeFetcher() })
  const method = plugin.auth.methods[0]
  assert.equal(method.type, "api")
  assert.equal(method.keyless, true)

  const picked = await method.authorize({ origin: "http://127.0.0.1:18610", apiKey: KEY, account: "石川 987" })
  assert.equal(picked.type, "success")
  assert.equal(picked.key, KEY)
  assert.equal(picked.metadata.account, "石川 987")
  assert.equal(picked.metadata.accountID, "c232e8966007")
  assert.equal(picked.metadata.origin, "http://127.0.0.1:18610")
  assert.equal(picked.metadata.email, "石川 987")

  const first = await method.authorize({ origin: "http://127.0.0.1:18610/", apiKey: KEY, account: "" })
  assert.equal(first.metadata.account, "藤田 146")
})

test("authorize reports the labels when the account name is unknown", async () => {
  const plugin = await Muse2ApiAccount({}, { fetcher: fakeFetcher() })
  const r = await plugin.auth.methods[0].authorize({ origin: "http://127.0.0.1:18610", apiKey: KEY, account: "不存在" })
  assert.equal(r.type, "failed")
  assert.match(r.error, /藤田 146、石川 987、青棠小号/)
})

test("authorize rejects a bad key or origin", async () => {
  const plugin = await Muse2ApiAccount({}, { fetcher: fakeFetcher() })
  const badKey = await plugin.auth.methods[0].authorize({ origin: "http://127.0.0.1:18610", apiKey: "wrong", account: "" })
  assert.equal(badKey.type, "failed")
  assert.match(badKey.error, /管理密钥无效/)
  const badOrigin = await plugin.auth.methods[0].authorize({ origin: "not a url", apiKey: KEY, account: "" })
  assert.equal(badOrigin.type, "failed")
})

test("usage returns weekly and extra windows for the signed-in account", async () => {
  const plugin = await Muse2ApiAccount({}, { fetcher: fakeFetcher(), now: () => Date.UTC(2026, 11, 29) })
  const out = await plugin.auth.usage(async () => storedAuth("藤田 146", "fcdadeb39bf2"))
  assert.equal(out.plan, "免费版")
  assert.equal(out.user, "藤田 146")
  const weekly = out.windows.find((w) => w.name === "周额度")
  assert.equal(weekly.used, 15)
  assert.equal(weekly.span, 7 * 86400)
  assert.equal(weekly.resetsAt, new Date(2027, 0, 1, 0, 0, 0).toISOString())
  const extra = out.windows.find((w) => w.name === "额外额度")
  assert.equal(extra.used, 0)
  assert.equal(extra.display, "剩余 30 亿个词元")
})

test("usage tells the user when the account has no quota reading yet", async () => {
  const plugin = await Muse2ApiAccount({}, { fetcher: fakeFetcher(), now: () => Date.UTC(2026, 11, 29) })
  const out = await plugin.auth.usage(async () => storedAuth("青棠小号", "877a9bee6a63"))
  assert.match(out.error, /还没读到这个账号的额度/)
})

test("usage marks the sign-in expired on 401", async () => {
  const plugin = await Muse2ApiAccount({}, { fetcher: fakeFetcher() })
  const out = await plugin.auth.usage(async () => ({ type: "api", key: "stale", metadata: { origin: "http://127.0.0.1:18610", account: "藤田 146" } }))
  assert.equal(out.signIn, "expired")
  assert.match(out.error, /管理密钥无效/)
})

test("usage says the account is gone when the pool no longer has it", async () => {
  const plugin = await Muse2ApiAccount({}, { fetcher: fakeFetcher() })
  const out = await plugin.auth.usage(async () => storedAuth("不存在", "deadbeef"))
  assert.match(out.error, /找不到这个账号/)
})
