import assert from "node:assert/strict";
import test from "node:test";

import { createBffClientAddressResolver } from "../apps/api/src/transport/rest/bff-client-address.ts";
import {
  createWebClientAddressBridge,
  upstreamClientAddressHeaders,
} from "../packages/web-http/src/client-address.node.ts";
import {
  generateAuthSecret,
  generateClientAddressSecret,
  parseSetupArguments,
} from "./setup-local.ts";
import { buildLocalEnvFile } from "./lib/local-dev-config.ts";

test("parseSetupArguments accepts default options", () => {
  const result = parseSetupArguments([]);
  assert.ok(result.args);
  assert.equal(result.args.postgres, false);
  assert.equal(result.args.force, false);
  assert.equal(result.args.print, false);
  assert.equal(result.args.migrate, false);
  assert.equal(result.args.all, false);
});

test("parseSetupArguments recognizes flag combinations and aliases", () => {
  const flags = parseSetupArguments(["--postgres", "-f", "--print", "-m"]);
  assert.ok(flags.args);
  assert.equal(flags.args.postgres, true);
  assert.equal(flags.args.force, true);
  assert.equal(flags.args.print, true);
  assert.equal(flags.args.migrate, true);
  assert.equal(flags.args.all, false);

  const allFlag = parseSetupArguments(["--all"]);
  assert.ok(allFlag.args);
  assert.equal(allFlag.args.all, true);
  assert.equal(allFlag.args.migrate, true);

  const aFlag = parseSetupArguments(["-a"]);
  assert.ok(aFlag.args);
  assert.equal(aFlag.args.all, true);
  assert.equal(aFlag.args.migrate, true);
});

test("parseSetupArguments rejects unknown options with descriptive error", () => {
  const result = parseSetupArguments(["--invalid-option"]);
  assert.equal(result.args, undefined);
  assert.match(result.error ?? "", /Unknown option "--invalid-option"/);
});

test("generateAuthSecret produces high-entropy base64url secrets with safe length", () => {
  const secret1 = generateAuthSecret();
  const secret2 = generateAuthSecret();
  assert.notEqual(secret1, secret2);
  assert.ok(secret1.length >= 64);
  assert.match(secret1, /^[A-Za-z0-9_-]+$/);
});

test("generateClientAddressSecret produces an independent key the bridge accepts", () => {
  const secret = generateClientAddressSecret();
  assert.notEqual(secret, generateClientAddressSecret());
  assert.ok(secret.length >= 64);
  assert.match(secret, /^[A-Za-z0-9_-]+$/);

  // The runtime accepts 32 to 512 non-whitespace ASCII characters; the key is
  // checked against the validators that actually run in the two processes,
  // not against a copy of their rule.
  const api = createBffClientAddressResolver({
    BFF_CLIENT_ADDRESS_SECRET: secret,
    TRUSTED_PROXY_HOPS: "0",
  });
  assert.equal(typeof api, "function");
  const web = createWebClientAddressBridge({
    BFF_CLIENT_ADDRESS_SECRET: secret,
  });
  assert.equal(web.enabled, true);
});

test("setup:local writes two different secrets into one file", () => {
  const jwtSecret = generateAuthSecret();
  const clientAddressSecret = generateClientAddressSecret();
  const generated = buildLocalEnvFile({
    jwtSecret,
    clientAddressSecret,
    provider: "sqlite",
  });
  // One file, two keys, two values: the session secret and the bridge key
  // are never the same string, so leaking one does not disclose the other.
  assert.match(generated, new RegExp(`^AUTH_JWT_SECRET=${jwtSecret}$`, "m"));
  assert.match(
    generated,
    new RegExp(`^BFF_CLIENT_ADDRESS_SECRET=${clientAddressSecret}$`, "m"),
  );
  assert.notEqual(jwtSecret, clientAddressSecret);
});

test("a key from setup:local lets the API verify a proof the Web signed", () => {
  const secret = generateClientAddressSecret();
  const target = "/api/v1/authors?locale=zh-CN&limit=5";
  const web = createWebClientAddressBridge({
    BFF_CLIENT_ADDRESS_SECRET: secret,
  });

  // The Web observes the browser's socket and signs the address it saw.
  let signed: Readonly<Record<string, string>> = {};
  web.run(
    {
      headers: {},
      socket: { remoteAddress: "203.0.113.7" },
    },
    () => {
      signed = upstreamClientAddressHeaders(
        `http://127.0.0.1:4000${target}`,
        "GET",
      );
    },
  );
  assert.ok(signed["x-nw-client-address"]);

  // The API resolves the request to the signed address, not to the socket it
  // received the request on — that is the whole point of the shared key.
  const resolveAddress = createBffClientAddressResolver({
    BFF_CLIENT_ADDRESS_SECRET: secret,
    TRUSTED_PROXY_HOPS: "0",
  });
  const resolved = resolveAddress({
    headers: { ...signed },
    socket: { remoteAddress: "127.0.0.1" },
    method: "GET",
    url: target,
  } as unknown as Parameters<typeof resolveAddress>[0]);
  assert.equal(resolved, "203.0.113.7");

  // A different key must not verify: the bridge is a shared secret, so a
  // mismatched one has to fall back to the socket rather than trust the claim.
  const other = createBffClientAddressResolver({
    BFF_CLIENT_ADDRESS_SECRET: generateClientAddressSecret(),
    TRUSTED_PROXY_HOPS: "0",
  });
  assert.equal(
    other({
      headers: { ...signed },
      socket: { remoteAddress: "127.0.0.1" },
      method: "GET",
      url: target,
    } as unknown as Parameters<typeof resolveAddress>[0]),
    "127.0.0.1",
  );
});
