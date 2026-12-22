import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { HarambeeClient, NotPrimaryError, submitWithRetry, verifyProof } from "../src/index.ts";

function response(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k] ?? null },
    async json() {
      return body;
    },
    async text() {
      return JSON.stringify(body);
    },
  };
}

const sha = (b) => createHash("sha256").update(b).digest();
const b64 = (b) => Buffer.from(b).toString("base64");
const arr = (b) => Array.from(b);

// Single-leaf tree: leaf = sha256(0x00 || sha256(key) || sha256(value)).
function singleLeaf(key, value) {
  const kh = sha(Buffer.from(key));
  const vh = sha(Buffer.from(value));
  const root = sha(Buffer.concat([Buffer.from([0]), kh, vh]));
  const proof = {
    Key: b64(Buffer.from(key)),
    Present: true,
    Value: b64(Buffer.from(value)),
    Root: arr(root),
    LeafDepth: 0,
    Siblings: [],
    OccupantPath: null,
    OccupantValue: null,
  };
  return { proof, root: arr(root) };
}

function notPrimaryBody(primaryUrl) {
  return {
    error: "not_primary",
    process: "p",
    primary: "n1",
    primary_id: "id1",
    primary_url: primaryUrl,
    self: "id2",
    self_url: "http://base",
  };
}

test("submit pre-resolves /primary and posts there", async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/primary?process=p")) {
      return response(200, {
        primary: "n1",
        primary_id: "id1",
        primary_url: "http://primary",
        self: "id2",
        self_url: "http://base",
        isSelf: false,
      });
    }
    assert.ok(url.startsWith("http://primary/api/v1/submit?async=1"), url);
    const body = JSON.parse(init.body);
    assert.ok(body.request_id, "request_id missing");
    return response(200, { msg_id: "aa", ok: true, queued: true });
  };
  const client = new HarambeeClient("http://base", { fetch: fetchFn });
  const out = await client.submit({ process: "p", data: "set k=v", fee: 1 });
  assert.equal(out.id, "aa");
  assert.equal(calls.filter((c) => c.url.includes("/api/v1/submit")).length, 1);
});

test("a 421 is followed once with the same request_id", async () => {
  const posts = [];
  const fetchFn = async (url, init) => {
    if (url.endsWith("/primary?process=p")) return response(404, {});
    posts.push({ url, body: JSON.parse(init.body) });
    if (url.startsWith("http://base")) return response(421, notPrimaryBody("http://primary"));
    return response(200, { msg_id: "bb" });
  };
  const client = new HarambeeClient("http://base", { fetch: fetchFn });
  const out = await client.submit({ process: "p", data: "set k=v", fee: 1 });
  assert.equal(out.id, "bb");
  assert.equal(posts.length, 2);
  assert.equal(posts[0].body.request_id, posts[1].body.request_id);
});

test("an unroutable 421 raises the typed error", async () => {
  const fetchFn = async (url) => {
    if (url.endsWith("/primary?process=p")) return response(404, {});
    return response(421, notPrimaryBody(""));
  };
  const client = new HarambeeClient("http://base", { fetch: fetchFn });
  await assert.rejects(
    () => client.submit({ process: "p", data: "set k=v", fee: 1 }),
    (err) => err instanceof NotPrimaryError && err.primaryId === "id1"
  );
});

test("mothersWho parses the {process, mothers} wrapper", async () => {
  const fetchFn = async () =>
    response(200, {
      process: "p",
      primary_id: "id1",
      mothers: [{ address: "n1", url: "http://n1", is_primary: true }],
    });
  const client = new HarambeeClient("http://base", { fetch: fetchFn });
  const mothers = await client.mothersWho("p");
  assert.equal(mothers.length, 1);
  assert.equal(mothers[0].url, "http://n1");
});

test("submitWithRetry never submits a second time", async () => {
  const posts = [];
  const fetchFn = async (url, init) => {
    if (url.endsWith("/primary?process=p")) {
      return response(200, {
        primary_url: "http://base",
        isSelf: true,
      });
    }
    if (url.includes("/api/v1/submit")) {
      posts.push(url);
      return response(200, { msg_id: "cc" });
    }
    return response(200, { committed: false });
  };
  const client = new HarambeeClient("http://base", { fetch: fetchFn });
  const out = await submitWithRetry(client, { process: "p", data: "set k=v", fee: 1 }, {
    timeoutMs: 60,
    pollIntervalMs: 10,
  });
  assert.equal(out.id, "cc");
  assert.equal(out.committed, false);
  assert.equal(posts.length, 1);
});

test("readKey verifies the proof and forwards read headers", async () => {
  const { proof, root } = singleLeaf("greeting", "hello");
  let headers;
  const fetchFn = async (url, init) => {
    assert.ok(url.includes("/api/v1/key?process=app&key=greeting"), url);
    headers = init.headers;
    return response(200, {
      key: "greeting",
      value: b64(Buffer.from("hello")),
      proof,
      root,
      height: 9,
    });
  };
  const client = new HarambeeClient("http://base", { fetch: fetchFn });
  const out = await client.readKey("app", "greeting", {
    wallet: "wallet",
    readPass: "pass",
  });
  assert.equal(new TextDecoder().decode(out.value), "hello");
  assert.equal(out.present, true);
  assert.equal(out.height, 9);
  assert.equal(headers["X-HB-Wallet"], "wallet");
  assert.equal(headers["X-HB-ReadPass"], "pass");
});

test("readKey rejects a value that does not match the proof", async () => {
  const { proof, root } = singleLeaf("greeting", "hello");
  const fetchFn = async () =>
    response(200, {
      key: "greeting",
      value: b64(Buffer.from("forged")),
      proof,
      root,
      height: 9,
    });
  const client = new HarambeeClient("http://base", { fetch: fetchFn });
  await assert.rejects(() => client.readKey("app", "greeting"), /does not match the proof/);
});

test("readKey rejects a proof that does not reconstruct the root", async () => {
  const { proof } = singleLeaf("greeting", "hello");
  const wrongRoot = arr(Buffer.alloc(32, 7));
  const fetchFn = async () =>
    response(200, {
      key: "greeting",
      value: b64(Buffer.from("hello")),
      proof,
      root: wrongRoot,
      height: 9,
    });
  const client = new HarambeeClient("http://base", { fetch: fetchFn });
  await assert.rejects(() => client.readKey("app", "greeting"), /failed verification/);
});

test("verifyProof accepts a valid witness and rejects tampering", async () => {
  const { proof, root } = singleLeaf("greeting", "hello");
  assert.equal(await verifyProof(proof, root), true);
  const forged = { ...proof, Value: b64(Buffer.from("tampered")) };
  assert.equal(await verifyProof(forged, root), false);
});

test("registry decodes entries and mother sets", async () => {
  const fetchFn = async (url) => {
    assert.ok(url.endsWith("/registry"), url);
    return response(200, {
      anchor: arr(Buffer.alloc(32, 1)),
      registry_root: arr(Buffer.alloc(32, 2)),
      entries: [{ id: "app", module: "kv", mothers: ["m1", "m2"], primary: "m1" }],
    });
  };
  const client = new HarambeeClient("http://base", { fetch: fetchFn });
  const reg = await client.registry();
  assert.equal(reg.entries[0].id, "app");
  assert.deepEqual(reg.entries[0].mothers, ["m1", "m2"]);
});
