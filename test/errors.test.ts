import { describe, it, expect } from "vitest";
import {
  EnergySDKError,
  ConfigurationError,
  ContractRevertError,
  TransactionError,
  ContractErrorCode,
  SubgraphSuspensionFieldsMissingError,
  decodeContractError,
} from "../src/errors.js";
import { decodeRevertData } from "../src/revertData.js";
import { Interface } from "ethers";
import {
  registryInterface,
  resolverInterface,
  encodeRegistryError,
  encodeResolverError,
} from "./helpers/mocks.js";

describe("Error classes", () => {
  describe("EnergySDKError", () => {
    it("sets name and message", () => {
      const err = new EnergySDKError("test");
      expect(err.name).toBe("EnergySDKError");
      expect(err.message).toBe("test");
    });

    it("is an instance of Error", () => {
      expect(new EnergySDKError("test")).toBeInstanceOf(Error);
    });
  });

  describe("ConfigurationError", () => {
    it("sets name and message", () => {
      const err = new ConfigurationError("bad config");
      expect(err.name).toBe("ConfigurationError");
      expect(err.message).toBe("bad config");
    });

    it("is an instance of EnergySDKError", () => {
      expect(new ConfigurationError("test")).toBeInstanceOf(EnergySDKError);
    });
  });

  describe("ContractRevertError", () => {
    it("sets all properties", () => {
      const err = new ContractRevertError("TestError", { foo: "bar" }, "0xdeadbeef", "registry");
      expect(err.name).toBe("ContractRevertError");
      expect(err.errorName).toBe("TestError");
      expect(err.errorArgs).toEqual({ foo: "bar" });
      expect(err.rawData).toBe("0xdeadbeef");
      expect(err.source).toBe("registry");
    });

    it("formats message with error name and source", () => {
      const err = new ContractRevertError("Foo", {}, "0x", "resolver");
      expect(err.message).toBe("Contract reverted: Foo (source: resolver)");
    });

    it("is an instance of EnergySDKError", () => {
      expect(new ContractRevertError("X", {}, "0x", "unknown")).toBeInstanceOf(EnergySDKError);
    });
  });

  describe("TransactionError", () => {
    it("sets message and originalError", () => {
      const orig = new Error("rpc failed");
      const err = new TransactionError("tx failed", orig);
      expect(err.name).toBe("TransactionError");
      expect(err.message).toBe("tx failed");
      expect(err.originalError).toBe(orig);
    });

    it("is an instance of EnergySDKError", () => {
      expect(new TransactionError("test", null)).toBeInstanceOf(EnergySDKError);
    });
  });
});

describe("SubgraphSuspensionFieldsMissingError", () => {
  it("attaches the cause only when one is given", () => {
    const cause = new Error("Type `Watcher` has no field `suspended`");
    expect(new SubgraphSuspensionFieldsMissingError("missing", { cause }).cause).toBe(cause);
    const bare = new SubgraphSuspensionFieldsMissingError("missing");
    expect(bare.name).toBe("SubgraphSuspensionFieldsMissingError");
    expect("cause" in bare).toBe(false);
  });
});

describe("decodeContractError", () => {
  it("decodes a registry error (ProjectNotRegistered)", () => {
    const data = encodeRegistryError("ProjectNotRegistered", [42]);
    const result = decodeContractError({ data }, registryInterface, resolverInterface);
    expect(result).toBeInstanceOf(ContractRevertError);
    const err = result as ContractRevertError;
    expect(err.errorName).toBe("ProjectNotRegistered");
    expect(err.source).toBe("registry");
    expect(err.errorArgs.projectId).toBe("42");
  });

  it("decodes a registry error (NonSequentialAttestation)", () => {
    const data = encodeRegistryError("NonSequentialAttestation", [1, 100, 200]);
    const result = decodeContractError({ data }, registryInterface, resolverInterface);
    const err = result as ContractRevertError;
    expect(err.errorName).toBe("NonSequentialAttestation");
    expect(err.source).toBe("registry");
    expect(err.errorArgs.projectId).toBe("1");
    expect(err.errorArgs.expectedFrom).toBe("100");
    expect(err.errorArgs.actualFrom).toBe("200");
  });

  it("decodes a resolver error (UnauthorizedAttester)", () => {
    const data = encodeResolverError("UnauthorizedAttester", [
      "0x0000000000000000000000000000000000000001",
    ]);
    const result = decodeContractError({ data }, registryInterface, resolverInterface);
    const err = result as ContractRevertError;
    expect(err.errorName).toBe("UnauthorizedAttester");
    expect(err.source).toBe("resolver");
    expect(err.errorArgs.attester).toBe("0x0000000000000000000000000000000000000001");
  });

  it("decodes a resolver error with no args (InvalidMethod)", () => {
    const data = encodeResolverError("InvalidMethod", []);
    const result = decodeContractError({ data }, registryInterface, resolverInterface);
    const err = result as ContractRevertError;
    expect(err.errorName).toBe("InvalidMethod");
    expect(err.source).toBe("resolver");
    expect(err.errorArgs).toEqual({});
  });

  it("prioritizes registry over resolver when both could match", () => {
    // ProjectNotRegistered exists in both, but registry is tried first
    const data = encodeRegistryError("ProjectNotRegistered", [5]);
    const result = decodeContractError({ data }, registryInterface, resolverInterface);
    expect((result as ContractRevertError).source).toBe("registry");
  });

  it("returns unknown ContractRevertError for unrecognized data", () => {
    const result = decodeContractError(
      { data: "0xdeadbeef" },
      registryInterface,
      resolverInterface,
    );
    const err = result as ContractRevertError;
    expect(err.errorName).toBe("UnknownError");
    expect(err.source).toBe("unknown");
    expect(err.rawData).toBe("0xdeadbeef");
  });

  it("returns TransactionError when no data field", () => {
    const result = decodeContractError(
      { message: "nonce too low" },
      registryInterface,
      resolverInterface,
    );
    expect(result).toBeInstanceOf(TransactionError);
    expect(result.message).toBe("nonce too low");
  });

  it("returns TransactionError with default message when no data and no message", () => {
    const result = decodeContractError({}, registryInterface, resolverInterface);
    expect(result).toBeInstanceOf(TransactionError);
    expect(result.message).toBe("Transaction failed");
  });

  it("converts bigint args to string", () => {
    const data = encodeRegistryError("PeriodAlreadyAttested", [1, 1700000000, 1700003600]);
    const result = decodeContractError({ data }, registryInterface, resolverInterface);
    const err = result as ContractRevertError;
    // All uint64 args should be stringified
    expect(typeof err.errorArgs.projectId).toBe("string");
    expect(typeof err.errorArgs.fromTimestamp).toBe("string");
    expect(typeof err.errorArgs.toTimestamp).toBe("string");
  });
});

describe("ContractErrorCode", () => {
  it("all values are strings matching their key names", () => {
    for (const [key, value] of Object.entries(ContractErrorCode)) {
      expect(value).toBe(key);
    }
  });

  it("contains all known registry error names", () => {
    expect(ContractErrorCode.ProjectNotRegistered).toBe("ProjectNotRegistered");
    expect(ContractErrorCode.WatcherNotRegistered).toBe("WatcherNotRegistered");
    expect(ContractErrorCode.AttesterAlreadyAuthorized).toBe("AttesterAlreadyAuthorized");
    expect(ContractErrorCode.AttesterNotAuthorized).toBe("AttesterNotAuthorized");
    expect(ContractErrorCode.PeriodAlreadyAttested).toBe("PeriodAlreadyAttested");
    expect(ContractErrorCode.NonSequentialAttestation).toBe("NonSequentialAttestation");
    expect(ContractErrorCode.AttestationAlreadyReplaced).toBe("AttestationAlreadyReplaced");
    expect(ContractErrorCode.ReplacementPeriodMismatch).toBe("ReplacementPeriodMismatch");
    expect(ContractErrorCode.UnauthorizedWatcherOwner).toBe("UnauthorizedWatcherOwner");
    expect(ContractErrorCode.DirectRevocationBlocked).toBe("DirectRevocationBlocked");
  });

  it("contains all known resolver error names", () => {
    expect(ContractErrorCode.UnauthorizedAttester).toBe("UnauthorizedAttester");
    expect(ContractErrorCode.InvalidMethod).toBe("InvalidMethod");
    expect(ContractErrorCode.InvalidTimestamps).toBe("InvalidTimestamps");
    expect(ContractErrorCode.InvalidReadingCount).toBe("InvalidReadingCount");
    expect(ContractErrorCode.InvalidReadingsLength).toBe("InvalidReadingsLength");
    expect(ContractErrorCode.TimestampOverflow).toBe("TimestampOverflow");
    expect(ContractErrorCode.ReplacementProjectMismatch).toBe("ReplacementProjectMismatch");
  });

  it("can be used for safe error matching with ContractRevertError", () => {
    const data = encodeRegistryError("ProjectNotRegistered", [1]);
    const result = decodeContractError({ data }, registryInterface, resolverInterface);
    const err = result as ContractRevertError;
    expect(err.errorName).toBe(ContractErrorCode.ProjectNotRegistered);
  });
});

describe("decodeRevertData (raw revert data, e.g. from a Safe simulation)", () => {
  it("decodes a registry error with its arguments", () => {
    const data = registryInterface.encodeErrorResult("WatcherIsSuspended", [7n]);
    const err = decodeRevertData(data);
    expect(err).toBeInstanceOf(ContractRevertError);
    expect(err.errorName).toBe("WatcherIsSuspended");
    expect(err.errorArgs).toEqual({ watcherId: "7" });
    expect(err.source).toBe("registry");
    expect(err.rawData).toBe(data);
    expect(err.description).toMatch(/suspended/);
  });

  it("decodes a resolver-only error", () => {
    const data = resolverInterface.encodeErrorResult("InvalidMethod", []);
    const err = decodeRevertData(data);
    expect(err.errorName).toBe("InvalidMethod");
    expect(err.source).toBe("resolver");
  });

  it("returns UnknownError for an unknown selector", () => {
    const err = decodeRevertData("0xdeadbeef");
    expect(err.errorName).toBe("UnknownError");
    expect(err.source).toBe("unknown");
    expect(err.rawData).toBe("0xdeadbeef");
  });

  it("decodes the standard Error(string) revert reason", () => {
    const data = new Interface(["error Error(string message)"]).encodeErrorResult("Error", [
      "ERC20: insufficient allowance",
    ]);
    const err = decodeRevertData(data);
    expect(err.errorName).toBe("Error");
    expect(err.errorName).toBe(ContractErrorCode.Error);
    expect(err.errorArgs).toEqual({ message: "ERC20: insufficient allowance" });
    expect(err.source).toBe("unknown");
    expect(err.matchedSources).toEqual([]);
  });

  it("decodes Panic(uint256) with the code as a decimal string", () => {
    const data = new Interface(["error Panic(uint256 code)"]).encodeErrorResult("Panic", [0x11n]);
    const err = decodeRevertData(data);
    expect(err.errorName).toBe(ContractErrorCode.Panic);
    expect(err.errorArgs).toEqual({ code: "17" });
  });

  it("reports every ABI that contains the selector; source is the first", () => {
    const dual = decodeRevertData(
      registryInterface.encodeErrorResult("ProjectNotRegistered", [3n]),
    );
    expect(dual.source).toBe("registry");
    expect(dual.matchedSources).toEqual(["registry", "resolver"]);
    const resolverOnly = decodeRevertData(resolverInterface.encodeErrorResult("AccessDenied", []));
    expect(resolverOnly.source).toBe("resolver");
    expect(resolverOnly.matchedSources).toEqual(["resolver"]);
    const registryOnly = decodeRevertData(
      registryInterface.encodeErrorResult("WatcherIsSuspended", [1n]),
    );
    expect(registryOnly.matchedSources).toEqual(["registry"]);
  });

  it("pins the documented difference from the write path (decodeContractError)", () => {
    const shared = registryInterface.encodeErrorResult("ProjectNotRegistered", [3n]);
    const write = decodeContractError({ data: shared }, registryInterface, resolverInterface);
    const raw = decodeRevertData(shared);
    if (!(write instanceof ContractRevertError)) throw new Error("expected a ContractRevertError");
    expect(write.matchedSources).toEqual(["registry"]);
    expect(raw.matchedSources).toEqual(["registry", "resolver"]);

    const errorData = new Interface(["error Error(string message)"]).encodeErrorResult("Error", [
      "boom",
    ]);
    const writeStd = decodeContractError({ data: errorData }, registryInterface, resolverInterface);
    expect(writeStd).toBeInstanceOf(ContractRevertError);
    expect((writeStd as ContractRevertError).errorName).toBe("UnknownError");
    expect(decodeRevertData(errorData).errorName).toBe("Error");
  });

  it("keeps non-bigint arguments (addresses) as they are", () => {
    const owner = "0x0000000000000000000000000000000000000001";
    const err = decodeRevertData(
      registryInterface.encodeErrorResult("OwnableUnauthorizedAccount", [owner]),
    );
    expect(err.errorArgs).toEqual({ account: owner });
  });

  it("returns UnknownError when a known selector has truncated arguments", () => {
    const selector = registryInterface.encodeErrorResult("WatcherIsSuspended", [7n]).slice(0, 10);
    const err = decodeRevertData(selector);
    expect(err.errorName).toBe("UnknownError");
    expect(err.rawData).toBe(selector);
  });

  it("returns UnknownError when Error(string) / Panic(uint256) bodies are malformed", () => {
    for (const selector of ["0x08c379a0", "0x4e487b71"]) {
      const err = decodeRevertData(`${selector}00`);
      expect(err.errorName).toBe("UnknownError");
      expect(err.source).toBe("unknown");
      expect(err.rawData).toBe(`${selector}00`);
    }
  });

  it.each(["0x", "", "0x12", "nothex", "0xzzzzzzzz", "0xdeadbeef0", "0xdeadbee"])(
    "throws TypeError for %j",
    (bad) => {
      expect(() => decodeRevertData(bad)).toThrow(TypeError);
    },
  );
});

describe("EAS AccessDenied on a revoke by another wallet", () => {
  it("decodes as AccessDenied from the resolver ABI (same selector as EAS), not UnknownError", () => {
    const err = decodeContractError(
      { data: encodeResolverError("AccessDenied", []) },
      registryInterface,
      resolverInterface,
    );
    expect(err).toBeInstanceOf(ContractRevertError);
    expect((err as ContractRevertError).errorName).toBe("AccessDenied");
    expect((err as ContractRevertError).source).toBe("resolver");
  });
});
