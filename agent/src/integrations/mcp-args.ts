// Arguments for any MCP tool, checked against that tool's own live JSON schema before the call.
// Nothing here knows Sentry, Vercel or any app: every rule reads the schema the server sent.
//
// - A near-miss is fixed when the fix is certain: "1d" for an enum that has "24h", "TRUE" for a
//   boolean, "5" for a number, 500 for a field whose maximum is 100. Each fix is reported.
// - A bad optional value that cannot be fixed is left out, so the server uses its default.
// - Anything else becomes one plain error naming the field, what it was and what it takes.

type Schema = {
  type?: string | string[];
  enum?: unknown[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  description?: string;
};

export type ArgCheck =
  | { ok: true; args: Record<string, unknown>; fixes: string[] }
  | { ok: false; problems: string[] };

const UNIT_MS: Record<string, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

/** "1d", "24 hours", "90m" as ms; null when it is not a duration. */
function durationMs(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m =
    /^(\d+(?:\.\d+)?)\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?)$/i.exec(
      v.trim(),
    );
  if (!m) return null;
  const unit = m[2].toLowerCase();
  const key = unit.startsWith("mi")
    ? "m"
    : unit.startsWith("se")
      ? "s"
      : unit[0];
  return Number(m[1]) * (UNIT_MS[key] ?? Number.NaN);
}

const squash = (v: unknown) =>
  String(v)
    .toLowerCase()
    .replace(/[\s_-]+/g, "");

/** The non-null branches of a field (`anyOf: [{type:string}, {type:null}]` is a string). */
function branches(s: Schema): Schema[] {
  const list = s.anyOf ?? s.oneOf;
  if (!list) return [s];
  return list.filter((b) => b.type !== "null");
}

const typesOf = (s: Schema) =>
  branches(s).flatMap((b) =>
    b.type ? (Array.isArray(b.type) ? b.type : [b.type]) : [],
  );
const enumOf = (s: Schema) => branches(s).flatMap((b) => b.enum ?? []);
const numberRange = (s: Schema) => {
  const b = branches(s).find(
    (x) => x.type === "number" || x.type === "integer",
  );
  return b
    ? { min: b.minimum, max: b.maximum, int: b.type === "integer" }
    : null;
};

/** What a field takes, in a few words, from its schema alone. */
export function takes(s: Schema): string {
  const values = enumOf(s);
  if (values.length) return `one of ${values.map(String).join(", ")}`;
  const range = numberRange(s);
  if (range) {
    const kind = range.int ? "a whole number" : "a number";
    if (range.min !== undefined && range.max !== undefined)
      return `${kind} from ${range.min} to ${range.max}`;
    if (range.min !== undefined) return `${kind} of at least ${range.min}`;
    if (range.max !== undefined) return `${kind} of at most ${range.max}`;
    return kind;
  }
  const types = typesOf(s);
  return types.length ? `a ${types.join(" or ")}` : "a value";
}

const show = (v: unknown) => JSON.stringify(v)?.slice(0, 60) ?? String(v);

/** One field: the value to send, or why it cannot be sent. */
function fixValue(
  value: unknown,
  s: Schema,
): { value: unknown; fixed?: boolean } | { bad: true } {
  if (value === null && (s.anyOf ?? s.oneOf)?.some((b) => b.type === "null"))
    return { value };
  const values = enumOf(s);
  if (values.length) {
    if (values.includes(value)) return { value };
    const same = values.find((e) => squash(e) === squash(value));
    if (same !== undefined) return { value: same, fixed: true };
    const ms = durationMs(value);
    if (ms !== null) {
      const equal = values.find((e) => durationMs(e) === ms);
      if (equal !== undefined) return { value: equal, fixed: true };
    }
    return { bad: true };
  }
  const types = typesOf(s);
  if (!types.length) return { value };
  const range = numberRange(s);
  if (range && (types.includes("number") || types.includes("integer"))) {
    const n = typeof value === "string" && value.trim() ? Number(value) : value;
    if (typeof n === "number" && Number.isFinite(n)) {
      let out = range.int ? Math.round(n) : n;
      if (range.min !== undefined && out < range.min) out = range.min;
      if (range.max !== undefined && out > range.max) out = range.max;
      return out === value ? { value } : { value: out, fixed: true };
    }
  }
  if (types.includes("boolean")) {
    if (typeof value === "boolean") return { value };
    if (/^(true|yes)$/i.test(String(value)))
      return { value: true, fixed: true };
    if (/^(false|no)$/i.test(String(value)))
      return { value: false, fixed: true };
  }
  if (types.includes("string")) {
    if (typeof value === "string") return { value };
    if (typeof value === "number" || typeof value === "boolean")
      return { value: String(value), fixed: true };
  }
  if (types.includes("array")) {
    if (Array.isArray(value)) return { value };
    return { value: [value], fixed: true };
  }
  if (types.includes("object") && value && typeof value === "object")
    return { value };
  if (types.includes("null") && value === null) return { value };
  return { bad: true };
}

/** Checks and repairs the arguments of one call against the tool's JSON schema. */
export function checkArgs(schema: unknown, raw: unknown): ArgCheck {
  const s = (schema ?? {}) as Schema;
  if (typeof (schema as { safeParse?: unknown })?.safeParse === "function")
    return {
      ok: true,
      args: (raw ?? {}) as Record<string, unknown>,
      fixes: [],
    };
  const props = s.properties ?? {};
  const required = new Set(s.required ?? []);
  const args: Record<string, unknown> =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? { ...(raw as Record<string, unknown>) }
      : {};
  const fixes: string[] = [];
  const problems: string[] = [];

  for (const [key, value] of Object.entries(args)) {
    const field = props[key];
    if (!field) {
      if (s.additionalProperties === false) {
        delete args[key];
        fixes.push(`left out '${key}': this tool has no such argument`);
      }
      continue;
    }
    if (value === undefined) continue;
    const out = fixValue(value, field);
    if ("bad" in out) {
      if (required.has(key))
        problems.push(
          `'${key}' was ${show(value)}; it must be ${takes(field)}`,
        );
      else {
        delete args[key];
        fixes.push(
          `left out '${key}' (${show(value)} is not ${takes(field)}); the tool's default was used`,
        );
      }
    } else if (out.fixed) {
      args[key] = out.value;
      fixes.push(`'${key}' ${show(value)} was sent as ${show(out.value)}`);
    }
  }
  for (const key of required)
    if (args[key] === undefined && props[key])
      problems.push(
        `'${key}' is required: ${takes(props[key])}${props[key].description ? ` (${props[key].description.slice(0, 120)})` : ""}`,
      );
  return problems.length ? { ok: false, problems } : { ok: true, args, fixes };
}

/** Every argument a tool takes, one line each, for an error the model has to act on. */
export function argumentList(schema: unknown): string {
  const s = (schema ?? {}) as Schema;
  const required = new Set(s.required ?? []);
  return Object.entries(s.properties ?? {})
    .map(
      ([key, field]) =>
        `- ${key}${required.has(key) ? " (required)" : ""}: ${takes(field)}`,
    )
    .join("\n");
}

/** The useful line of an error: no stack, no "Error invoking tool ... with kwargs {...}" wrapper. */
export function firstLine(text: string): string {
  const kept = text
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^\s+at\s/.test(l))
    .join(" ");
  const inner = /with error:\s*([\s\S]*)$/.exec(kept)?.[1] ?? kept;
  return inner
    .replace(/\s*Please fix (the|your) (error|mistakes)[^.]*\.?/gi, "")
    .replace(/^Error:\s*/, "")
    .trim()
    .slice(0, 300);
}

/** True when an error says the arguments did not fit the tool, as opposed to the app failing. */
export const isInputError = (text: string) =>
  /did not match expected schema|invalid (input|argument|params)|validation (error|failed)|-32602/i.test(
    text,
  );
