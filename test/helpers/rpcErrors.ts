import { Contract, FetchRequest, JsonRpcProvider } from "ethers";

export interface RpcCase {
  status: number;
  body: unknown;
}

/**
 * Drives a REAL ethers JsonRpcProvider + Contract against a stubbed transport and returns the
 * error ethers throws for an `eth_call` answered with `answer`. Fixtures are therefore the exact
 * shapes ethers v6 produces (shortMessage "missing revert data", reason null, ...).
 */
export async function realEthersCallError(answer: RpcCase): Promise<unknown> {
  const req = new FetchRequest("http://rpc.invalid");
  req.retryFunc = async () => false;
  req.getUrlFunc = async (r) => {
    const payload = JSON.parse(Buffer.from(r.body as Uint8Array).toString()) as {
      id: number;
      method: string;
    };
    const chain = payload.method === "eth_chainId";
    const body = chain
      ? { jsonrpc: "2.0", id: payload.id, result: "0x89" }
      : { jsonrpc: "2.0", id: payload.id, ...(answer.body as object) };
    return {
      statusCode: chain ? 200 : answer.status,
      statusMessage: chain ? "OK" : "X",
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify(body)) as unknown as Uint8Array,
    };
  };
  const provider = new JsonRpcProvider(req, 137, { staticNetwork: true, batchMaxCount: 1 });
  const contract = new Contract(
    "0x" + "11".repeat(20),
    ["function isWatcherSuspended(uint64) view returns (bool)"],
    provider,
  );
  try {
    await contract.getFunction("isWatcherSuspended")(1);
    throw new Error("call unexpectedly resolved");
  } catch (e) {
    return e;
  } finally {
    provider.destroy();
  }
}

const rpcError = (code: number, message: string, data?: unknown): RpcCase => ({
  status: 200,
  body: { error: { code, message, ...(data === undefined ? {} : { data }) } },
});

/** Answers a v1 proxy gives for a missing function (real revert, no data). */
export const V1_ANSWERS: Record<string, RpcCase> = {
  "geth: execution reverted": rpcError(-32000, "execution reverted"),
  "anvil: data 0x": rpcError(3, "execution reverted", "0x"),
  "hardhat: selector not recognized": rpcError(
    -32603,
    "Error: Transaction reverted: function selector was not recognized and there's no fallback function",
    { message: "Error: Transaction reverted: function selector was not recognized", data: "0x" },
  ),
};

/** Answers that are NOT a revert and must never be read as "v1". */
export const NOT_V1_ANSWERS: Record<string, RpcCase> = {
  "rpc -32005 rate limit": rpcError(-32005, "rate limit exceeded"),
  "alchemy 429 json": rpcError(429, "Your app has exceeded its compute units per second capacity."),
  "request timed out": rpcError(-32000, "request timed out"),
  "internal error": rpcError(-32603, "internal error"),
  "missing trie node": rpcError(-32000, "missing trie node abc (path )"),
  "revert-worded pruned state": rpcError(
    -32000,
    "execution reverted: missing trie node abc (path )",
  ),
  "header not found": rpcError(-32000, "header not found"),
  "nethermind VM execution error (accepted trade-off)": rpcError(
    -32015,
    "VM execution error.",
    "revert",
  ),
  "http 429": { status: 429, body: { error: { code: 429, message: "Too Many Requests" } } },
  "http 503": { status: 503, body: {} },
};
