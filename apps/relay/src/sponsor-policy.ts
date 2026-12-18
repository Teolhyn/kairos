/**
 * What the fee sponsor agrees to send. The sponsor is the transaction's source:
 * its signature pays the fee and must authorize nothing else. So it takes a
 * bare contract call, a host function and its authorizations (the payload a
 * smart-account relayer receives), and accepts it only if it is
 *
 * - a call to a Kairos contract whose authorizations all carry their own
 *   address credentials (source-account credentials would be the sponsor's), or
 * - the deployment of a passkey wallet from the configured wallet code.
 */
import { Address, xdr } from "@stellar/stellar-sdk";

export interface SponsorPolicy {
  /** Contracts the sponsor pays to call. */
  contracts: ReadonlySet<string>;
  /** Wallet code (hex hash) the sponsor pays to deploy. */
  walletWasmHash?: string;
}

export interface CheckedCall {
  func: xdr.HostFunction;
  auth: xdr.SorobanAuthorizationEntry[];
  /** Who the call is for, for rate limiting: the first authorizing address, or "deploy". */
  caller: string;
}

export class SponsorError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 429 | 503 = 400,
  ) {
    super(message);
  }
}

export function checkSponsoredCall(body: unknown, policy: SponsorPolicy): CheckedCall {
  const { func, auth } = parse(body);
  if (auth.some((e) => e.credentials.type === "sorobanCredentialsSourceAccount")) {
    throw new SponsorError("every authorization must be signed by its own address");
  }
  switch (func.type) {
    case "hostFunctionTypeInvokeContract": {
      const contract = Address.fromScAddress(func.invokeContract.contractAddress).toString();
      if (!policy.contracts.has(contract)) throw new SponsorError(`calls to ${contract} are not sponsored`);
      return { func, auth, caller: firstAuthorizer(auth) ?? contract };
    }
    case "hostFunctionTypeCreateContractV2": {
      const exe = func.createContractV2.executable;
      const isWallet =
        !!policy.walletWasmHash && exe.type === "contractExecutableWasm" && exe.wasmHash.toXdr("hex") === policy.walletWasmHash;
      if (!isWallet) throw new SponsorError("only passkey wallet deployments are sponsored");
      return { func, auth, caller: "deploy" };
    }
    default:
      throw new SponsorError("expected a contract call");
  }
}

function parse(body: unknown): { func: xdr.HostFunction; auth: xdr.SorobanAuthorizationEntry[] } {
  const { func, auth } = (body ?? {}) as { func?: unknown; auth?: unknown };
  if (typeof func !== "string" || !Array.isArray(auth) || auth.some((a) => typeof a !== "string")) {
    throw new SponsorError("expected { func, auth } as base64 XDR");
  }
  try {
    return {
      func: xdr.HostFunction.fromXdr(func, "base64"),
      auth: (auth as string[]).map((a) => xdr.SorobanAuthorizationEntry.fromXdr(a, "base64")),
    };
  } catch {
    throw new SponsorError("invalid XDR");
  }
}

function firstAuthorizer(auth: xdr.SorobanAuthorizationEntry[]): string | undefined {
  const c = auth[0]?.credentials;
  switch (c?.type) {
    case "sorobanCredentialsAddress":
      return Address.fromScAddress(c.address.address).toString();
    case "sorobanCredentialsAddressV2":
      return Address.fromScAddress(c.addressV2.address).toString();
    case "sorobanCredentialsAddressWithDelegates":
      return Address.fromScAddress(c.addressWithDelegates.addressCredentials.address).toString();
    default:
      return undefined;
  }
}
