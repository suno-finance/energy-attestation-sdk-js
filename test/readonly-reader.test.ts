import { AbiCoder, FetchRequest, JsonRpcProvider, VoidSigner, ZeroAddress } from "ethers";
import { describe, expect, it } from "vitest";
import { EnergySDK, Network } from "../src/index.js";

/** A JsonRpcProvider over a stubbed transport: answers eth_chainId and every eth_call with `result`. */
function stubProvider(
  result: unknown,
  calls: string[],
  extra: Record<string, unknown> = {},
): JsonRpcProvider {
  const req = new FetchRequest("http://rpc.invalid");
  req.retryFunc = async () => false;
  req.getUrlFunc = async (r) => {
    const payload = JSON.parse(Buffer.from(r.body as Uint8Array).toString()) as {
      id: number;
      method: string;
    };
    calls.push(payload.method);
    const value = payload.method === "eth_chainId" ? "0x13882" : (extra[payload.method] ?? result);
    return {
      statusCode: 200,
      statusMessage: "OK",
      headers: { "content-type": "application/json" },
      body: Buffer.from(
        JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: value }),
      ) as unknown as Uint8Array,
    };
  };
  return new JsonRpcProvider(req, 80002, { staticNetwork: true, batchMaxCount: 1 });
}

describe("read-only EnergySDK (documented recipe)", () => {
  it("fromSigner with a VoidSigner reads on-chain state without any key", async () => {
    const calls: string[] = [];
    const provider = stubProvider(AbiCoder.defaultAbiCoder().encode(["bool"], [true]), calls);
    const sdk = await EnergySDK.fromSigner({
      signer: new VoidSigner(ZeroAddress, provider),
      network: Network.AMOY,
    });
    expect(await sdk.read.isWatcherSuspended(1n)).toBe(true);
    expect(calls).toContain("eth_call");
    provider.destroy();
  });

  it("a VoidSigner cannot send transactions: it fails with its own UNSUPPORTED_OPERATION", async () => {
    // Everything the SDK needs BEFORE signing is answered, so the failure below can only come
    // from the signer itself.
    const calls: string[] = [];
    const provider = stubProvider("0x", calls, {
      eth_getBlockByNumber: {
        baseFeePerGas: "0x3b9aca00",
        number: "0x1",
        hash: "0x" + "00".repeat(32),
      },
      eth_gasPrice: "0x3b9aca00",
      eth_maxPriorityFeePerGas: "0x3b9aca00",
      eth_estimateGas: "0x5208",
      eth_getTransactionCount: "0x0",
    });
    const sdk = await EnergySDK.fromSigner({
      signer: new VoidSigner(ZeroAddress, provider),
      network: Network.AMOY,
    });
    const error = await sdk.watchers.createWatcher("x").catch((e: unknown) => e);
    const cause = (error as { originalError?: unknown }).originalError ?? error;
    expect(cause).toMatchObject({ code: "UNSUPPORTED_OPERATION" });
    expect(String((cause as Error).message)).toMatch(/VoidSigner/);
    expect(calls).toContain("eth_estimateGas"); // it got past fee and gas estimation
    provider.destroy();
  });
});
