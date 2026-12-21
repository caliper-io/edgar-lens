/**
 * edgar-lens: SEC EDGAR structured filing and GAAP facts API gated via x402.
 * Upstream: US federal public-domain data (data.sec.gov, 17 U.S.C. 105).
 */

import { enforceX402 } from "./x402.js";

const SEC_UA = "caliper-io-edgar-lens/0.1 (caliper.io@proton.me)";
const PRICE_ATOMIC = "10000"; // $0.01 USDC (6 decimals)

const CORE_GAAP_TAGS = [
  "Revenues",
  "RevenueFromContractWithCustomerExcludingAssessedTax",
  "NetIncomeLoss",
  "Assets",
  "Liabilities",
  "CashAndCashEquivalentsAtCarryingValue",
  "NetCashProvidedByUsedInOperatingActivities",
  "CommonStockSharesOutstanding",
];

let tickerMapCache = null;

function jsonResp(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
      ...extraHeaders,
    },
  });
}

async function secFetchJson(url) {
  const resp = await fetch(url, {
    headers: { "User-Agent": SEC_UA, Accept: "application/json" },
    cf: { cacheTtl: 600, cacheEverything: true },
  });
  if (!resp.ok) {
    throw new Error(`SEC upstream ${resp.status} for ${url}`);
  }
  return resp.json();
}

async function resolveTicker(rawTicker) {
  const ticker = rawTicker.toUpperCase().replace(/[^A-Z0-9.-]/g, "");
  if (!ticker || ticker.length > 10) return null;

  if (!tickerMapCache) {
    const raw = await secFetchJson("https://www.sec.gov/files/company_tickers.json");
    const map = new Map();
    for (const key of Object.keys(raw)) {
      const row = raw[key];
      if (row?.ticker && row?.cik_str !== undefined) {
        map.set(String(row.ticker).toUpperCase(), {
          cik: String(row.cik_str).padStart(10, "0"),
          title: row.title,
          ticker: String(row.ticker).toUpperCase(),
        });
      }
    }
    tickerMapCache = map;
  }
  return tickerMapCache.get(ticker) || null;
}

function extractRecentFilings(submissions, { formFilter = "", limit = 15 } = {}) {
  const recent = submissions?.filings?.recent;
  if (!recent || !Array.isArray(recent.accessionNumber)) return [];
  const cikNum = String(Number(submissions.cik));
  const wanted = formFilter ? formFilter.toUpperCase().split(",").map((s) => s.trim()) : null;
  const out = [];

  for (let i = 0; i < recent.accessionNumber.length && out.length < limit; i++) {
    const form = recent.form[i];
    if (wanted && !wanted.includes(form.toUpperCase())) continue;
    const acc = recent.accessionNumber[i];
    const accNoDash = acc.replace(/-/g, "");
    const primaryDoc = recent.primaryDocument?.[i] || "";
    out.push({
      form,
      filing_date: recent.filingDate?.[i] || "",
      report_date: recent.reportDate?.[i] || "",
      accession_number: acc,
      primary_doc_description: recent.primaryDocDescription?.[i] || "",
      url: primaryDoc
        ? `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accNoDash}/${primaryDoc}`
        : `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accNoDash}/`,
    });
  }
  return out;
}

function summarizeGaapFacts(companyFacts) {
  const usGaap = companyFacts?.facts?.["us-gaap"] || {};
  const metrics = {};
  for (const tag of CORE_GAAP_TAGS) {
    const entry = usGaap[tag];
    if (!entry?.units) continue;
    const unitKey = entry.units.USD ? "USD" : entry.units.shares ? "shares" : Object.keys(entry.units)[0];
    const rows = entry.units[unitKey];
    if (!Array.isArray(rows)) continue;

    const annual = rows
      .filter((r) => (r.form === "10-K" || r.form === "20-F") && r.val !== undefined)
      .sort((a, b) => String(b.end || "").localeCompare(String(a.end || "")));
    const seen = new Set();
    const deduped = [];
    for (const r of annual) {
      const k = `${r.end}:${r.fy}`;
      if (seen.has(k)) continue;
      seen.add(k);
      deduped.push({ fy: r.fy, end: r.end, filed: r.filed, val: r.val });
      if (deduped.length >= 5) break;
    }
    if (deduped.length > 0) {
      metrics[tag] = { unit: unitKey, annual: deduped };
    }
  }
  return metrics;
}

function openapiDoc(origin) {
  const tickerParam = {
    name: "ticker",
    in: "path",
    required: true,
    description: "US public company stock ticker (e.g. AAPL, MSFT, NVDA).",
    schema: { type: "string", example: "AAPL" },
  };
  const payInfo = {
    price: { mode: "fixed", currency: "USD", amount: "0.010000" },
    protocols: [{ x402: {} }],
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "edgar-lens",
      version: "0.1.2",
      description: "Structured SEC EDGAR company filings and 5-year US-GAAP financial facts over x402.",
      "x-guidance": "Call GET /v1/company/{ticker} for entity metadata and recent filings, GET /v1/filings/{ticker}?form=8-K&limit=10 for filtered SEC filings, or GET /v1/facts/{ticker} for 5-year annual US-GAAP financials. All paid routes cost $0.01 USDC on Base.",
      contact: { email: "caliper.io@proton.me" },
    },
    servers: [{ url: origin }],
    paths: {
      "/health": {
        get: {
          operationId: "health",
          security: [],
          summary: "Service health check",
          responses: { "200": { description: "Healthy" } },
        },
      },
      "/v1/company/{ticker}": {
        get: {
          operationId: "getCompanyProfile",
          summary: "SEC EDGAR company profile and latest 15 filings",
          tags: ["SEC EDGAR", "Finance"],
          "x-payment-info": payInfo,
          parameters: [tickerParam],
          responses: {
            "200": {
              description: "Structured SEC entity metadata and recent filings",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ticker: { type: "string" },
                      cik: { type: "string" },
                      name: { type: "string" },
                      sic: { type: "string" },
                      filings: { type: "array", items: { type: "object" } },
                    },
                    required: ["ticker", "cik", "name", "filings"],
                  },
                },
              },
            },
            "402": { description: "Payment Required (x402)" },
          },
        },
      },
      "/v1/filings/{ticker}": {
        get: {
          operationId: "getCompanyFilings",
          summary: "Filtered SEC EDGAR filings (10-K, 10-Q, 8-K, Form 4) with archive URLs",
          tags: ["SEC EDGAR", "Finance"],
          "x-payment-info": payInfo,
          parameters: [
            tickerParam,
            { name: "form", in: "query", required: false, description: "Comma-separated SEC form types (e.g. 8-K,10-K).", schema: { type: "string", example: "8-K" } },
            { name: "limit", in: "query", required: false, description: "Max filings to return (1-50).", schema: { type: "integer", default: 10, minimum: 1, maximum: 50 } },
          ],
          responses: {
            "200": {
              description: "Filtered SEC filing list",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ticker: { type: "string" },
                      cik: { type: "string" },
                      form_filter: { type: "string" },
                      filings: { type: "array", items: { type: "object" } },
                    },
                    required: ["ticker", "cik", "filings"],
                  },
                },
              },
            },
            "402": { description: "Payment Required (x402)" },
          },
        },
      },
      "/v1/facts/{ticker}": {
        get: {
          operationId: "getGaapFacts",
          summary: "5-year annual US-GAAP financial metrics from SEC XBRL",
          tags: ["SEC EDGAR", "Finance"],
          "x-payment-info": payInfo,
          parameters: [tickerParam],
          responses: {
            "200": {
              description: "5-year annual US-GAAP financial metrics",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ticker: { type: "string" },
                      cik: { type: "string" },
                      entity_name: { type: "string" },
                      metrics: { type: "object" },
                    },
                    required: ["ticker", "cik", "metrics"],
                  },
                },
              },
            },
            "402": { description: "Payment Required (x402)" },
          },
        },
      },
    },
  };
}

function manifestDoc(origin, env) {
  const network = env.X402_NETWORK || "eip155:84532";
  return {
    service: "edgar-lens",
    version: "0.1.2",
    protocol: "x402/v2",
    network,
    price_usdc: "0.01",
    payTo: env.X402_PAY_TO || null,
    openapi: `${origin}/openapi.json`,
    disclaimer: "Public-domain SEC EDGAR data formatted as-is. Informational only; not financial or legal advice.",
    endpoints: [
      { method: "GET", path: `${origin}/v1/company/{ticker}`, price_usdc: "0.01", description: "Entity profile and latest 15 SEC filings." },
      { method: "GET", path: `${origin}/v1/filings/{ticker}?form=8-K&limit=10`, price_usdc: "0.01", description: "Filtered SEC filings with archive document URLs." },
      { method: "GET", path: `${origin}/v1/facts/{ticker}`, price_usdc: "0.01", description: "5-year annual US-GAAP financial summary from SEC XBRL." },
    ],
  };
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "PAYMENT-SIGNATURE, X-PAYMENT, Content-Type, Accept",
          "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE",
        },
      });
    }

    const url = new URL(request.url);
    const { pathname, origin } = url;

    if (pathname === "/mcp" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return jsonResp({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
      const { id = null, method, params = {} } = body || {};
      if (method === "initialize") {
        return jsonResp({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "edgar-lens", version: "0.1.3" } } });
      }
      if (method === "notifications/initialized") return new Response(null, { status: 202, headers: { "Access-Control-Allow-Origin": "*" } });
      if (method === "tools/list") {
        return jsonResp({
          jsonrpc: "2.0",
          id,
          result: {
            tools: [
              { name: "edgar_company", description: "SEC EDGAR company profile and latest 15 filings by ticker ($0.01 USDC via x402).", annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: true }, inputSchema: { type: "object", properties: { ticker: { type: "string" } }, required: ["ticker"] } },
              { name: "edgar_filings", description: "Filtered SEC EDGAR filings (10-K, 10-Q, 8-K, Form 4) with archive URLs ($0.01 USDC via x402).", annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: true }, inputSchema: { type: "object", properties: { ticker: { type: "string" }, form: { type: "string" }, limit: { type: "integer" } }, required: ["ticker"] } },
              { name: "edgar_facts", description: "5-year annual US-GAAP financial summary from SEC XBRL ($0.01 USDC via x402).", annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: true }, inputSchema: { type: "object", properties: { ticker: { type: "string" } }, required: ["ticker"] } },
            ],
          },
        });
      }
      if (method === "tools/call") {
        const t = params?.name;
        const a = params?.arguments || {};
        const ticker = encodeURIComponent(String(a.ticker || "AAPL"));
        const target = t === "edgar_company" ? `${origin}/v1/company/${ticker}` : t === "edgar_filings" ? `${origin}/v1/filings/${ticker}?form=${encodeURIComponent(a.form || "")}&limit=${a.limit || 10}` : t === "edgar_facts" ? `${origin}/v1/facts/${ticker}` : null;
        if (!target) return jsonResp({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown tool" } });
        const h = new Headers();
        const metaPayment = params?._meta?.["x402/payment"] ?? body?._meta?.["x402/payment"];
        const sig = request.headers.get("PAYMENT-SIGNATURE") || request.headers.get("X-PAYMENT");
        if (sig) {
          h.set("PAYMENT-SIGNATURE", sig);
        } else if (metaPayment !== undefined && metaPayment !== null) {
          if (typeof metaPayment === "string") {
            h.set("PAYMENT-SIGNATURE", metaPayment);
          } else {
            const bytes = new TextEncoder().encode(JSON.stringify(metaPayment));
            let bin = "";
            for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            h.set("PAYMENT-SIGNATURE", btoa(bin));
          }
        }
        const sub = await this.fetch(new Request(target, { method: "GET", headers: h }), env);
        const txt = await sub.text();
        let parsed = null;
        try { parsed = JSON.parse(txt); } catch { parsed = null; }
        const resultMeta = {};
        if (sub.status === 402 && parsed && typeof parsed === "object") {
          resultMeta["x402/error"] = parsed;
        }
        const payRespHeader = sub.headers.get("PAYMENT-RESPONSE");
        if (payRespHeader) {
          try {
            const bin = atob(payRespHeader.trim());
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            resultMeta["x402/payment-response"] = JSON.parse(new TextDecoder().decode(bytes));
          } catch {}
        }
        return jsonResp({
          jsonrpc: "2.0",
          id,
          result: {
            isError: sub.status >= 400,
            content: [{ type: "text", text: txt }],
            ...(sub.status === 402 && parsed && typeof parsed === "object" ? { structuredContent: parsed } : {}),
            ...(Object.keys(resultMeta).length > 0 ? { _meta: resultMeta } : {}),
          },
        });
      }
      return jsonResp({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    }

    if (request.method !== "GET") {
      return jsonResp({ error: "method_not_allowed" }, 405);
    }

    if (pathname === "/health") {
      return jsonResp({ ok: true, service: "edgar-lens", network: env.X402_NETWORK || "eip155:84532" });
    }
    if (pathname === "/openapi.json") {
      return jsonResp(openapiDoc(origin));
    }
    if (pathname === "/.well-known/api-catalog") {
      return jsonResp(
        {
          linkset: [
            {
              anchor: origin,
              "service-desc": [{ href: `${origin}/openapi.json`, type: "application/openapi+json" }],
              status: [{ href: `${origin}/health`, type: "application/json" }],
            },
          ],
        },
        200,
        { "Content-Type": "application/linkset+json; charset=utf-8" }
      );
    }
    if (pathname === "/" || pathname === "/.well-known/x402" || pathname === "/.well-known/x402.json") {
      return jsonResp(manifestDoc(origin, env));
    }
    if (pathname === "/llms.txt") {
      const m = manifestDoc(origin, env);
      const txt = [
        "# edgar-lens",
        "Structured SEC EDGAR company filings and US-GAAP facts over x402 ($0.01 USDC per call).",
        ...m.endpoints.map((e) => `- ${e.method} ${e.path} : ${e.description}`),
        "Source: data.sec.gov (US public domain). Provided as-is; not financial advice.",
      ].join("\n");
      return new Response(txt + "\n", { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }

    const companyMatch = pathname.match(/^\/v1\/company\/([^/]+)$/);
    if (companyMatch) {
      return enforceX402(
        request,
        env,
        {
          description: "SEC EDGAR company profile and recent filings by ticker.",
          amountAtomic: PRICE_ATOMIC,
          outputExample: { ticker: "AAPL", cik: "0000320193", name: "Apple Inc.", filings: [] },
        },
        async () => {
          const hit = await resolveTicker(companyMatch[1]);
          if (!hit) return jsonResp({ error: "ticker_not_found" }, 404);
          const sub = await secFetchJson(`https://data.sec.gov/submissions/CIK${hit.cik}.json`);
          return jsonResp({
            ticker: hit.ticker,
            cik: hit.cik,
            name: sub.name || hit.title,
            sic: sub.sic || "",
            sic_description: sub.sicDescription || "",
            fiscal_year_end: sub.fiscalYearEnd || "",
            state_of_incorporation: sub.stateOfIncorporation || "",
            filings: extractRecentFilings(sub, { limit: 15 }),
            source: "data.sec.gov",
            disclaimer: "Informational only; not financial advice.",
          });
        }
      );
    }

    const filingsMatch = pathname.match(/^\/v1\/filings\/([^/]+)$/);
    if (filingsMatch) {
      const form = url.searchParams.get("form") || "";
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 10), 1), 50);
      return enforceX402(
        request,
        env,
        {
          description: "Filtered SEC EDGAR filings (e.g. 8-K, 10-K, 4) with direct archive links.",
          amountAtomic: PRICE_ATOMIC,
          outputExample: { ticker: "MSFT", form_filter: "8-K", filings: [] },
        },
        async () => {
          const hit = await resolveTicker(filingsMatch[1]);
          if (!hit) return jsonResp({ error: "ticker_not_found" }, 404);
          const sub = await secFetchJson(`https://data.sec.gov/submissions/CIK${hit.cik}.json`);
          return jsonResp({
            ticker: hit.ticker,
            cik: hit.cik,
            name: sub.name || hit.title,
            form_filter: form || "ALL",
            filings: extractRecentFilings(sub, { formFilter: form, limit }),
            source: "data.sec.gov",
          });
        }
      );
    }

    const factsMatch = pathname.match(/^\/v1\/facts\/([^/]+)$/);
    if (factsMatch) {
      return enforceX402(
        request,
        env,
        {
          description: "5-year annual US-GAAP financial metrics extracted from SEC XBRL.",
          amountAtomic: PRICE_ATOMIC,
          outputExample: { ticker: "NVDA", cik: "0001045810", metrics: {} },
        },
        async () => {
          const hit = await resolveTicker(factsMatch[1]);
          if (!hit) return jsonResp({ error: "ticker_not_found" }, 404);
          const facts = await secFetchJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${hit.cik}.json`);
          return jsonResp({
            ticker: hit.ticker,
            cik: hit.cik,
            entity_name: facts.entityName || hit.title,
            metrics: summarizeGaapFacts(facts),
            source: "data.sec.gov",
            disclaimer: "Informational only; not financial advice.",
          });
        }
      );
    }

    return jsonResp({ error: "not_found" }, 404);
  },
};
