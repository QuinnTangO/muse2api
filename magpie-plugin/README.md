# magpie-muse2api-account

在 [Magpie](https://github.com/yetone/magpie) 的**用量页**里，按账号显示 muse2api 账号池的额度：
每个 muse2api 账号一张卡，显示 **周额度**（已用 % + 重置时间）和 **额外额度**（已用 % + 剩余词元）。

## 安装

```bash
magpie plugin add /path/to/muse2api/magpie-plugin
```

## 登录（每个 muse2api 账号登一次）

```bash
magpie plugin login muse2api-account
```

会依次问三样：

| 问题 | 填什么 |
| --- | --- |
| muse2api 服务地址 | `http://127.0.0.1:18610` |
| muse2api 管理密钥 | `muse2api/.env` 里的 `MUSE2API_KEY`（m2a_ 开头） |
| muse2api 账号池里的账号名 | 账号的 label（如 `藤田 146`）；留空 = 第一个账号 |

账号池有 5 个账号就登 5 次（每次换一个账号名）。登完用量页就会出现 5 张卡。

## 数据来源

- 读 muse2api 管理接口 `GET /admin/accounts`（`Authorization: Bearer <管理密钥>`）
- `quota.weekly_used_pct` → 周额度已用 %；`quota.raw` 里解析「周限额重置时间:1月1日」→ `resetsAt`，
  「额外的使用额度 … 已使用 X%(剩余 N 个词元)」→ 额外额度
- 还没读过额度的账号会提示去 muse2api 管理面板点一次「查额度」

模型推理仍走已有的 `muse2api` 供应商（custom provider，`http://127.0.0.1:18610/v1`）；
本插件只补账号额度卡（`muse2api-account`，0 models）。

## 测试

```bash
node --test index.test.mjs        # 或 bun test index.test.mjs
```
