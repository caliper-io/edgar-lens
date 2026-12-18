#!/usr/bin/env node
/**
 * Minimal stdio JSON-RPC 2.0 MCP client for edgar-lens.
 * Passes optional X402_PAYMENT_SIGNATURE env var or returns 402 payment requirements.
 */

import readline from "node:readline";

const BASE_URL = (process.env.EDGAR_LENS_URL || "https://edgar-lens.caliper-io.workers.dev").replace(/\/+$/, "");

const TOOLS = [
  {
    name: "edgar_company",
    description: "Fetch SEC EDGAR profile and 15 latest filings for a US stock ticker ($0.01 USDC via x402).",
    inputSchema: {
      type: "object",
      properties: {
        ticker: { type: "string", description: "Stock ticker symbol (e.g. AAPL)." },
        payment_signature: { type: "string", description: "Optional Base64 x402 PAYMENT-SIGNATURE header." },
      },
      required: ["ticker"],
    },
  },
  {
    name: "edgar_filings",
    description: "Fetch filtered SEC filings (8-K, 10-K, 4) for a ticker ($0.01 USDC via x402).",
    inputSchema: {
      type: "object",
      properties: {
        ticker: { type: "string" },
        form: { type: "string", description: "Comma-separated form types (e.g. 8-K,4)." },
        limit: { type: "integer", default: 10 },
        payment_signature: { type: "string" },
      },
      required: ["ticker"],
    },
  },
  {
    name: "edgar_facts",
    description: "Fetch 5-year annual US-GAAP financial summary for a ticker ($0.01 USDC via x402).",
    inputSchema: {
      type: "object",
      properties: {
        ticker: { type: "string" },
        payment_signature: { type: "string" },
      },
      required: ["ticker"],
    },
  },
];

async function callEndpoint(path, paymentSig) {
  const headers = { Accept: "application/json" };
  const sig = paymentSig || process.env.X402_PAYMENT_SIGNATURE;
  if (sig) headers["PAYMENT-SIGNATURE"] = sig;
  const resp = await fetch(`${BASE_URL}${path}`, { headers });
  const text = await resp.text();
  if (resp.status === 402) {
    return {
      status: 402,
      payment_required_header: resp.headers.get("PAYMENT-REQUIRED"),
      body: JSON.parse(text),
    };
  }
  return {
    status: resp.status,
    payment_response_header: resp.headers.get("PAYMENT-RESPONSE"),
    body: JSON.parse(text),
  };
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = req;
  if (method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "edgar-lens-mcp", version: "0.1.0" },
      },
    });
  }
  if (method === "tools/list") {
    return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  }
  if (method === "tools/call") {
    const { name, arguments: args = {} } = params || {};
    try {
      let path;
      if (name === "edgar_company") {
        path = `/v1/company/${encodeURIComponent(args.ticker)}`;
      } else if (name === "edgar_filings") {
        const qs = new URLSearchParams();
        if (args.form) qs.set("form", args.form);
        if (args.limit) qs.set("limit", String(args.limit));
        path = `/v1/filings/${encodeURIComponent(args.ticker)}?${qs.toString()}`;
      } else if (name === "edgar_facts") {
        path = `/v1/facts/${encodeURIComponent(args.ticker)}`;
      } else {
        return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${name}` } });
      }
      const data = await callEndpoint(path, args.payment_signature);
      return send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] },
      });
    } catch (err) {
      return send({
        jsonrpc: "2.0",
        id,
        result: { isError: true, content: [{ type: "text", text: String(err?.message || err) }] },
      });
    }
  }
  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unsupported method: ${method}` } });
  }
});
