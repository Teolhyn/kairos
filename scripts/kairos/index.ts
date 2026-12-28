/**
 * Guided setup: `pnpm kairos`.
 *
 *   pnpm kairos                  ask what to set up, then do it
 *   pnpm kairos --goal venue     skip the first question (explore, venue, keys or maker)
 *   pnpm kairos --yes            take every default and ask nothing
 *   pnpm kairos --dry-run        ask, then show what would happen without doing it
 *   pnpm kairos --no-motion      no animation
 *
 * It only drives what the other scripts already do (`pnpm setup:testnet`,
 * `pnpm dev`, `pnpm dev:all`, `pnpm maker`), so each of them still works on its own.
 */
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, createWriteStream, existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { backup, readEnv, updateEnv } from "./env-file.js";
import * as ui from "./ui.js";

const ROOT = resolve(import.meta.dirname, "../..");
const ENV = resolve(ROOT, ".env");
const WEB_ENV = resolve(ROOT, "apps/web/.env.local");
const KEYS_DIR = resolve(ROOT, ".stellar-keys");
const LOG = resolve(ROOT, "kairos-setup.log");
const MAKER_CONFIG = resolve(ROOT, "maker.config.json");
const MAKER_KEY = resolve(ROOT, ".kairos-maker-key");
const DEPLOYMENT = resolve(ROOT, "deployments/testnet.json");
const HOSTED_RELAY = "https://kairos.hynnaconsulting.fi/api";
const DEFAULT_PORT = "8790";

const GOALS = ["explore", "venue", "keys", "maker"] as const;
type Goal = (typeof GOALS)[number];

interface Deployment {
  relayUrl: string;
  underlyings: string[];
  contracts: { core: string };
  vaults: { id: string }[];
  accounts: Record<string, string>;
}

/** Every secret in .env, with the name setup-testnet gives its key. */
interface Role {
  env: string;
  key: string;
  what: string;
  /** Its entry in the deployment's `accounts`, which the key must match. */
  account?: string;
  /** The relay does not start without it. */
  required?: boolean;
}
const ROLES: Role[] = [
  { env: "ADMIN_SECRET", key: "kairos-admin", account: "admin", what: "Owns the contracts and can upgrade them." },
  { env: "ISSUER_SECRET", key: "kairos-issuer", account: "issuer", required: true, what: "Mints the test assets, and runs the faucet." },
  { env: "KEEPER_SECRET", key: "kairos-keeper", account: "keeper", required: true, what: "Lists new series and settles expired ones." },
  { env: "MAKER_SECRET", key: "kairos-maker", account: "maker", required: true, what: "Quotes the order book and answers RFQs." },
  ...[2, 3, 4, 5].map((n) => ({
    env: `MAKER${n}_SECRET`,
    key: `kairos-maker-${n}`,
    what: "One more account for book quotes: the book caps open orders per account.",
  })),
  { env: "SPONSOR_SECRET", key: "kairos-sponsor", account: "sponsor", what: "Pays the fees of passkey wallets. Without it, sponsoring is off." },
  { env: "ALICE_SECRET", key: "kairos-alice", what: "The demo trader that pnpm e2e:testnet uses." },
];

class SetupError extends Error {}

// --- options ----------------------------------------------------------------

const HELP = `Usage: pnpm kairos [options]

  --goal <goal>   ${GOALS.join(", ")}
  -y, --yes       take every default and ask nothing (goal: explore, unless given)
  --dry-run       show what would happen without doing it
  --no-motion     no animation
  -h, --help      this text`;

function options() {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2).filter((a) => a !== "--"),
      options: {
        goal: { type: "string" },
        yes: { type: "boolean", short: "y", default: false },
        "dry-run": { type: "boolean", default: false },
        "no-motion": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    if (values.goal && !GOALS.includes(values.goal as Goal)) throw new Error(`unknown goal "${values.goal}"`);
    return values;
  } catch (e) {
    console.error(`${(e as Error).message}\n\n${HELP}`);
    process.exit(1);
  }
}
const opts = options();
const dry = opts["dry-run"];
if (opts.help) {
  console.log(HELP);
  process.exit(0);
}
if (!ui.interactive && !opts.yes) {
  console.error(`pnpm kairos asks questions, so it needs a terminal. Pass --yes to take the defaults.\n\n${HELP}`);
  process.exit(1);
}
if (opts["no-motion"]) ui.disableMotion();

// With --yes every question answers itself with its default.
const select: typeof ui.select = async (q) => (opts.yes ? (q.initial ?? q.options[0].value) : ui.select(q));
const multiselect: typeof ui.multiselect = async (q) => (opts.yes ? q.initial : ui.multiselect(q));
const text: typeof ui.text = async (q) => (opts.yes ? (q.initial ?? "") : ui.text(q));
const confirm: typeof ui.confirm = async (q) => (opts.yes ? (q.initial ?? true) : ui.confirm(q));

// --- helpers ------------------------------------------------------------------

const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
const rel = (p: string) => relative(ROOT, p);
const deployment = () => JSON.parse(readFileSync(DEPLOYMENT, "utf8")) as Deployment;

function capture(cmd: string, args: string[]): string | undefined {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

/** Runs a long command behind a spinner. Its whole output goes to the log. */
async function step(title: string, done: string, cmd: string, args: string[], env: Record<string, string> = {}) {
  if (dry) return ui.line(ui.dim(`would run: ${[...Object.entries(env).map(([k, v]) => `${k}=${v}`), cmd, ...args].join(" ")}`));
  const spin = ui.spinner(title);
  const log = createWriteStream(LOG, { flags: "a", mode: 0o600 });
  log.write(`\n$ ${cmd} ${args.join(" ")}\n`);
  const tail: string[] = [];
  const code = await new Promise<number | null>((done, fail) => {
    const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let phase = "";
    for (const stream of [child.stdout, child.stderr]) {
      let rest = "";
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        log.write(chunk);
        const lines = (rest + chunk).split("\n");
        rest = lines.pop() ?? "";
        for (const l of lines.filter((l) => l.trim())) {
          tail.push(l);
          if (tail.length > 60) tail.shift();
          // setup-testnet announces its phases as "3/8 oracle".
          if (/^\d\/\d /.test(l)) phase = l;
          spin.update(phase && l !== phase ? `${phase} · ${l.trim()}` : l);
        }
      });
    }
    child.on("error", fail).on("close", done);
  }).finally(() => log.end());
  if (code === 0) return spin.succeed(done);
  spin.fail();
  // A failed child of setup-testnet arrives as a printed Error object: dig out its message.
  const errors = tail.map((l) => l.replace(/^\s*["'`]|\\n["'`]?\s*\+?\s*$/g, "").trim()).filter((l) => /error:/i.test(l));
  for (const l of errors.length ? [...new Set(errors)].slice(-3) : tail.slice(-12)) ui.line(ui.dim(l));
  throw new SetupError(`That step failed. The whole output is in ${rel(LOG)}. Once it is fixed, run me again: the keys are kept.`);
}

/** Hands the terminal over to a long-running command. */
async function handOver(args: string[], env: Record<string, string> = {}) {
  ui.line();
  handedOver = true;
  const child = spawn("pnpm", args, { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...env } });
  await new Promise<void>((done, fail) => {
    child.on("error", fail).on("close", (code) => {
      process.exitCode = code ?? 0;
      done();
    });
  });
}
// Ctrl-C reaches the child too. Once it owns the terminal, let it clean up first.
let handedOver = false;
process.on("SIGINT", () => {
  if (handedOver) return;
  process.exit(130);
});

const isSecret = (v: string) => (StrKey.isValidEd25519SecretSeed(v) ? undefined : "that is not a Stellar secret key (S…, 56 characters)");
const publicKey = (secret: string) => Keypair.fromSecret(secret).publicKey();
const isUrl = (v: string) => (/^https?:\/\//.test(v) && URL.canParse(v) ? undefined : "enter a http(s) URL");
const isPort = (v: string) => (/^\d+$/.test(v) && Number(v) > 0 && Number(v) < 65_536 ? undefined : "enter a port between 1 and 65535");
const isPositive = (v: string) => (Number(v) > 0 && Number.isFinite(Number(v)) ? undefined : "enter a number above 0");

async function proceed(plan: string[]): Promise<void> {
  ui.note("plan", dry ? "This is what I would do" : "This is what I will do");
  for (const p of plan) ui.mark(ui.blue("•"), p);
  if (!dry && !(await confirm({ label: "go", message: "Shall we?", yes: "Yes, go", no: "No, change nothing" }))) throw new ui.Cancelled();
}

async function start(message: string, args: string[], url: string | undefined, env: Record<string, string> = {}) {
  const command = [...Object.entries(env).map(([k, v]) => `${k}=${v}`), "pnpm", ...args].join(" ");
  if (dry) return ui.say("That was a dry run, so nothing changed. Run me again without --dry-run when the moment is right.");
  const now = !opts.yes && (await confirm({ label: "start", message }));
  ui.note("next", now ? "Starting. Press Ctrl-C to stop" : "When you are ready, run");
  if (!now) ui.line(ui.blue(command));
  if (url) ui.line(ui.dim(`${now ? "Open" : "and open"} ${url}`));
  await ui.say(now ? "Seize the moment!" : "Everything is in place. Good luck out there!", "happy");
  if (now) await handOver(args, env);
}

// --- .env settings ------------------------------------------------------------

/** The settings in .env that are not secrets. `undefined` leaves a default in charge. */
async function settings(): Promise<Record<string, string | undefined>> {
  const now = readEnv(ENV);
  const kept = { PORT: now.PORT, BIND: now.BIND, DISABLE: now.DISABLE, DOMAIN: now.DOMAIN };
  const set = Object.entries(kept).filter(([, v]) => v);
  const customize = await confirm({
    label: "relay",
    message: "Relay settings: are the defaults fine?",
    detail: set.length
      ? `From your .env: ${set.map(([k, v]) => `${k}=${v}`).join(", ")}.`
      : `Port ${DEFAULT_PORT}, with the keeper and the market maker running.`,
    yes: set.length ? "Yes, keep these" : "Yes, use the defaults",
    no: "No, let me choose",
  }).then((fine) => !fine);
  if (!customize) return kept;

  const port = await text({ label: "port", message: "Which port should the relay use?", initial: now.PORT ?? DEFAULT_PORT, validate: isPort });
  const local = await confirm({
    label: "bind",
    message: "Who can reach the relay?",
    initial: now.BIND === "127.0.0.1",
    yes: "Only this computer (127.0.0.1)",
    no: "Any device on the network",
  });
  const off = new Set((now.DISABLE ?? "").split(","));
  const jobs = ["keeper", "maker"];
  const run = await multiselect({
    label: "jobs",
    message: "Which jobs should the relay run?",
    options: [
      { value: "keeper", label: "Keeper", hint: "lists series and settles them" },
      { value: "maker", label: "Market maker", hint: "quotes the order book" },
    ],
    initial: jobs.filter((j) => !off.has(j)),
  });
  const domain = await text({
    label: "domain",
    message: "Will you deploy to your own server? Enter its domain",
    detail: "Used by scripts/server/deploy.sh. Leave it empty to skip.",
    initial: now.DOMAIN,
    placeholder: now.DOMAIN ?? "options.example.com",
    validate: (v) => (!v || /^[a-z\d-]+(\.[a-z\d-]+)+$/i.test(v) ? undefined : "enter a bare domain, without https://"),
  });
  return {
    PORT: port === DEFAULT_PORT ? undefined : port,
    BIND: local ? "127.0.0.1" : undefined,
    DISABLE: jobs.filter((j) => !run.includes(j)).join(",") || undefined,
    DOMAIN: domain || undefined,
  };
}

const localRelay = (port?: string) => `http://localhost:${port ?? DEFAULT_PORT}`;

/** Points the web app at `relay`, or back at the deployment's own when they are the same. */
function pointWebAt(relay: string) {
  updateEnv(WEB_ENV, { VITE_RELAY_URL: relay === deployment().relayUrl ? undefined : relay });
}

/** Asks for the secrets one by one. An empty answer leaves the role out of the result. */
async function askSecrets(empty: (r: Role) => string | undefined, check: (r: Role, secret: string) => string | undefined) {
  const given: Record<string, string> = {};
  for (const [i, r] of ROLES.entries()) {
    const fallback = empty(r);
    const secret = await text({
      label: `${i + 1}/${ROLES.length}`,
      message: r.env,
      detail: r.what,
      secret: true,
      placeholder: fallback ?? "S…",
      validate: (v) => {
        if (!v) return fallback === undefined ? "the relay needs this key" : undefined;
        const twin = Object.entries(given).find(([, s]) => s === v)?.[0];
        return isSecret(v) ?? (twin ? `already used for ${twin}: each role needs its own account` : check(r, v));
      },
    });
    if (secret) given[r.env] = secret;
  }
  return given;
}

// --- goals ----------------------------------------------------------------------

async function explore() {
  const relay = (
    await text({
      label: "relay",
      message: "Which relay should the app talk to?",
      detail: "It serves prices, quotes, the faucet and passkey wallets. The hosted one works out of the box.",
      initial: HOSTED_RELAY,
      validate: isUrl,
    })
  ).replace(/\/+$/, "");
  const spin = ui.spinner("Knocking on the relay's door");
  const vaults = await fetch(`${relay}/vaults`, { signal: AbortSignal.timeout(15_000) })
    .then(async (r) => (r.ok ? ((await r.json()) as { id: string }[]) : undefined))
    .catch(() => undefined);
  if (!vaults) {
    spin.fail("The relay does not answer");
    ui.warn("The app will open, but without prices until the relay is up.");
  } else {
    spin.succeed("The relay is up");
    const mine = new Set(deployment().vaults.map((v) => v.id));
    if (!vaults.some((v) => mine.has(v.id))) ui.warn(`It serves other contracts than ${rel(DEPLOYMENT)}, so trades will fail.`);
  }
  await proceed([`point the web app at ${relay} (${rel(WEB_ENV)})`]);
  if (!dry) {
    pointWebAt(relay);
    ui.ok("The web app is configured");
  }
  await start("Start the web app now?", ["--filter", "@kairos/web", "dev"], "http://localhost:5173");
}

/** Checks what deploying needs, and offers to add the wasm target. */
async function toolchain() {
  ui.note("tools", "Checking your tools");
  const missing: string[] = [];
  const cargo = capture("cargo", ["--version"]);
  if (cargo) ui.ok(cargo);
  else missing.push("Rust: https://rustup.rs");
  const stellar = capture("stellar", ["--version"])?.split("\n")[0];
  if (stellar) ui.ok(stellar);
  else missing.push(`stellar CLI: ${process.platform === "darwin" ? "brew install stellar-cli" : "cargo install --locked stellar-cli"}`);
  const hasTarget = () => {
    const sysroot = capture("rustc", ["--print", "sysroot"]);
    return Boolean(sysroot && existsSync(resolve(sysroot, "lib/rustlib/wasm32v1-none")));
  };
  const add = ["target", "add", "wasm32v1-none"];
  let target = cargo ? hasTarget() : false;
  if (cargo && !target && capture("rustup", ["--version"])) {
    ui.warn("Rust is missing the wasm32v1-none target");
    if (await confirm({ label: "rust", message: "Add it with rustup?" })) {
      await step("Adding the wasm target", "Added the wasm target", "rustup", add);
      target = dry || hasTarget();
    }
  }
  if (target) ui.ok("wasm32v1-none target");
  else missing.push(`the wasm target: rustup ${add.join(" ")}`);
  if (!missing.length) return;
  for (const m of missing) ui.bad(`Missing ${m}`);
  throw new SetupError("Install what is missing, then run me again.");
}

async function venue() {
  await toolchain();

  const had = ROLES.filter((r) => existsSync(resolve(KEYS_DIR, `identity/${r.key}.toml`)));
  type Source = "reuse" | "generate" | "own";
  const source = await select<Source>({
    label: "keys",
    message: "The venue runs on ten testnet accounts. Where do their keys come from?",
    initial: had.length ? "reuse" : "generate",
    options: [
      ...(had.length
        ? [{ value: "reuse" as const, label: "Use the keys I already have (recommended)", hint: `${had.length} in .stellar-keys. Missing ones are generated.` }]
        : []),
      {
        value: "generate",
        label: had.length ? "Generate new ones" : "Generate them for me (recommended)",
        hint: "Funded by friendbot, free of charge." + (had.length ? " Your current keys are backed up." : ""),
      },
      { value: "own", label: "Enter my own", hint: "One by one. Leave any of them empty to have it generated." },
    ],
  });
  const given =
    source === "own"
      ? await askSecrets(
          (r) => (had.includes(r) ? "empty: use the one in .stellar-keys" : "empty: generate one"),
          () => undefined,
        )
      : {};

  const oracle = await select({
    label: "oracle",
    message: "Where do prices come from?",
    initial: "reflector",
    options: [
      { value: "reflector", label: "Reflector (recommended)", hint: "Live market prices. Falls back to the mock if the feed is stale." },
      { value: "mock", label: "Mock oracle", hint: "Your own contract. The keeper pushes the prices." },
    ],
  });
  const env = await settings();
  const relay = localRelay(env.PORT);

  const keysPlan = { reuse: "reuse your keys", generate: "generate ten keys", own: `use your ${Object.keys(given).length} keys and generate the rest` }[source];
  await proceed([
    `${keysPlan} and fund them on testnet`,
    "build the contracts, deploy your own copy, create the test assets and seed the vaults",
    `replace ${rel(DEPLOYMENT)} with your contract addresses`,
    existsSync(ENV) ? "update .env, after backing it up" : "write .env (gitignored)",
  ]);

  if (!dry) {
    const saved = backup(ENV, stamp);
    if (saved) ui.ok(`Backed up .env to ${rel(saved)}`);
    if (had.length && source !== "reuse") {
      const to = resolve(KEYS_DIR, `backup-${stamp}`);
      cpSync(resolve(KEYS_DIR, "identity"), resolve(to, "identity"), { recursive: true });
      ui.ok(`Backed up your keys to ${rel(to)}`);
    }
    // setup:testnet reuses the keys it finds and keeps the settings in .env.
    for (const r of ROLES) {
      const secret = given[r.env];
      if (!secret) continue;
      execFileSync("stellar", ["keys", "add", r.key, "--secret-key", "--overwrite", "--config-dir", KEYS_DIR], {
        input: `${secret}\n`,
        stdio: ["pipe", "ignore", "ignore"],
      });
    }
    updateEnv(ENV, env);
  }
  await step("Building the contracts", "Built the contracts", "pnpm", ["build:contracts"]);
  await step(
    "Deploying your venue. This takes about ten minutes",
    "Your venue is live on testnet",
    "pnpm",
    ["setup:testnet", ...(source === "generate" && had.length ? ["--fresh"] : []), ...(oracle === "mock" ? ["--mock-oracle"] : [])],
    { RELAY_URL: relay },
  );
  if (!dry) {
    pointWebAt(relay);
    ui.ok("Wrote .env and deployments/testnet.json");
    ui.line(ui.dim(`core  https://stellar.expert/explorer/testnet/contract/${deployment().contracts.core}`));
  }
  await start("Start everything now? (web app, relay, market maker, vault bot)", ["dev:all"], "http://localhost:5173");
}

async function keys() {
  const now = readEnv(ENV);
  const { accounts } = deployment();
  const matches = (r: Role, secret: string) => !r.account || !accounts[r.account] || publicKey(secret) === accounts[r.account];
  // Only keep a key from .env if it still fits the deployment.
  const current = (r: Role) => {
    const s = now[r.env];
    return s && !isSecret(s) && matches(r, s) ? s : undefined;
  };
  const lacking = ROLES.filter((r) => r.required && !current(r));
  if (opts.yes && lacking.length) throw new SetupError(`.env has no valid ${lacking.map((r) => r.env).join(", ")} for ${rel(DEPLOYMENT)}, and --yes cannot ask.`);
  ui.note("keys", `Enter the keys of ${rel(DEPLOYMENT)}`, [
    "I check each one against the deployment's addresses. They stay on this computer, in .env, which is gitignored.",
  ]);
  const given = await askSecrets(
    (r) => (current(r) ? "empty: keep the one in .env" : r.required ? undefined : "empty: leave it out"),
    (r, s) => (matches(r, s) ? undefined : `that key is for ${publicKey(s).slice(0, 6)}…, but the ${r.account} is ${accounts[r.account!].slice(0, 6)}…`),
  );
  const secrets = Object.fromEntries(ROLES.map((r) => [r.env, given[r.env] ?? current(r)]));
  const env = await settings();
  await proceed([
    `write ${Object.values(secrets).filter(Boolean).length} keys to .env${existsSync(ENV) ? ", after backing it up" : ""}`,
    `point the web app at ${localRelay(env.PORT)}`,
  ]);
  if (!dry) {
    const saved = backup(ENV, stamp);
    if (saved) ui.ok(`Backed up .env to ${rel(saved)}`);
    updateEnv(ENV, { ...secrets, ...env });
    pointWebAt(localRelay(env.PORT));
    ui.ok("Wrote .env");
  }
  await start("Start the relay and the web app now?", ["dev"], "http://localhost:5173");
}

async function maker() {
  interface Config {
    network?: string;
    underlyings?: string[];
    size?: Record<string, number>;
    spreadBps?: number;
  }
  const before: Config = existsSync(MAKER_CONFIG) ? JSON.parse(readFileSync(MAKER_CONFIG, "utf8")) : {};
  if (before.network && before.network !== "testnet") throw new SetupError(`${rel(MAKER_CONFIG)} is set to ${before.network}. I only set up testnet; edit that file by hand.`);
  const size: Record<string, number> = { XLM: 500, BTC: 0.05, ETH: 0.5, SOL: 10, XRP: 500, ...before.size };
  const listed = deployment().underlyings;

  const hasKey = existsSync(MAKER_KEY);
  const source = await select({
    label: "key",
    message: "Which account should quote?",
    initial: hasKey ? "keep" : "generate",
    options: [
      ...(hasKey ? [{ value: "keep", label: "The one I already have (recommended)", hint: rel(MAKER_KEY) }] : []),
      ...(hasKey ? [] : [{ value: "generate", label: "Create one for me (recommended)", hint: "A new testnet account, funded on the first run." }]),
      { value: "own", label: "Enter my own secret key", hint: `Stored in ${rel(MAKER_KEY)}, which is gitignored.` },
    ],
  });
  const secret = source === "own" ? await text({ label: "secret", message: "Its secret key", secret: true, placeholder: "S…", validate: isSecret }) : undefined;
  const underlyings = await multiselect({
    label: "assets",
    message: "Which options do you want to quote?",
    options: listed.map((u) => ({ value: u, label: u })),
    initial: (before.underlyings ?? ["XLM", "ETH"]).filter((u) => listed.includes(u)),
    min: 1,
  });
  for (const u of underlyings) {
    size[u] = Number(await text({ label: "size", message: `How many ${u} options per quote?`, initial: String(size[u] ?? 1), validate: isPositive }));
  }
  const spread = await text({
    label: "spread",
    message: "How wide should your quotes be, in percent of fair value?",
    detail: "The full distance between bid and ask. Wider earns more per trade, and trades less.",
    initial: String((before.spreadBps ?? 1_200) / 100),
    validate: isPositive,
  });

  await proceed([
    `write ${rel(MAKER_CONFIG)}: ${underlyings.join(", ")} at a ${spread}% spread`,
    ...(secret ? [`store your key in ${rel(MAKER_KEY)}${hasKey ? ", after backing up the current one" : ""}`] : []),
  ]);
  if (!dry) {
    writeFileSync(MAKER_CONFIG, JSON.stringify({ network: "testnet", ...before, underlyings, size, spreadBps: Math.round(Number(spread) * 100) }, null, 2) + "\n");
    if (secret) {
      if (hasKey) cpSync(MAKER_KEY, `${MAKER_KEY}.backup-${stamp}`);
      writeFileSync(MAKER_KEY, `${secret}\n`, { mode: 0o600 });
    }
    ui.ok(`Wrote ${rel(MAKER_CONFIG)}. docs/MARKET-MAKING.md explains the other settings`);
  }
  // Your own venue has its own test assets, and its own faucet in `pnpm dev`.
  const ownVenue = Boolean(readEnv(ENV).ISSUER_SECRET);
  if (ownVenue) ui.warn("Test assets come from your own relay: keep pnpm dev running next to the bot.");
  await start("Start quoting now?", ["maker"], undefined, ownVenue ? {} : { FAUCET_URL: HOSTED_RELAY });
}

// --- main -------------------------------------------------------------------------

async function main() {
  const configured = Boolean(readEnv(ENV).KEEPER_SECRET);
  await ui.say(
    configured
      ? ["Welcome back!", "This place is already set up. What do you want to change?"]
      : ["Hello! I am Kairos, keeper of the right moment.", "Let's get your options venue ready."],
  );
  if (dry) ui.line();
  if (dry) ui.warn("Dry run: I will not change anything.");
  const goal =
    (opts.goal as Goal | undefined) ??
    (await select<Goal>({
      label: "goal",
      message: "What would you like to do?",
      initial: "explore",
      options: [
        { value: "explore", label: "Try the app", hint: "Runs the web app here, on the live testnet venue. No keys, no Rust." },
        { value: "venue", label: "Deploy my own venue", hint: "Your own contracts, relay and web app on testnet. Needs Rust and the stellar CLI." },
        { value: "maker", label: "Run a market maker", hint: "Quotes the order book from your own account. No Rust." },
        { value: "keys", label: "Connect the deployment in this repo", hint: "You hold its keys: enter them, and run its relay and web app." },
      ],
    }));
  await { explore, venue, keys, maker }[goal]();
}

main().catch(async (e: unknown) => {
  if (e instanceof ui.Cancelled) {
    ui.disableMotion();
    await ui.say("Another time, then. Run pnpm kairos when the moment is right.");
    process.exit(130);
  }
  if (!(e instanceof SetupError)) ui.bad((e as Error).message);
  await ui.say(e instanceof SetupError ? e.message : "That was not supposed to happen.", "sad");
  process.exit(1);
});
