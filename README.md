# x402 IPFS Upload Gateway

A local-first TypeScript service that gates IPFS uploads behind an x402 v2 payment. Clients pay in Base USDC, the server verifies and settles the payment through a facilitator, then forwards the file to a private server-side IPFS upload upstream.

The public client only sees this gateway:

```text
POST /ipfs/evidence
HEAD /ipfs/evidence
```

The upstream upload endpoint is configured through environment variables and is never returned to callers.

## What It Does

- Accepts `multipart/form-data` uploads with exactly one `file` field.
- Returns x402 `402 Payment Required` challenges for unpaid requests.
- Verifies x402 v2 exact EVM payments before parsing/uploading files.
- Settles payment before calling the costly IPFS upstream.
- Returns CID values as `/ipfs/<CID>`, preserving evidence-submission compatibility.
- Keeps the standard `PAYMENT-RESPONSE` header for x402 settlement receipts.
- Enforces upload size, MIME allowlist, pre-payment rate limits, paid concurrency limits, idempotency caching, temp-file cleanup, and structured logs.

## Payment Defaults

The default payment target is Base mainnet USDC:

```text
network: eip155:8453
scheme: exact
asset: 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913
asset name: USD Coin
asset version: 2
asset decimals: 6
transfer method: eip3009
amount: 10000 atoms, equal to 0.01 USDC
```

The default facilitator URL is Coinbase CDP:

```text
https://api.cdp.coinbase.com/platform/v2/x402
```

CDP API credentials are server-side only. Paying clients do not need CDP keys.

## Security Model

This gateway hides the configured upstream URL from normal API callers, but it cannot make a third-party public upstream private. For production, use one of these patterns:

- Run your own private IPFS pinning backend.
- Protect the upstream with a server-to-server secret header such as `X-Internal-Upload-Secret`.
- Keep `IPFS_UPSTREAM_URL`, `IPFS_UPSTREAM_SECRET`, and CDP credentials only in private environment variables.

Do not commit `.env`. This repo intentionally has no hardcoded IPFS upstream URL.

## Configuration

Copy the example env file:

```bash
cp .env.example .env
```

Set at minimum:

```text
MERCHANT_ADDRESS=0xYourReceivingAddress
IPFS_UPSTREAM_URL=https://your-private-ipfs-upload-endpoint.example/upload
FACILITATOR_URL=https://api.cdp.coinbase.com/platform/v2/x402
CDP_API_KEY_ID=your-cdp-api-key-id
CDP_API_KEY_SECRET=your-cdp-api-key-secret
REQUIRE_FACILITATOR_SUPPORTED=true
```

Full Base USDC settings:

```text
IPFS_UPLOAD_NETWORK=eip155:8453
IPFS_UPLOAD_SCHEME=exact
IPFS_UPLOAD_ASSET_ADDRESS=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913
IPFS_UPLOAD_ASSET_DECIMALS=6
IPFS_UPLOAD_ASSET_NAME=USD Coin
IPFS_UPLOAD_ASSET_VERSION=2
IPFS_UPLOAD_ASSET_TRANSFER_METHOD=eip3009
IPFS_UPLOAD_PRICE_USDC_ATOMS=10000
PAYMENT_MAX_TIMEOUT_SECONDS=300
```

## Local Development

Install dependencies:

```bash
npm install
```

Run checks:

```bash
npm run typecheck
npm test
npm run build
npm run lint
```

Start the service:

```bash
npm run dev
```

Health check:

```bash
curl -i http://localhost:3000/health
```

Unpaid upload test. This should return `402 Payment Required`:

```bash
curl -i -X POST \
  "http://localhost:3000/ipfs/evidence" \
  -F file=@./examples/item.json
```

Payment discovery without sending an upload body:

```bash
curl -I "http://localhost:3000/ipfs/evidence"
```

## Agent Integration

Give x402-aware uploading agents these instructions:

```text
Endpoint:

POST https://your-domain.example/ipfs/evidence

Use multipart/form-data with exactly one field:

file=@./item.json

Flow:

1. First make the POST without payment.
2. Read the HTTP 402 response and parse the PAYMENT-REQUIRED header.
3. Create an x402 v2 exact EVM payment using the returned requirements.
4. Retry the same multipart POST with PAYMENT-SIGNATURE.
5. On success, save:
   - response body: { "cids": ["/ipfs/<CID>"] }
   - raw PAYMENT-RESPONSE header
   - decoded PAYMENT-RESPONSE JSON
   - Base transaction hash from decodedPaymentResponse.transaction
6. Return /ipfs/<CID> exactly as received. Do not convert it to an HTTP gateway URL.
```

Minimal success output for an agent:

```json
{
  "cid": "/ipfs/<CID>",
  "baseTxHash": "0x..."
}
```

## API Behavior

`HEAD /ipfs/evidence`

- Returns `402 Payment Required`.
- Includes `PAYMENT-REQUIRED`.
- Does not require or read an upload body.

`POST /ipfs/evidence`

- Requires `multipart/form-data`.
- Requires one `file` field.
- Rejects unpaid requests before parsing/uploading.
- Verifies payment before parsing the upload.
- Settles payment before forwarding to the IPFS upstream.
- Returns the upstream CID response.

Success response:

```json
{
  "cids": ["/ipfs/<CID>"]
}
```

The `PAYMENT-RESPONSE` header is the x402 settlement receipt. For Base USDC it normally decodes to:

```json
{
  "success": true,
  "payer": "0x...",
  "transaction": "0x...",
  "network": "eip155:8453",
  "amount": "10000"
}
```

## Docker

```bash
docker build -t x402-ipfs-upload-gateway .
docker run --env-file .env -p 3000:3000 x402-ipfs-upload-gateway
```

## Production Notes

- Set `NODE_ENV=production`.
- Set `REQUIRE_FACILITATOR_SUPPORTED=true`.
- Use real CDP secret API credentials.
- Use a private or protected IPFS upstream.
- Keep `MAX_UPLOAD_BYTES` below your upstream and hosting limits.
- Keep returned CIDs as `/ipfs/<CID>` for on-chain evidence submissions.

## License

MIT
