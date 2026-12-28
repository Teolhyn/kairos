/** Terminal UI for `pnpm kairos`: the mascot, prompts and spinner. No dependencies. */
import { emitKeypressEvents, type Key } from "node:readline";
import { stripVTControlCharacters } from "node:util";

const { stdin, stdout } = process;
export const interactive = Boolean(stdin.isTTY && stdout.isTTY);
let motion = interactive && !process.env.CI;
export const disableMotion = () => void (motion = false);

// --- colour -----------------------------------------------------------------

const depth = stdout.isTTY && process.env.TERM !== "dumb" ? stdout.getColorDepth() : 1;
const colorful = depth > 1 && !process.env.NO_COLOR;
const sgr = (open: string, close: number) => (s: string) => (colorful ? `\x1b[${open}m${s}\x1b[${close}m` : s);
const rgb = (layer: 38 | 48, [r, g, b]: number[], basic: number) =>
  depth >= 24 ? `${layer};2;${r};${g};${b}` : String(layer === 48 ? basic + 10 : basic);

// The web app's --up and --down colours.
const BLUE = [127, 149, 209];
const PINK = [255, 130, 169];
export const bold = sgr("1", 22);
export const dim = sgr("2", 22);
export const blue = sgr(rgb(38, BLUE, 94), 39);
export const pink = sgr(rgb(38, PINK, 95), 39);
export const green = sgr("32", 39);
export const yellow = sgr("33", 39);
export const red = sgr("31", 39);
const badgeOf = (bg: string) => (s: string) => (colorful ? `\x1b[${bg};30m${s}\x1b[39;49m` : s);
const blueBadge = badgeOf(rgb(48, BLUE, 94));
const pinkBadge = badgeOf(rgb(48, PINK, 95));

// --- layout -----------------------------------------------------------------

const BADGE = 9;
export const INDENT = " ".repeat(BADGE + 2);
const columns = () => Math.max(stdout.columns || 80, 20);
const width = (s: string) => stripVTControlCharacters(s).length;

/** Cuts a styled line to the terminal's width, so one line is always one row. */
function fit(line: string): string {
  const max = columns() - 1;
  if (width(line) <= max) return line;
  let out = "";
  let n = 0;
  for (const part of line.split(/(\x1b\[[\d;]*m)/)) {
    if (part.startsWith("\x1b[")) out += part;
    else {
      const room = Math.max(0, max - 1 - n);
      out += part.length > room && n < max ? part.slice(0, room) + "…" : part.slice(0, room);
      n += part.length > room ? max : part.length;
    }
  }
  return out;
}

function wrap(text: string, max: number): string[] {
  const lines = [""];
  for (const word of text.split(" ")) {
    const last = lines[lines.length - 1];
    if (last && width(last) + 1 + width(word) > max) lines.push(word);
    else lines[lines.length - 1] = last ? `${last} ${word}` : word;
  }
  return lines;
}

const badge = (label: string, paint = blueBadge) => `${" ".repeat(Math.max(0, BADGE - label.length - 2))}${paint(` ${label} `)}  `;
const print = (s = "") => stdout.write(s + "\n");

/** A titled line with an optional explanation under it. */
export function note(label: string, title: string, detail: string[] = []) {
  print();
  print(badge(label) + bold(title));
  for (const d of detail) for (const l of wrap(d, columns() - INDENT.length - 1)) print(INDENT + dim(l));
}
/** A marked line. Long text wraps under itself. */
export const mark = (sign: string, s: string) =>
  wrap(s, columns() - INDENT.length - 3).forEach((l, i) => print(`${INDENT}${i ? " " : sign} ${l}`));
export const ok = (s: string) => mark(green("✔"), s);
export const warn = (s: string) => mark(yellow("▲"), s);
export const bad = (s: string) => mark(red("✖"), s);
/** Never wrapped, so commands and links can be copied whole. */
export const line = (s = "") => print(s ? INDENT + s : "");

/** Redraws a block of lines in place. */
class Frame {
  private rows = 0;
  draw(lines: string[]) {
    this.clear();
    stdout.write(lines.map(fit).join("\n") + "\n");
    this.rows = lines.length;
  }
  clear() {
    if (this.rows) stdout.write(`\x1b[${this.rows}A\r\x1b[J`);
    this.rows = 0;
  }
}

const hideCursor = () => interactive && stdout.write("\x1b[?25l");
const showCursor = () => interactive && stdout.write("\x1b[?25h");
process.on("exit", showCursor);

// --- keys -------------------------------------------------------------------

export class Cancelled extends Error {}

/** Routes key presses to `on` until it calls `done`. Ctrl-C and Esc reject with `Cancelled`. */
function keys<T>(on: (ch: string, key: Key, done: (v: T) => void) => void): Promise<T> {
  emitKeypressEvents(stdin);
  return new Promise<T>((resolve, reject) => {
    const end = () => {
      stdin.off("keypress", listener);
      stdin.setRawMode(false);
      stdin.pause();
      showCursor();
    };
    const listener = (ch: string | undefined, key: Key) => {
      if ((key.ctrl && (key.name === "c" || key.name === "d")) || key.name === "escape") {
        end();
        reject(new Cancelled());
        return;
      }
      on(ch ?? "", key, (v) => {
        end();
        resolve(v);
      });
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("keypress", listener);
    hideCursor();
  });
}

// --- the mascot ---------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FACES = { idle: "• ◡ •", blink: "- ◡ -", talk: ["• o •", "• ◡ •", "• ᴗ •"], happy: "^ ◡ ^", sad: "• _ •" };
export type Mood = "idle" | "happy" | "sad";

/** Kairos, the god of the right moment: bald but for the forelock you catch him by. */
function portrait(face: string, text: string[]): string[] {
  const rows = [
    `  ${pink("╭~")}      `,
    `${blue("╭─")}${pink("┴")}${blue("─────╮")} `,
    `${blue("│")} ${bold(face)} ${blue("│")} `,
    `${blue("╰───────╯")} `,
  ];
  const body = [bold(pink("Kairos:")), ...text];
  while (rows.length < body.length + 1) rows.push(" ".repeat(10));
  return rows.map((r, i) => ` ${r} ${i > 0 ? (body[i - 1] ?? "") : ""}`);
}

/** Speaks each message, word by word. Any key skips ahead. */
export async function say(messages: string | string[], mood: Mood = "idle") {
  const all = [messages].flat();
  print();
  if (!motion) {
    for (const l of portrait(FACES[mood], all.flatMap((m) => wrap(m, Math.max(20, columns() - 14))))) print(fit(l));
    return;
  }
  const frame = new Frame();
  let skip = false;
  let cancelled = false;
  const draw = (rows: string[]) => void (cancelled || frame.draw(rows));
  const talk = async () => {
    for (const [i, message] of all.entries()) {
      const lines = wrap(message, Math.max(20, columns() - 14));
      const total = message.split(" ").length;
      for (let n = 1; n <= total && !skip && !cancelled; n++) {
        let left = n;
        const shown = lines.map((l) => {
          const words = l.split(" ");
          const part = words.slice(0, Math.max(0, left)).join(" ");
          left -= words.length;
          return part;
        });
        draw(portrait(FACES.talk[n % FACES.talk.length], shown));
        await sleep(55 + Math.random() * 45);
      }
      draw(portrait(FACES[mood], lines));
      if (i < all.length - 1) {
        // Hold the line long enough to read it, with a blink.
        for (const face of [FACES[mood], FACES.blink, FACES[mood]]) {
          if (skip || cancelled) break;
          draw(portrait(face, lines));
          await sleep(face === FACES.blink ? 120 : 450);
        }
        skip = false;
      }
    }
  };
  // Listens until the speech ends; the first key press skips, Ctrl-C cancels.
  let over = false;
  const listening = keys<void>((_ch, _key, done) => {
    skip = true;
    if (over) done();
  });
  try {
    await Promise.race([talk(), listening]);
  } catch (e) {
    cancelled = true;
    throw e;
  }
  over = true;
  stdin.emit("keypress", "", { name: "end" });
  await listening;
}

// --- prompts ------------------------------------------------------------------

export interface Option<T> {
  value: T;
  label: string;
  hint?: string;
}
interface Ask {
  /** Short badge on the left. */
  label: string;
  message: string;
  detail?: string;
}

const heading = (q: Ask) => [
  "",
  badge(q.label) + bold(q.message),
  ...(q.detail ? wrap(q.detail, columns() - INDENT.length - 1).map((l) => INDENT + dim(l)) : []),
];
const answered = (q: Ask, answer: string) => ["", badge(q.label) + bold(q.message), `${INDENT}${dim(answer)}`];

export async function select<T>(q: Ask & { options: Option<T>[]; initial?: T }): Promise<T> {
  const frame = new Frame();
  let at = Math.max(0, q.options.findIndex((o) => o.value === q.initial));
  const draw = () =>
    frame.draw([
      ...heading(q),
      ...q.options.flatMap((o, i) =>
        i === at
          ? [`${INDENT}${pink("●")} ${o.label}`, ...(o.hint ? wrap(o.hint, columns() - INDENT.length - 3).map((l) => `${INDENT}  ${dim(l)}`) : [])]
          : [`${INDENT}${dim("○")} ${dim(o.label)}`],
      ),
    ]);
  draw();
  const value = await keys<T>((ch, key, done) => {
    const n = q.options.length;
    if (key.name === "up" || ch === "k") at = (at + n - 1) % n;
    else if (key.name === "down" || key.name === "tab" || ch === "j") at = (at + 1) % n;
    else if (key.name === "return" || key.name === "enter") return done(q.options[at].value);
    draw();
  });
  frame.draw(answered(q, q.options[at].label.replace(" (recommended)", "")));
  return value;
}

export async function multiselect<T>(q: Ask & { options: Option<T>[]; initial: T[]; min?: number }): Promise<T[]> {
  const frame = new Frame();
  const on = new Set(q.initial);
  const picked = () => q.options.filter((o) => on.has(o.value));
  let at = 0;
  let error = "";
  const draw = () =>
    frame.draw([
      ...heading(q),
      ...q.options.map((o, i) => {
        const box = on.has(o.value) ? pink("◼") : dim("◻");
        return `${INDENT}${box} ${i === at ? o.label : dim(o.label)}${i === at && o.hint ? dim(`  ${o.hint}`) : ""}`;
      }),
      INDENT + (error ? red(error) : dim("space to toggle, enter to confirm")),
    ]);
  draw();
  await keys<void>((ch, key, done) => {
    const n = q.options.length;
    error = "";
    if (key.name === "up" || ch === "k") at = (at + n - 1) % n;
    else if (key.name === "down" || key.name === "tab" || ch === "j") at = (at + 1) % n;
    else if (key.name === "space") {
      const v = q.options[at].value;
      if (!on.delete(v)) on.add(v);
    } else if (key.name === "return" || key.name === "enter") {
      if (on.size >= (q.min ?? 0)) return done();
      error = `pick at least ${q.min}`;
    }
    draw();
  });
  frame.draw(answered(q, picked().map((o) => o.label).join(", ") || "none"));
  return picked().map((o) => o.value);
}

/**
 * A line of text. An empty answer takes `initial`. `validate` returns an error
 * message, or nothing when the value is fine. `secret` never shows the value.
 */
export async function text(
  q: Ask & { initial?: string; placeholder?: string; secret?: boolean; validate?: (v: string) => string | undefined },
): Promise<string> {
  const frame = new Frame();
  let value = "";
  let error = "";
  const draw = () => {
    const room = Math.max(8, columns() - INDENT.length - 5);
    const shown = (q.secret ? "•".repeat(value.length) : value).slice(-room);
    const ghost = q.placeholder ?? q.initial ?? "";
    frame.draw([
      ...heading(q),
      `${INDENT}${pink("›")} ${value ? shown : ""}${pink("▌")}${value ? "" : dim(ghost)}`,
      ...(error ? [`${INDENT}${red(error)}`] : []),
    ]);
  };
  draw();
  const result = await keys<string>((ch, key, done) => {
    if (key.name === "return" || key.name === "enter") {
      const v = value.trim() || q.initial || "";
      error = q.validate?.(v) ?? "";
      if (!error) return done(v);
    } else {
      error = "";
      if (key.name === "backspace") value = value.slice(0, -1);
      else if (key.ctrl && key.name === "u") value = "";
      else if (ch && !key.ctrl && !key.meta && ch >= " ") value += ch;
    }
    draw();
  });
  frame.draw(answered(q, q.secret ? (result ? "•".repeat(12) : (q.placeholder ?? "none")) : result || (q.placeholder ?? "none")));
  return result;
}

export const confirm = (q: Ask & { initial?: boolean; yes?: string; no?: string }) =>
  select<boolean>({
    ...q,
    initial: q.initial ?? true,
    options: [
      { value: true, label: q.yes ?? "Yes" },
      { value: false, label: q.no ?? "No" },
    ],
  });

// --- spinner --------------------------------------------------------------------

export interface Spinner {
  /** Replaces the dimmed text after the title. */
  update(detail: string): void;
  succeed(title?: string): void;
  fail(title?: string): void;
}

export function spinner(title: string): Spinner {
  const started = Date.now();
  let detail = "";
  let tick = 0;
  const elapsed = () => {
    const s = Math.round((Date.now() - started) / 1000);
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  };
  // An hourglass of dots, filling and draining.
  const FRAMES = ["⠁", "⠃", "⠇", "⡇", "⣇", "⣧", "⣷", "⣿", "⣾", "⣼", "⣸", "⢸", "⠸", "⠘", "⠈"];
  const frame = new Frame();
  const draw = () =>
    frame.draw([`${INDENT}${pink(FRAMES[tick++ % FRAMES.length])} ${title} ${dim(elapsed())}`, `${INDENT}  ${dim(detail)}`]);
  let timer: NodeJS.Timeout | undefined;
  if (motion) {
    hideCursor();
    draw();
    timer = setInterval(draw, 90);
  } else print(`${INDENT}… ${title}`);
  const stop = () => {
    clearInterval(timer);
    frame.clear();
    showCursor();
  };
  return {
    update: (d) => void (detail = stripVTControlCharacters(d).replace(/\s+/g, " ").trim()),
    succeed: (t = title) => (stop(), ok(`${t} ${dim(elapsed())}`)),
    fail: (t = title) => (stop(), bad(`${t} ${dim(elapsed())}`)),
  };
}
