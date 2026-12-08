import type { Report } from './evidence.js';

interface PageOptions {
  mint: string;
  mode: 'demo' | 'live';
  hasKey: boolean;
  samples: readonly { mint: string; name: string }[];
  report?: Report;
  error?: string;
}

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    const entities: Record<string, string> = {
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    };
    return entities[char]!;
  });
}

function sampleLinks(samples: PageOptions['samples']): string {
  if (!samples.length) return '';
  return `<div class="samples"><h3>试用本地样本</h3><ul>${samples.map(({ mint, name }) =>
    `<li><a href="/?mode=demo&amp;mint=${escape(encodeURIComponent(mint))}">${escape(name)} <span aria-hidden="true">↗</span></a></li>`
  ).join('')}</ul></div>`;
}

function lookupForm({ mint, mode, hasKey, samples }: PageOptions): string {
  return `<aside class="lookup" aria-labelledby="lookup-title">
    <h2 id="lookup-title">查询代币</h2>
    <form action="/" method="get">
      <label for="mint">Mint 地址</label>
      <input type="text" id="mint" name="mint" value="${escape(mint)}"
        placeholder="粘贴 Solana mint 地址" required minlength="32" maxlength="44"
        pattern="[1-9A-HJ-NP-Za-km-z]{32,44}" title="输入 32 至 44 位 Solana Base58 地址，不含数字 0、字母 O、I 或小写 l。"
        spellcheck="false" autocomplete="off" autocapitalize="none" dir="ltr">
      <label for="mode">数据来源</label>
      <select id="mode" name="mode" aria-describedby="mode-note">
        <option value="demo"${mode === 'demo' ? ' selected' : ''}>本地演示</option>
        <option value="live"${mode === 'live' ? ' selected' : ''}>CoinGecko 实时查询</option>
      </select>
      <p class="field-note" id="mode-note">${hasKey
        ? '本地演示仅支持下方样本地址。'
        : '服务端暂未配置 API 密钥，可选择下方本地样本。'}</p>
      <button type="submit">查看证据 <span aria-hidden="true">→</span></button>
    </form>
    ${sampleLinks(samples)}
  </aside>`;
}

function displayTime(raw: string): string {
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) return '时间不可用';
  const iso = date.toISOString();
  return `<time datetime="${escape(iso)}">${escape(iso.slice(0, 16).replace('T', ' '))} UTC</time>`;
}

function evidenceReport(report: Report): string {
  const demo = report.mode === 'demo';
  const warnings = report.warnings.length
    ? `<div class="warnings" role="status"><h3>数据提示</h3><ul>${report.warnings.map(w => `<li>${escape(w)}</li>`).join('')}</ul></div>`
    : '';

  return `<section class="report" aria-labelledby="report-title">
    <header class="report-head">
      <div class="report-heading"><h2 id="report-title">证据明细</h2>
        <span class="mode-tag ${demo ? 'demo-tag' : ''}">${demo ? '本地演示' : 'CoinGecko 查询'}</span>
      </div>
      ${demo ? '<p class="demo-notice">以下为虚构样本，仅用于演示。所有数值和权限状态均来自本地数据。</p>' : '<p class="attribution">链上数据由 <a href="https://www.coingecko.com/en/api">CoinGecko API</a> 提供</p>'}
      <dl class="metadata">
        <div><dt>Mint 地址</dt><dd><code dir="ltr">${escape(report.mint)}</code></dd></div>
        <div><dt>${demo ? '样本时间' : '查询时间'}</dt><dd>${displayTime(report.observedAt)}</dd></div>
      </dl>
    </header>
    ${warnings}
    <dl class="facts">${report.items.map(item => `<div class="fact">
      <dt>${escape(item.label)}</dt>
      <dd>
        <p class="reading${item.value === null ? ' unavailable' : ''}">${item.value === null ? '不可用' : escape(item.value)}</p>
        <p class="detail">${escape(item.detail)}</p>
        <p class="source"><span>${demo ? '样本字段' : '数据来源'}</span> ${escape(item.source)}</p>
      </dd>
    </div>`).join('')}</dl>
  </section>`;
}

export function page(options: PageOptions): string {
  let panel = '<section class="placeholder" aria-labelledby="start-title"><h2 id="start-title">等待查询</h2><p>输入 mint 地址查看代币证据，或选择本地样本预览。</p></section>';
  if (options.error) {
    panel = `<section class="placeholder error" role="alert"><h2>查询未完成</h2><p>${escape(options.error)}</p></section>`;
  } else if (options.report) {
    panel = evidenceReport(options.report);
  }
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light"><title>代币风险证据 · Solana 观察台</title><link rel="stylesheet" href="/style.css"></head>
<body>
  <header class="mast"><div class="frame mast-inner">
    <span class="brand"><i class="mark" aria-hidden="true"></i>Solana 观察台</span>
    <span class="read-only">只读查询</span>
  </div></header>
  <main class="frame">
    <div class="intro"><h1>代币风险证据</h1><p>按 mint 地址核对权限、持仓分布和交易池数据。缺失的证据标记为“不可用”。</p></div>
    <div class="layout">${lookupForm(options)}${panel}</div>
  </main>
</body></html>`;
}
