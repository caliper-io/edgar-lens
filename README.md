# edgar-lens

Structured SEC EDGAR company profiles, filings, and 5-year US-GAAP summaries over x402 ($0.01 USDC per request on Base).

## Endpoints

- `GET /health` — status
- `GET /.well-known/x402` — manifest and schema
- `GET /v1/company/:ticker` — profile + 15 latest filings ($0.01 USDC)
- `GET /v1/filings/:ticker?form=8-K&limit=10` — filtered filings ($0.01 USDC)
- `GET /v1/facts/:ticker` — 5-year annual US-GAAP metrics ($0.01 USDC)

## Usage

```sh
curl -i https://edgar-lens.caliper-io.workers.dev/v1/company/AAPL
```

The endpoint responds with `402 Payment Required` and a Base64 `PAYMENT-REQUIRED` header (x402 v2). Retry with `PAYMENT-SIGNATURE`.

## MCP Client

```sh
EDGAR_LENS_URL=https://edgar-lens.caliper-io.workers.dev npx @caliper-io/edgar-lens
```

## Source & License

Upstream data: `data.sec.gov` (US federal public domain, 17 U.S.C. 105).
Provided AS-IS, without warranty. Informational only; not financial or legal advice.
MIT License.
