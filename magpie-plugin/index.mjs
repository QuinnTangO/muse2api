// Muse2API 账号额度 —— 在 Magpie 的用量页按账号显示 muse2api 账号池的额度。
//
// 安装：magpie plugin add <本目录>
// 登录：magpie plugin login muse2api-account
//       （账号池里每个账号登一次：服务地址 + 管理密钥 + 账号名；留空账号名 = 第一个账号）
//
// 数据来源：muse2api 的管理接口 GET /admin/accounts（Authorization: Bearer <管理密钥>）。
// 每个账号的 quota 里有 weekly_used_pct（周额度已用 %）和 raw（设置面板原文，
// 里面还有周限额重置时间、额外额度已用 % 与剩余词元）。
// 模型推理仍走已有的 muse2api 供应商（custom provider，/v1），本插件只补账号额度卡。

const id = "muse2api-account"
const name = "Muse2API 账号"

const originPrompt = {
  type: "text",
  key: "origin",
  message: "muse2api 服务地址（如 http://127.0.0.1:18610）",
}
const keyPrompt = {
  type: "password",
  key: "apiKey",
  message: "muse2api 管理密钥（m2a_…，在 muse2api/.env 的 MUSE2API_KEY）",
}
const accountPrompt = {
  type: "text",
  key: "account",
  message: "muse2api 账号池里的账号名（label，如 藤田 146；留空 = 第一个账号）",
}

function trimOrigin(raw) {
  let url
  try {
    url = new URL(String(raw ?? "").trim())
  } catch {
    throw new Error("请输入 muse2api 服务地址，如 http://127.0.0.1:18610")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("muse2api 服务地址要以 http:// 或 https:// 开头")
  }
  if (url.username || url.password) throw new Error("服务地址不要带用户名和密码")
  let path = url.pathname.replace(/\/+$/, "")
  if (path === "/v1") path = ""
  if (path && path !== "/") throw new Error("地址只填到端口即可，例如 http://127.0.0.1:18610")
  return url.origin
}

async function getAccounts(fetcher, origin, apiKey) {
  const response = await fetcher(origin + "/admin/accounts", {
    headers: { accept: "application/json", authorization: "Bearer " + apiKey },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  })
  if (response.status === 401 || response.status === 403) {
    throw Object.assign(new Error("muse2api 管理密钥无效"), { status: response.status })
  }
  if (!response.ok) throw new Error("muse2api 请求失败（HTTP " + response.status + "）")
  const value = await response.json()
  return Array.isArray(value?.accounts) ? value.accounts : []
}

function findAccount(accounts, meta) {
  if (meta?.accountID) {
    const byID = accounts.find((a) => a?.id === meta.accountID)
    if (byID) return byID
  }
  return accounts.find((a) => a?.label === meta?.account) ?? null
}

// 周限额重置时间：优先用 muse2api 解析好的 weekly_reset，否则从 raw 原文里找
// （中文「周限额重置时间:1月1日」，英文 "Weekly limit resets on Jan 1"）。
function weeklyResetText(quota) {
  if (quota?.weekly_reset) return String(quota.weekly_reset)
  const raw = String(quota?.raw || "")
  let m = raw.match(/周(?:限额|上限|額度|额度|限額)?\s*重置(?:时间|時間)?\s*[:：]\s*([^\n]+)/)
  if (m) return m[1].trim()
  m = raw.match(/Weekly limit resets? on\s+([^\n]+)/i)
  return m ? m[1].trim() : ""
}

// 「1月1日」/「Jan 1」→ 下一次到来的那个 0 点（本地时区）的 ISO 时间
function nextResetISO(text, nowMs = Date.now()) {
  const s = String(text || "").trim()
  if (!s) return undefined
  let month = 0
  let day = 0
  const cn = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/)
  if (cn) {
    month = Number(cn[1])
    day = Number(cn[2])
  } else {
    const en = s.match(/([A-Za-z]{3,9})\s+(\d{1,2})/)
    if (en) {
      const i = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
        .indexOf(en[1].slice(0, 3).toLowerCase())
      if (i >= 0) {
        month = i + 1
        day = Number(en[2])
      }
    }
  }
  if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) return undefined
  const now = new Date(nowMs)
  let at = new Date(now.getFullYear(), month - 1, day, 0, 0, 0)
  if (at.getTime() <= now.getTime()) at = new Date(now.getFullYear() + 1, month - 1, day, 0, 0, 0)
  return at.toISOString()
}

// 额外额度：raw 原文里「额外的使用额度 … 已使用 X%(剩余 N 个词元)」
function extraQuota(quota) {
  const raw = String(quota?.raw || "")
  const at = raw.search(/额外|額外|Additional|Extra/i)
  if (at < 0) return null
  const seg = raw.slice(at)
  const m = seg.match(/已(?:使)?用\s*([\d.]+)\s*%\s*(?:[（(]\s*剩余\s*([^)）\n]+?)\s*[)）])?/)
  if (!m) return null
  const used = Number(m[1])
  if (!Number.isFinite(used)) return null
  return { used, left: m[2] ? m[2].trim() : "" }
}

function quotaWindows(quota, nowMs = Date.now()) {
  const windows = []
  const weeklyUsed = Number(quota?.weekly_used_pct)
  if (quota?.weekly_used_pct !== undefined && quota?.weekly_used_pct !== null && Number.isFinite(weeklyUsed)) {
    const resetsAt = nextResetISO(weeklyResetText(quota), nowMs)
    windows.push({ name: "周额度", used: weeklyUsed, span: 7 * 86400, ...(resetsAt ? { resetsAt } : {}) })
  }
  const extra = extraQuota(quota)
  if (extra) {
    windows.push({
      name: "额外额度",
      used: extra.used,
      ...(extra.left ? { display: "剩余 " + extra.left } : {}),
    })
  }
  return windows
}

function planOf(quota) {
  if (quota?.plan) return String(quota.plan)
  const raw = String(quota?.raw || "")
  if (raw.includes("免费版") || /free plan/i.test(raw)) return "免费版"
  return ""
}

export default async function Muse2ApiAccount(_input, { fetcher = globalThis.fetch, now = Date.now } = {}) {
  return {
    async config(config) {
      config.provider ??= {}
      config.provider[id] = { name, npm: "@ai-sdk/openai-compatible", ...config.provider[id] }
    },
    auth: {
      provider: id,
      async usage(getAuth) {
        const auth = await getAuth()
        // api 型登录：host 只保留 key 与 result.metadata（见 index.mjs 的 authorize 返回值）
        const meta = auth?.metadata || {}
        const apiKey = auth?.key || meta.apiKey || ""
        if (!apiKey) return { error: "请先登录 muse2api 账号（magpie plugin login muse2api-account）" }
        try {
          const origin = trimOrigin(meta.origin || auth?.origin)
          const accounts = await getAccounts(fetcher, origin, apiKey)
          const account = findAccount(accounts, meta)
          if (!account) return { error: "muse2api 账号池里找不到这个账号（可能被删除或改名）" }
          const quota = account.quota || {}
          if (!quota.found) return { error: "还没读到这个账号的额度（在 muse2api 管理面板点一次查额度）" }
          const windows = quotaWindows(quota, now())
          if (!windows.length) return { error: "muse2api 没返回可用的额度数据" }
          const plan = planOf(quota)
          return { ...(plan ? { plan } : {}), user: account.label || meta.account || "", windows }
        } catch (error) {
          return { error: error.message, ...(error.status === 401 || error.status === 403 ? { signIn: "expired" } : {}) }
        }
      },
      methods: [
        {
          type: "api",
          keyless: true,
          label: "muse2api 管理密钥 + 账号名",
          prompts: [originPrompt, keyPrompt, accountPrompt],
          async authorize(input) {
            try {
              const origin = trimOrigin(input?.origin)
              const apiKey = String(input?.apiKey ?? "").trim()
              if (!apiKey) throw new Error("请填写 muse2api 管理密钥")
              const accounts = await getAccounts(fetcher, origin, apiKey)
              if (!accounts.length) throw new Error("这个 muse2api 账号池里没有账号")
              const want = String(input?.account ?? "").trim()
              const account = want
                ? accounts.find((a) => a?.label === want)
                  ?? accounts.find((a) => a?.id === want)
                  ?? accounts.find((a) => typeof a?.id === "string" && a.id.startsWith(want))
                : accounts[0]
              if (!account) {
                throw new Error("账号池里没有「" + want + "」。现有账号：" + accounts.map((a) => a?.label).join("、"))
              }
              // host 的 save() 对 api 型登录只保留 key 和 result.metadata（typed 答案不进 metadata），
              // 所以 origin / 账号名要显式放进 metadata；email 是 whoOf() 取账号显示名的兜底字段。
              return {
                type: "success",
                key: apiKey,
                metadata: {
                  origin,
                  account: account.label,
                  accountID: account.id,
                  email: account.label,
                },
              }
            } catch (error) {
              return { type: "failed", error: error.message }
            }
          },
        },
      ],
    },
    provider: {
      id,
      name,
    },
  }
}
