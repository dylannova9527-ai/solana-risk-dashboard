export interface Evidence {
  label: string;
  value: string | null;
  detail: string;
  source: string;
}

export interface Report {
  mint: string;
  mode: "demo" | "live";
  observedAt: string;
  items: Evidence[];
  warnings: string[];
}

const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const providers = {
  demo: { origin: "https://api.coingecko.com", keyHeader: "x-cg-demo-api-key", name: "Demo" },
  pro: { origin: "https://pro-api.coingecko.com", keyHeader: "x-cg-pro-api-key", name: "Pro" },
} as const;
export type ApiTier = keyof typeof providers;
const infoSource = "CoinGecko · 代币信息";

export function isMint(value: string): boolean {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  let decoded = 0n;
  for (const character of value) {
    const digit = alphabet.indexOf(character);
    if (digit < 0) return false;
    decoded = decoded * 58n + BigInt(digit);
  }
  const leadingZeros = value.match(/^1*/)?.[0].length ?? 0;
  const valueBytes = decoded === 0n ? 0 : Math.ceil(decoded.toString(16).length / 2);
  return leadingZeros + valueBytes === 32;
}

type Fields = Record<string, unknown>;

function object(value: unknown): Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Fields : {};
}

function tokenAttributes(mint: string, info: unknown): Fields | null {
  const token = object(object(info).data);
  const attributes = object(token.attributes);
  return token.type === "token" && token.id === `solana_${mint}` && attributes.address === mint
    ? attributes : null;
}

function isTokenRelation(relation: unknown, mint: string): boolean {
  const data = object(object(relation).data);
  return data.type === "token" && data.id === `solana_${mint}`;
}

function firstPool(mint: string, pools: unknown) {
  const rows = object(pools).data;
  if (!Array.isArray(rows)) return null;
  for (const row of rows) {
    const pool = object(row);
    const attributes = object(pool.attributes);
    const address = attributes.address;
    if (typeof address !== "string" || !isMint(address) ||
        pool.type !== "pool" || pool.id !== `solana_${address}`) continue;
    const relationships = object(pool.relationships);
    const base = isTokenRelation(relationships.base_token, mint);
    const quote = isTokenRelation(relationships.quote_token, mint);
    if (base !== quote) return { attributes, address, base };
  }
  return null;
}

function numeric(value: unknown, min: number, max = Infinity): number | null {
  if (typeof value !== "number" &&
      !(typeof value === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value))) return null;
  const number = Number(value);
  // A nonzero decimal too small for a JS number is unknown, not a measured zero.
  if (number === 0 && typeof value === "string" && /[1-9]/.test(value.split(/e/i, 1)[0])) return null;
  return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

function timestamp(value: unknown): number | null {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const parsed = Date.parse(value);
  // Date.parse can roll an impossible calendar date forward, such as April 31.
  const day = value.slice(0, 10);
  const midnight = Date.parse(day + "T00:00:00Z");
  return Number.isFinite(parsed) && Number.isFinite(midnight) &&
    new Date(midnight).toISOString().startsWith(day) ? parsed : null;
}

function age(start: number | null, end: number | null): string | null {
  if (end === null || start === null || start > end) return null;
  const hours = Math.floor((end - start) / 3_600_000);
  if (hours === 0) return "不足 1 小时";
  return hours < 24 ? hours + " 小时" : Math.floor(hours / 24) + " 天";
}

function authority(value: unknown): string | null {
  if (value === "yes") return "已保留";
  if (value === "no") return "已关闭";
  return null;
}

export function normalize(mint: string, info: unknown, pools: unknown, observedAt: string): Evidence[] {
  const attributes = tokenAttributes(mint, info);
  const pool = firstPool(mint, pools);
  const poolSource = pool ? `CoinGecko · 热门池 · ${pool.address}` : "CoinGecko · 热门池";
  const holders = object(attributes?.holders);
  const updated = timestamp(holders.last_updated);
  const observation = timestamp(observedAt);
  const concentration = numeric(object(holders.distribution_percentage).top_10, 0, 100);
  const holdersFromFuture = updated !== null && observation !== null && updated > observation;
  const holderTime = updated !== null && !holdersFromFuture
    ? "统计时间 " + new Date(updated).toISOString() + "。" : "统计时间不可用。";
  const reserve = numeric(pool?.attributes.reserve_in_usd, 0);
  const created = timestamp(pool?.attributes.pool_created_at);
  const poolAge = age(created, observation);
  const changes = object(pool?.attributes.price_change_percentage);
  const period = (key: "h1" | "h24", label: string): Evidence => {
    const value = pool?.base ? numeric(changes[key], -100) : null;
    return {
      label, value: value === null ? null : (value > 0 ? "+" : "") + value + "%",
      detail: pool && !pool.base ? "此代币为报价侧，无法从池涨跌幅确认其价格变化。" : "该池基础代币在此期间的价格变化。",
      source: poolSource,
    };
  };

  return [
    { label: "增发权限", value: authority(attributes?.mint_authority),
      detail: "保留权限时，持权方可增加代币供应。", source: infoSource },
    { label: "冻结权限", value: authority(attributes?.freeze_authority),
      detail: "保留权限时，持权方可冻结代币账户。", source: infoSource },
    { label: "前十持仓占比", value: concentration === null || holdersFromFuture ? null : concentration + "%",
      detail: "前十地址合计占总供应量的比例，含交易所和金库等地址。" + holderTime, source: infoSource },
    { label: "最大单一持仓占比", value: null,
      detail: "当前接口提供分组合计，无法据此拆出单一地址的持仓。", source: infoSource },
    { label: "单池流动性", value: reserve === null ? null : reserve.toLocaleString("zh-CN", { maximumSignificantDigits: 12 }) + " USD",
      detail: "按流动性和成交额排序，取首页首个匹配池的美元储备。储备较少时，交易对价格的影响可能较大。", source: poolSource },
    { label: "池龄", value: poolAge,
      detail: poolAge && created !== null ? "创建于 " + new Date(created).toISOString() + "，按查询时点计算。"
        : "依据所选池的创建时间计算。", source: poolSource },
    period("h1", "1 小时涨跌幅"), period("h24", "24 小时涨跌幅"),
    { label: "7 日振幅", value: null, detail: "当前查询未读取过去七天的最高价和最低价，无法计算区间振幅。", source: poolSource },
  ];
}

export class ProviderError extends Error {
  readonly status: number;
  readonly retryAfter?: number;
  constructor(status: number, message: string, retryAfter?: number) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function retrySeconds(response: Response) {
  const value = response.headers.get("Retry-After")?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : undefined;
}

function responseError(response: Response): ProviderError {
  if (response.status === 429) {
    const delay = retrySeconds(response);
    return new ProviderError(429, delay === undefined ? "数据服务限流，请稍后重试。" : `数据服务限流，请在 ${delay} 秒后重试。`, delay);
  }
  if (response.status === 404) return new ProviderError(404, "数据服务尚未收录此地址的记录。");
  if (response.status === 401 || response.status === 403) return new ProviderError(502, "数据服务鉴权失败，请检查服务端密钥及权限。");
  if (response.status === 408 || response.status === 504) return new ProviderError(504, "数据服务响应超时，请稍后重试。");
  return new ProviderError(502, "数据服务暂时不可用，请稍后重试。");
}

type Result = { data: unknown; error?: never } | { data?: never; error: ProviderError };

async function request(
  mint: string, endpoint: "info" | "pools?page=1", key: string, fetcher: typeof fetch, apiTier: ApiTier,
): Promise<Result> {
  const { origin, keyHeader } = providers[apiTier];
  const signal = AbortSignal.timeout(6_000);
  try {
    const response = await fetcher(`${origin}/api/v3/onchain/networks/solana/tokens/${mint}/${endpoint}`, {
      headers: { accept: "application/json", [keyHeader]: key }, redirect: "error", signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { error: responseError(response) };
    }
    const data: unknown = await response.json();
    const rows = object(data).data;
    const valid = endpoint === "info" ? tokenAttributes(mint, data) !== null
      : Array.isArray(rows) && (rows.length === 0 || firstPool(mint, data) !== null);
    return valid ? { data } : { error: new ProviderError(502, "数据服务返回的记录与查询不符或格式异常。") };
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === "TimeoutError")) {
      return { error: new ProviderError(504, "数据服务响应超时，请稍后重试。") };
    }
    return { error: new ProviderError(502, "数据服务连接失败或响应格式异常。") };
  }
}

export async function fetchLive(
  mint: string, key: string, fetcher: typeof fetch = fetch, onRateLimit?: (seconds: number) => void,
  apiTier: ApiTier = "demo",
): Promise<Report> {
  if (!isMint(mint)) throw new ProviderError(400, "请输入有效的 Solana mint 地址。");
  if (!key.trim()) throw new ProviderError(503, `服务端尚未配置 CoinGecko ${providers[apiTier].name} 密钥。`);
  const [info, pools] = await Promise.all([
    request(mint, "info", key, fetcher, apiTier), request(mint, "pools?page=1", key, fetcher, apiTier),
  ]);
  const throttled = [info.error, pools.error].filter((error): error is ProviderError => error?.status === 429);
  if (throttled.length) {
    const seconds = Math.max(...throttled.map(error => error.retryAfter ?? 60));
    onRateLimit?.(seconds);
    if (info.error && pools.error) throw new ProviderError(429, `数据服务限流，请在 ${seconds} 秒后重试。`, seconds);
  }
  if (info.error && pools.error) {
    throw info.error.status === 404 ? pools.error : info.error;
  }

  if (info.error?.status === 404 && !pools.error && !firstPool(mint, pools.data)) {
    throw new ProviderError(404, "数据服务未收录此 mint 的代币信息，当前查询也未找到匹配的交易池。");
  }

  const warnings: string[] = [];
  if (info.error) warnings.push("代币信息不可用。" + info.error.message);
  if (pools.error) warnings.push("池数据不可用。" + pools.error.message);
  if (!pools.error && !firstPool(mint, pools.data)) warnings.push("当前查询未找到匹配的交易池。");
  const observedAt = new Date().toISOString();
  return { mint, mode: "live", observedAt, items: normalize(mint, info.data, pools.data, observedAt), warnings };
}
