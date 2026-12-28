// What a production server returned on a failure, in the one form that is stored, shown to the Agent and logged (ADR-110):
// the whole answer, secrets removed, then bounded. Pure, and bundled in both Convex runtimes.

export const MAX_REPORT_CHARS = 8_000;
/** The bound of a whole failure message: what OpenGroow says about it, then up to a full report. */
export const MAX_FAILURE_CHARS = 2 * MAX_REPORT_CHARS;
/** How much of one answer is read. The report cuts far below: this only bounds the memory. */
export const CAPTURE_LIMIT = 200_000;
/** Headers that are no secret: every other value sent to the server is removed from what it echoes. */
const PUBLIC_HEADERS = /^(accept|content-type|user-agent|mcp-protocol-version)$/i;

const REDACTED = "[redacted]";

/** Names of fields, headers or JSON keys, whose value is a secret. */
const SECRET_NAME = /^(authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|x[-_]?api[-_]?key|api[-_]?key|(access|refresh|id|auth|session|bearer)[-_]?token|token|.*(secret|password|passwd|signature|credential)s?)$/i;

const TEXT_RULES: Array<[RegExp, string]> = [
  // Headers written as text, to the end of the line.
  [/\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key)(\s*[:=]\s*)(?!\[redacted\])[^\r\n"'\\]+/gi, `$1$2${REDACTED}`],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${REDACTED}`],
  // JSON written inside a string.
  [/(["'](?:authorization|cookie|set-cookie|x-api-key|api_?key|access_?token|refresh_?token|token|client_?secret|secret|password|signature|credential)["']\s*:\s*)"(?:\\.|[^"\\])*"/gi, `$1"${REDACTED}"`],
  // Credentials in a URL, then signatures and keys in its query or fragment.
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#"'@]+@/gi, `$1${REDACTED}@`],
  [/([?&#](?:[\w.-]*(?:token|key|secret|signature|password|passwd|credential|auth)[\w.-]*|sig|jwt|code|policy|X-Amz-[\w-]+|X-Goog-[\w-]+)=)[^&#\s"'\\<>]+/gi, `$1${REDACTED}`],
];

/** Removes the known secrets of the request (and their encoded forms), then whatever looks like one. */
export function filterSecrets(text: string, secrets: readonly string[]): string {
  let filtered = text;
  const forms = secrets.flatMap((secret) => (secret.length < 4 ? [] : [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)]));
  for (const form of [...new Set(forms)].sort((a, b) => b.length - a.length)) filtered = filtered.replaceAll(form, REDACTED);
  for (const [pattern, replacement] of TEXT_RULES) filtered = filtered.replace(pattern, replacement);
  return filtered;
}

/** The same filtering over a JSON value: a field named after a secret loses its whole value, whatever its type. */
export function filterSecretsInValue(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return filterSecrets(value, secrets);
  if (Array.isArray(value)) return value.map((item) => filterSecretsInValue(item, secrets));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [filterSecrets(key, secrets), SECRET_NAME.test(key) ? REDACTED : filterSecretsInValue(item, secrets)]),
  );
}

/** Cuts a text at the limit and says so. */
export function boundReport(text: string, max: number = MAX_REPORT_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[cut: ${text.length - max} characters not kept]`;
}

/** One HTTP answer as it was received. `truncated`: only its beginning was read. */
export type ServerAnswer = { status?: number; statusText?: string; headers?: Record<string, string>; body: string; truncated?: boolean };

/** The keys and tokens a request sends, to be removed from anything the server says. */
export function secretsOf(url: string, headers: Record<string, string>): string[] {
  const sent = Object.entries(headers).filter(([name]) => !PUBLIC_HEADERS.test(name)).flatMap(([, value]) => [value, value.replace(/^(Bearer|Basic|Token)\s+/i, "")]);
  const target = URL.canParse(url) ? new URL(url) : undefined;
  return [...sent, ...(target ? [decodeURIComponent(target.password), ...target.searchParams.values()] : [])].filter((secret) => secret.length >= 6);
}

export function headersOf(headers: Headers): Record<string, string> {
  const kept: Record<string, string> = {};
  headers.forEach((value, name) => (kept[name] = value));
  return kept;
}

/** The headers that say something about a failure; the others are transport noise. */
const KEPT_HEADERS = ["retry-after", "www-authenticate", "location"];

/** The data of the events of a stream: one message a line. */
export const eventDataOf = (body: string): string[] =>
  body
    .split(/\r?\n\r?\n/)
    .map((event) => event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice("data:".length).trimStart()).join("\n"))
    .filter((data) => data !== "");

const isEventStream = (answer: ServerAnswer): boolean => (answer.headers?.["content-type"] ?? "").includes("text/event-stream");

/** A web page is no answer from an MCP server: its markup says nothing about the failure, only its title may. */
function pageSummary(body: string, secrets: readonly string[]): string | undefined {
  if (!/^\s*<(!doctype html|html)[\s>]/i.test(body)) return undefined;
  const title = /<title[^>]*>([^<]{1,200})<\/title>/i.exec(body)?.[1]?.trim();
  return `[HTML page${title ? ` "${filterSecrets(title, secrets)}"` : ""}, ${body.length} characters not kept]`;
}

function filterBody(body: string, secrets: readonly string[]): string {
  const page = pageSummary(body, secrets);
  if (page) return page;
  try {
    return JSON.stringify(filterSecretsInValue(JSON.parse(body), secrets));
  } catch {
    return filterSecrets(body, secrets);
  }
}

/** The report of an HTTP answer: status, the headers that matter and the whole body (a web page by its title only), filtered then bounded. */
export function serverReport(answer: ServerAnswer, secrets: readonly string[]): string {
  const bodies = isEventStream(answer) ? eventDataOf(answer.body) : [answer.body];
  const lines = [
    ...(answer.status === undefined ? [] : [`HTTP ${answer.status}${answer.statusText ? ` ${answer.statusText}` : ""}`]),
    ...KEPT_HEADERS.flatMap((name) => (answer.headers?.[name] === undefined ? [] : [`${name}: ${filterSecrets(answer.headers[name]!, secrets)}`])),
    ...bodies.filter((body) => body !== "").map((body) => filterBody(body, secrets)),
  ];
  const report = boundReport(lines.join("\n"));
  return answer.truncated && !report.includes("\n[cut:") ? `${report}\n[cut: the rest of the answer was not read]` : report;
}
