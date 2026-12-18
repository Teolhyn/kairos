import { Address, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { checkSponsoredCall, type SponsorPolicy } from "../src/sponsor-policy.js";

const contractId = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const CORE = contractId();
const WALLET = contractId();
const WASM = "ab".repeat(32);
const policy: SponsorPolicy = { contracts: new Set([CORE]), walletWasmHash: WASM };

const invoke = (contract: string) =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: "write", args: [] }),
  );

const deploy = (wasmHash: string) =>
  xdr.HostFunction.hostFunctionTypeCreateContractV2(
    new xdr.CreateContractArgsV2({
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: new Address(Keypair.random().publicKey()).toScAddress(), salt: new Uint8Array(32) }),
      ),
      executable: xdr.ContractExecutable.contractExecutableWasm(wasmHash),
      constructorArgs: [],
    }),
  );

const entry = (credentials: xdr.SorobanCredentials, func: xdr.HostFunction) =>
  new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        (func as xdr.HostFunctionInvokeContract).invokeContract,
      ),
      subInvocations: [],
    }),
  });

const byWallet = (func: xdr.HostFunction) =>
  entry(
    xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: new Address(WALLET).toScAddress(),
        nonce: 1n,
        signatureExpirationLedger: 100,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    func,
  );

const body = (func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[] = []) => ({
  func: func.toXdr("base64"),
  auth: auth.map((a) => a.toXdr("base64")),
});

describe("sponsor policy", () => {
  it("accepts a wallet-signed call to a Kairos contract", () => {
    const func = invoke(CORE);
    expect(checkSponsoredCall(body(func, [byWallet(func)]), policy).caller).toBe(WALLET);
  });

  it("refuses other contracts", () => {
    const func = invoke(contractId());
    expect(() => checkSponsoredCall(body(func, [byWallet(func)]), policy)).toThrow(/not sponsored/);
  });

  it("refuses source-account authorization, which the sponsor's signature would grant", () => {
    const func = invoke(CORE);
    const asSource = entry(xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), func);
    expect(() => checkSponsoredCall(body(func, [byWallet(func), asSource]), policy)).toThrow(/own address/);
  });

  it("deploys only the configured wallet code", () => {
    expect(checkSponsoredCall(body(deploy(WASM)), policy).caller).toBe("deploy");
    expect(() => checkSponsoredCall(body(deploy("cd".repeat(32))), policy)).toThrow(/wallet deployments/);
    expect(() => checkSponsoredCall(body(deploy(WASM)), { ...policy, walletWasmHash: undefined })).toThrow(/wallet deployments/);
  });

  it("refuses malformed bodies", () => {
    expect(() => checkSponsoredCall(undefined, policy)).toThrow(/expected/);
    expect(() => checkSponsoredCall({ func: "AAAA", auth: [] }, policy)).toThrow(/invalid XDR/);
  });
});
