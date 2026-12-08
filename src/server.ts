import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { fetchLive, isMint, ProviderError, type ApiTier, type Report } from "./evidence.js";
import { fixtureReport, samples } from "./fixtures.js";
import { page } from "./page.js";

const style = readFileSync(new URL("../style.css", import.meta.url));
const minute = 60_000;

interface AppOptions {
  apiKey?: string;
  apiTier?: ApiTier;
  fetcher?: typeof fetch;
  now?: () => number;
}

class LookupError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfter?: number) {
    super(message);
  }
}

// The cache, concurrent requests and request budget belong to this server instance.
function liveLookup({ apiKey, apiTier = "demo", fetcher, now = Date.now }: AppOptions) {
  const cache = new Map<string, { expires: number; report: Report }>();
  const pending = new Map<string, Promise<Report>>();
  let starts: number[] = [];
  let retryAt = 0;

  return async (mint: string): Promise<Report> => {
    if (!apiKey) {
      const tier = apiTier === "pro" ? "Pro" : "Demo";
      throw new LookupError(`服务端尚未配置 CoinGecko ${tier} 密钥。请选择本地样本体验演示。`, 503);
    }
    const time = now();
    const saved = cache.get(mint);
    if (saved && saved.expires > time) return saved.report;
    const existing = pending.get(mint);
    if (existing) return existing;
    starts = starts.filter((start) => time - start < minute);
    if (starts.length >= 10) retryAt = Math.max(retryAt, starts[0] + minute);
    if (time < retryAt) {
      const seconds = Math.ceil((retryAt - time) / 1000);
      throw new LookupError(`查询暂时限流，请在 ${seconds} 秒后重试。`, 429, seconds);
    }

    starts.push(time);
    const request = fetchLive(mint, apiKey, fetcher, (seconds) => {
      retryAt = Math.max(retryAt, now() + seconds * 1000);
    }, apiTier).then((report) => {
      for (const [key, entry] of cache) {
        if (entry.expires <= now()) cache.delete(key);
      }
      cache.set(mint, { expires: now() + minute, report });
      return report;
    }).finally(() => pending.delete(mint));
    pending.set(mint, request);
    return request;
  };
}

export function createApp(options: AppOptions = {}) {
  const hasKey = Boolean(options.apiKey?.trim());
  const lookup = liveLookup({ ...options, apiKey: options.apiKey?.trim() });
  return createServer(async (req, res) => {
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET") {
      res.writeHead(405, { Allow: "GET", "Content-Type": "text/plain; charset=utf-8" }).end("仅支持 GET 查询。");
      return;
    }

    let json = false;
    let mint = "";
    let mode: "demo" | "live" = hasKey ? "live" : "demo";
    try {
      if (!req.url?.startsWith("/") || req.url.startsWith("//") || req.url.length > 1024) {
        throw new LookupError("请求路径无效。", 400);
      }
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/style.css") {
        res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" }).end(style);
        return;
      }
      json = url.pathname === "/api/check";
      if (!json && url.pathname !== "/") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("页面不存在。");
        return;
      }
      const query = url.searchParams;
      if (query.getAll("mint").length > 1 || query.getAll("mode").length > 1) {
        throw new LookupError("请一次查询一个地址和一种数据来源。", 400);
      }
      const selected = query.get("mode") ?? mode;
      if (selected !== "demo" && selected !== "live") throw new LookupError("请选择有效的数据来源。", 400);
      mode = selected;
      const home = !json && !query.has("mint") && !query.has("mode");
      mint = home && !hasKey ? samples[0].mint : (query.get("mint") ?? "").trim();
      let report: Report | undefined;
      if (!home || mint) {
        if (!isMint(mint)) throw new LookupError("请输入有效的 Solana mint 地址（Base58 编码，解码后为 32 字节）。", 400);
        if (mode === "live") {
          report = await lookup(mint);
        } else {
          report = fixtureReport(mint);
          if (!report) throw new LookupError("本地演示中没有这个地址。请选择下方样本，或切换到实时查询。", 404);
        }
      }
      if (json) {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(report));
      } else {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page({ mint, mode, hasKey, samples, report }));
      }
    } catch (err) {
      const expected = err instanceof LookupError || err instanceof ProviderError;
      const message = expected ? err.message : "暂时无法生成报告，请稍后重试。";
      if (expected && err.retryAfter !== undefined) res.setHeader("Retry-After", err.retryAfter);
      res.statusCode = expected ? err.status : 500;
      if (json) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: message }));
      } else {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(page({ mint, mode, hasKey, samples, error: message }));
      }
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT 应为 0 至 65535 的整数。");
  const proKey = process.env.COINGECKO_API_KEY?.trim();
  const server = createApp(proKey
    ? { apiTier: "pro", apiKey: proKey }
    : { apiKey: process.env.COINGECKO_DEMO_API_KEY });
  server.listen(port, process.env.HOST?.trim() || "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address === "object") console.log(`Solana 风险证据面板  http://127.0.0.1:${address.port}/`);
  });
}
