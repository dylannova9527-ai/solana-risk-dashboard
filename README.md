# 买前安检 · Solana 观察台

在网页输入 Solana mint 地址，可逐项查看增发权限、冻结权限、前十地址持仓占比、单池美元储备、池龄和短期涨跌。每项都显示数据来源，缺失或无法归属于该地址的数据标为“不可用”。服务端用 TypeScript 和 Node.js 实现，浏览器只需支持 HTML 表单。

## 本地运行

需要 Node.js 22.12 或以上版本及 npm。在本项目根目录执行以下命令。

```sh
npm ci
npm run dev
```

打开 `http://127.0.0.1:3000/`。默认只监听本机回环地址，可通过 `PORT` 更改端口。无密钥时，首页直接展示“潮汐”虚构样本。选择“沙洲”可查看池列表为空、权限和持仓未知的报告。演示模式只识别下列两个样本地址，所有样本均保存在本地。查询其他地址会提示没有对应样本。

| 本地样本 | Mint 地址 | 核对的结果 |
| --- | --- | --- |
| 潮汐 | `CHKqA6zMNoTe1mkpe6iGtpSeLFnXUyifVNoZiYhQAsNy` | 增发权限保留，前十占比 43.72%，该样本池 24 小时涨跌幅 −18.46% |
| 沙洲 | `3pShbKNqKeXW2JKJHTVKevMopTEkJJtmyqabu4vYtasa` | 无匹配池，权限与持仓数据不可用 |

在第二个终端可以通过相同的查询逻辑取得 JSON。

```sh
curl -sS 'http://127.0.0.1:3000/api/check?mode=demo&mint=CHKqA6zMNoTe1mkpe6iGtpSeLFnXUyifVNoZiYhQAsNy'
```

## How CoinGecko API is used

在线模式默认使用 `COINGECKO_DEMO_API_KEY`，请求发往 `https://api.coingecko.com`，使用 `x-cg-demo-api-key`。部署环境注入 `COINGECKO_API_KEY` 后，在线模式优先使用 Pro API，请求发往 `https://pro-api.coingecko.com`，使用 `x-cg-pro-api-key`。这也适用于 Analyst 账户。浏览器通过同源表单发起查询，服务端验证地址由 Base58 解码后恰为 32 字节。两个 API 都只查询 Solana，每个 mint 并行发送两次 GET，请求禁止重定向。[Demo 鉴权](https://docs.coingecko.com/demo/reference/authentication) · [Pro 鉴权](https://docs.coingecko.com/reference/authentication)

| 查询路径（相对于 `/api/v3`） | 字段与展示口径 |
| --- | --- |
| `/onchain/networks/solana/tokens/{mint}/info` | 核对返回的 token ID 与地址。仅将权限字段 `mint_authority`、`freeze_authority` 中可识别的 yes/no 解读为保留或关闭。`holders.distribution_percentage.top_10` 是前十地址占总供应量的比例，包含交易所和金库等地址。持仓统计时间取自 `holders.last_updated`。[代币信息](https://docs.coingecko.com/demo/reference/token-info-contract-address) |
| `/onchain/networks/solana/tokens/{mint}/pools?page=1` | 从首页按服务默认顺序选第一个能匹配该 mint 的池。排序兼顾成交额与流动性。给出池地址、其 `reserve_in_usd` 与从 `pool_created_at` 算出的整天或小时池龄。仅当 mint 匹配基础代币时展示该池 `price_change_percentage.h1/h24`，避免误用报价侧的涨跌。[热门池](https://docs.coingecko.com/demo/reference/top-pools-contract-address) |

最大单一地址持仓占比、7 日振幅需要额外的数据。当前报告将这两项标为“不可用”，并解释原因。持仓覆盖范围及更新时间取决于提供方。页面记录的是报告查询时间，固定样本使用各自的样本时点。

## How Solana is used

本工具通过 CoinGecko 的 Solana 链上接口，按实际 mint 地址关联 SPL 代币与交易池，而不是按名称猜测。服务端将 Base58 地址解码并检查为 32 字节，核对上游返回的 mint 与池的基础/报价侧，再展示权限、持仓和交易池证据。前十地址集中度不是对个人持有者的识别。工具不连接钱包、不签名、不发交易，也不提供买卖建议。

## Deployment

可在支持 Node.js 22.12+ 的服务上运行 `npm ci`、`npm run build` 和 `npm start`。托管平台需要绑定外部接口时，将 `HOST` 设为 `0.0.0.0`。密钥通过托管平台的服务端环境变量设置，不要写入 GitHub、构建命令、日志或浏览器脚本。不设置密钥时仍可使用明确标注的样本，但不能做实时查询。

## 错误与缓存

- 每个上游请求最多等待 6 秒。任一端点失败时，保留另一端点取得的证据，并显示失败原因。
- 上游同时失败时，API 返回中文错误和相应 HTTP 状态。包括限流 429、超时 504、服务异常 502。缺少密钥时，实时查询返回 503。
- 每个服务进程对同一 mint 复用 60 秒内的报告，同时到达的相同查询只发起一组上游请求。本地限额为每分钟最多启动 10 组新查询。遇到上游 429 按 `Retry-After` 暂停新查询，缺省等待 60 秒。[官方错误与限流文档](https://docs.coingecko.com/docs/errors-and-rate-limits)

## 验证

```sh
npm run build
npm test
npm run test:e2e
```

单测覆盖地址解码、证据归属、字段缺失及错误映射。HTTP 测试启动本地服务，经过真实表单路由和 JSON 接口，验证本地样本、错误状态、缓存和 Pro 鉴权请求设置。自动测试中的 CoinGecko 响应使用内存替身。

## Screenshots

These screenshots show explicitly labeled local examples, not real market data.

![Tide example: evidence cards and source labels](docs/demo-tide.png)

![Sandbar example: unavailable evidence is not fabricated](docs/demo-sandbar.png)
