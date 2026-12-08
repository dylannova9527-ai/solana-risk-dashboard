import { normalize, type Report } from "./evidence.js";

// Fixture public keys are Base58-encoded SHA-256 hashes of local labels.
const tideMint = "CHKqA6zMNoTe1mkpe6iGtpSeLFnXUyifVNoZiYhQAsNy";
const sandMint = "3pShbKNqKeXW2JKJHTVKevMopTEkJJtmyqabu4vYtasa";
const tidePool = "8NHtdZH26t3mXLpDHdL9Fivs4CQq1JEkTezrMUy5nK7j";
const quoteMint = "CLmqtWj1SXkByWSDrLF2GV8ghLowg3d2ZkjQq75hGhdE";
const observedAt = "2026-08-18T12:00:00Z";

export const samples: readonly { mint: string; name: string }[] = [
  { mint: tideMint, name: "潮汐 · 单池样本" },
  { mint: sandMint, name: "沙洲 · 缺失数据样本" },
];

const fixtures = new Map<string, { info: unknown; pools: unknown }>([
  [
    tideMint,
    {
      info: {
        data: {
          type: "token",
          id: `solana_${tideMint}`,
          attributes: {
            address: tideMint,
            name: "潮汐（虚构）",
            symbol: "TIDE",
            mint_authority: "yes",
            freeze_authority: "no",
            holders: {
              count: 846,
              distribution_percentage: { top_10: "43.72", "11_20": "13.19", "21_40": "11.25", rest: "31.84" },
              last_updated: "2026-08-18T11:45:00Z",
            },
          },
        },
      },
      pools: {
        data: [{
          id: `solana_${tidePool}`,
          type: "pool",
          attributes: {
            address: tidePool,
            name: "TIDE / SHELL",
            reserve_in_usd: "184620.50",
            pool_created_at: "2026-08-12T04:30:00Z",
            price_change_percentage: { h1: "2.18", h24: "-18.46" },
          },
          relationships: {
            base_token: { data: { type: "token", id: `solana_${tideMint}` } },
            quote_token: { data: { type: "token", id: `solana_${quoteMint}` } },
          },
        }],
      },
    },
  ],
  [
    sandMint,
    {
      info: {
        data: {
          type: "token",
          id: `solana_${sandMint}`,
          attributes: {
            address: sandMint,
            name: "沙洲（虚构）",
            symbol: "SAND",
            mint_authority: "unknown",
            freeze_authority: null,
          },
        },
      },
      pools: { data: [] },
    },
  ],
]);

export function fixtureReport(mint: string): Report | undefined {
  const sample = fixtures.get(mint);
  if (!sample) return undefined;
  return {
    mint,
    mode: "demo",
    observedAt,
    items: normalize(mint, sample.info, sample.pools, observedAt).map(item => ({
      ...item,
      source: item.source.replace("CoinGecko", "本地样本"),
    })),
    warnings: mint === sandMint
      ? ["虚构样本的池列表为空，流动性、池龄和涨跌幅不可用。"]
      : ["地址及数值来自固定演示样本。"],
  };
}
