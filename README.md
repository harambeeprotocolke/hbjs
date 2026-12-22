# @harambeeprotocolke/sdk — JavaScript/TypeScript SDK for Harambee Protocol

Official JavaScript/TypeScript client library for the [Harambee Protocol](https://github.com/harambeeprotocolke).

## Install

```bash
npm install @harambeeprotocolke/sdk
```

## Quick Start

```typescript
import { HarambeeClient } from "@harambeeprotocolke/sdk";

const client = new HarambeeClient("https://node.harambee.net");

// Deploy a process with 3 mothers
const deploy = await client.deploy({
  mothers: ["node1-addr", "node2-addr", "node3-addr"],
  children: 3,
});
console.log("Process deployed:", deploy.txid);

// Submit a transaction (routed to the process's primary mother)
const { id } = await client.submit({
  process: deploy.txid,
  data: "set greeting=Hello World",
  fee: 1_000_000_000_000_000, // 1 mHB
});
console.log("TX submitted:", id);

// Wait for confirmation
const confirmed = await client.waitCommitted(id, 30000);
if (confirmed) {
  console.log("✅ Transaction committed!");
}
```

## API Reference

### `new HarambeeClient(baseURL, options?)`

| Option | Type | Description |
|--------|------|-------------|
| `baseURL` | `string` | Node HTTPS address |
| `options.fetch` | `function` | Custom fetch implementation |

### Client Methods

| Method | Returns | Description |
|--------|---------|-------------|
| `primary(processID)` | `PrimaryInfo` | Resolve the process's primary mother route |
| `submit(req)` | `SubmitResponse` | Submit a transaction (routes to the primary, follows one 421) |
| `submitTx(msg, fee, requestID?)` | `TxResponse` | Post a pre-signed message to `POST /api/v1/tx` |
| `deploy(req)` | `DeployResponse` | Deploy a new process |
| `txStatus(msgID, processID?)` | `TxStatus` | Check tx status |
| `waitCommitted(msgID, timeoutMs = 30000)` | `boolean` | Poll until committed |
| `status()` | `NodeStatus` | Get node status |
| `state(processID)` | `string` | Get state fingerprint |
| `readKey(process, key, opts?)` | `KeyResponse` | Fetch a value with a Merkle proof and verify it locally |
| `registry()` | `Registry` | Fetch the mesh-wide process registry |
| `mothersWho(processID)` | `MotherInfo[]` | List mothers |
| `addMother(processID, addr)` | `void` | Add a mother dynamically |
| `removeMother(processID, addr)` | `void` | Remove a mother dynamically |
| `mempoolPending(processID)` | `PendingEntry[]` | List pending txs |
| `burstDrain()` | `void` | Trigger immediate drain |
| `shutdown()` | `ShutdownResponse` | Graceful shutdown with mempool transfer |
| `peers()` | `PeerList` | Get peer list |
| `memStats()` | `Record<string, unknown>` | Get memory stats |

`SubmitRequest` fields: `process`, `data`, `fee`, `priority`, `ussd`, `children`,
`request_id`. `DeployRequest` fields include `id`, `name`, `children`, `mothers`,
`primary_mother`, `module_format`, `auto_scale`, `min_mothers`, `max_mothers`,
`fee_policy`, and the autoscaler bounds.

### Verified reads

```typescript
const res = await client.readKey("hb", "greeting", {
  wallet: "hb1...",     // optional: paying wallet (X-HB-Wallet)
  readPass: "...",      // optional: signed read pass (X-HB-ReadPass)
  nodeId: "...",        // optional: O(1) routing hint
});
if (res.present) {
  console.log(new TextDecoder().decode(res.value));
}

const reg = await client.registry();
console.log(reg.entries);
```

`readKey` verifies the sparse-Merkle proof and binds the value to the proven
value before returning. An absent key is a valid non-inclusion proof
(`present: false`), not an error.

### Errors

| Class | Fields | When |
|-------|--------|------|
| `NotPrimaryError` | `process`, `primary`, `primaryId`, `primaryUrl`, `selfId`, `selfUrl` | A node answered `421 Misdirected Request` |
| `ReadError` | `status`, `body`, `retryAfterMs` | A read was rejected (402/429/503) |

### Retry helper

```typescript
import { submitWithRetry } from "@harambeeprotocolke/sdk";

const { id, committed } = await submitWithRetry(
  client,
  { process: "hb", data: "set greeting=Hello", fee: 1_000_000_000_000_000 },
  { timeoutMs: 30000, pollIntervalMs: 500 }
);
```

`submitWithRetry(client, req, options?)` submits once and only polls for
confirmation (`timeoutMs`, `pollIntervalMs`, `maxRetries`). It never submits a
second time. `submit` already resolves the primary, follows one 421, and reuses
one `request_id`.

`verifyProof(proof, root)` verifies a sparse-Merkle proof without a client.
`readKey` already does this for you.

## Primary routing and safe retries

A process's writes are owned by exactly one node: its **primary mother**.
`submit()` resolves `GET /primary`, posts there with a generated `request_id`,
and returns after the node accepts the write. If the node answers
`421 Misdirected Request`, the SDK follows `primaryId`/`primaryUrl` **once**,
resubmitting the same request id — it never fans out to several mothers, which
is what turns one logical submission into two executions.

When retrying one logical submission yourself, reuse `request_id` in the request.

## Browser Usage

```typescript
import { HarambeeClient } from "@harambeeprotocolke/sdk";

// For nodes with valid TLS certs (Let's Encrypt)
const client = new HarambeeClient("https://node.harambee.net");

const status = await client.status();
console.log("Node ID:", status.id);
```

## Node.js with Self-Signed Certs

```bash
# Disable TLS verification for local development only
NODE_TLS_REJECT_UNAUTHORIZED=0 node app.js
```

## License

MIT
