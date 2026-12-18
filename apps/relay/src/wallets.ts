/**
 * Wallet lookup for smart-account-kit. When a passkey has no record in the
 * browser (another device, another browser, cleared storage), the kit asks an
 * indexer which wallet the passkey created, and in which transaction, and then
 * checks that transaction on-chain itself. The public indexer does not always
 * have the creation transaction, so the relay answers for the wallets Kairos
 * creates, in the indexer's schema-2 format (`GET /wallets/api/lookup/:id`).
 *
 * The kit derives a wallet's address from its passkey and a shared deployer,
 * so each passkey has exactly one candidate. Its creation transaction is
 * recorded when the sponsor submits it; for wallets created before that, it
 * is the transaction of the wallet's first event, which RPC keeps for about a
 * week. Nothing here is trusted: the kit verifies the transaction, the code
 * and the passkey before it connects.
 */
import { Address, Keypair, StrKey, hash, xdr } from "@stellar/stellar-sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deployment, server } from "./env.js";

const DIR = resolve(import.meta.dirname, "../data");
const FILE = resolve(DIR, `wallets-${deployment.network}.json`);

/** smart-account-kit's default deployer, derived from its fixed public seed. */
const DEPLOYER = Keypair.fromRawEd25519Seed(hash(Buffer.from("openzeppelin-smart-account-kit"))).publicKey();

interface Birth {
  hash: string;
  ledger: number;
}

const births: Record<string, Birth> = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};

/** Remembers the transaction that created a wallet. */
export function recordBirth(contractId: string, birth: Birth) {
  births[contractId] = birth;
  mkdirSync(DIR, { recursive: true });
  writeFileSync(FILE, JSON.stringify(births));
}

/** The wallet address the kit derives for a passkey. */
function walletOf(credentialId: Buffer): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(deployment.networkPassphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: Address.fromString(DEPLOYER).toScAddress(), salt: hash(credentialId) }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
}

/** The wallet's current code, or undefined when no wallet exists. */
async function codeOf(contractId: string): Promise<string | undefined> {
  const entry = await server.getContractData(contractId, xdr.ScVal.scvLedgerKeyContractInstance()).catch(() => undefined);
  const val = entry?.val.type === "contractData" ? entry.val.contractData.val : undefined;
  if (val?.type !== "scvContractInstance") return undefined;
  const exe = val.instance.executable;
  return exe.type === "contractExecutableWasm" ? exe.wasmHash.toXdr("hex") : undefined;
}

/**
 * The wallet's constructor emits events, so its first event is in its creation
 * transaction. RPC scans a limited ledger range per request: page from the
 * oldest ledger it keeps (about a week: 13 pages on testnet).
 */
async function firstEvent(contractId: string): Promise<Birth | undefined> {
  const filters = [{ type: "contract" as const, contractIds: [contractId] }];
  let page = await server.getEvents({ startLedger: (await server.getHealth()).oldestLedger, filters, limit: 1 });
  for (let i = 0; !page.events.length && i < 30; i++) page = await server.getEvents({ cursor: page.cursor, filters, limit: 1 });
  const [first] = page.events;
  return first && { hash: first.txHash, ledger: first.ledger };
}

export async function lookup(credentialHex: string) {
  const head = { schema: 2, credentialId: credentialHex, indexed_through_ledger: (await server.getLatestLedger()).sequence };
  const contractId = walletOf(Buffer.from(credentialHex, "hex"));
  const code = await codeOf(contractId);
  if (!code) return { ...head, complete: true, count: 0, contracts: [] };

  const birth = births[contractId] ?? (await firstEvent(contractId));
  if (birth && !births[contractId]) recordBirth(contractId, birth);
  const wallet = {
    contract_id: contractId,
    current_wasm_hash: code,
    derived_address: true,
    collision: false,
    ...(birth
      ? {
          // Kairos sponsors only this code's deployments; the kit checks it against the transaction.
          birth_wasm_hash: deployment.passkey?.walletWasmHash ?? code,
          creation_transaction_hash: birth.hash,
          creation_ledger: birth.ledger,
          incomplete: false,
        }
      : { incomplete: true, incompleteReasons: ["missing_birth"] }),
  };
  return { ...head, complete: Boolean(birth), count: 1, contracts: [wallet] };
}
