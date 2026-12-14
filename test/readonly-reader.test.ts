import { AbiCoder, FetchRequest, JsonRpcProvider, VoidSigner, ZeroAddress } from "ethers";
import { describe, expect, it } from "vitest";
import { EnergySDK, Network } from "../src/index.js";

/** A JsonRpcProvider over a stubbed transport: answers eth_chainId and every eth_call with `result`. */
function stubProvider(result: string, calls: string[]): JsonRpcProvider {
  const req = new FetchRequest("http://rpc.invalid");
  req.retryFunc = async () => false;
  req.getUrlFunc = async (r) => {
    const payload = JSON.parse(Buffer.from(r.body as Uint8Array).toString()) as {
      id: number;
      method: string;
    };
    calls.push(payload.method);
    const value = payload.method === "eth_chainId" ? "0x13882" : result;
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

  it("a VoidSigner cannot send transactions (no key)", async () => {
    const provider = stubProvider("0x", []);
    const sdk = await EnergySDK.fromSigner({
      signer: new VoidSigner(ZeroAddress, provider),
      network: Network.AMOY,
    });
    await expect(sdk.watchers.createWatcher("x")).rejects.toThrow();
    provider.destroy();
  });
});
