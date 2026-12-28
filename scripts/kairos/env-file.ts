/** Reading and updating KEY=value files without disturbing the lines around them. */
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";

export const readEnv = (path: string): Record<string, string | undefined> =>
  existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};

/** `text` with each key set to its value; `undefined` removes the key. Other lines stay. */
export function mergeEnv(text: string, values: Record<string, string | undefined>): string {
  const left = new Map(Object.entries(values));
  const lines = text.split("\n").flatMap((l) => {
    const name = l.match(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/)?.[1];
    if (!name || !(name in values)) return [l];
    const v = left.get(name);
    left.delete(name);
    return v === undefined ? [] : [`${name}=${v}`];
  });
  while (lines.at(-1) === "") lines.pop();
  for (const [name, v] of left) if (v !== undefined) lines.push(`${name}=${v}`);
  return lines.length ? lines.join("\n") + "\n" : "";
}

/** Updates the file, readable only by its owner. */
export function updateEnv(path: string, values: Record<string, string | undefined>) {
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const after = mergeEnv(before, values);
  if (after === before) return;
  writeFileSync(path, after, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/** Copies the file next to itself (`.env.backup-…`, gitignored like every .env.*). */
export function backup(path: string, stamp: string): string | undefined {
  if (!existsSync(path)) return undefined;
  const to = `${path}.backup-${stamp}`;
  copyFileSync(path, to);
  chmodSync(to, 0o600);
  return to;
}
