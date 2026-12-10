"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { jsonPointerTokens } from "@opengroow/agent-templates/json-pointer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { schemaForValue } from "@/src/lib/json-schema-resolve";

// Generic, schema-driven rendering of any JSON value (ADR-051: no per-origin
// code). A declared JSON Schema only contributes labels (`title`) and the
// key order (`properties`); the value itself drives the layout, so an
// undocumented value (no schema) still renders readably.

export type JsonSchema = {
  title?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  $ref?: string;
  $defs?: Record<string, JsonSchema>;
  definitions?: Record<string, JsonSchema>;
  [keyword: string]: unknown;
};

/** `search_volume` / `searchVolume` -> `Search volume`. */
export function humanizeKey(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-\s]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isScalar(value: unknown): value is string | number | boolean | null {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function isUrl(value: string): boolean {
  return /^https?:\/\/\S+$/.test(value);
}

/** The part of the schema that describes `value` (references, `allOf`, the matching `oneOf`/`anyOf` branch). Anything
 * the schema cannot tell yields `undefined`: labels degrade to humanized keys rather than failing. */
function resolve(schema: JsonSchema | undefined, value: unknown, root: JsonSchema | undefined): JsonSchema | undefined {
  return schemaForValue(schema, value, root) as JsonSchema | undefined;
}

/** A code identifier such as `TaskVideoRequest`: the name generators give a referenced type, not a field label. */
const TYPE_NAME = /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+$/;

function labelFor(key: string, schema: JsonSchema | undefined): string {
  const title = schema?.title;
  return typeof title === "string" && title && !TYPE_NAME.test(title) ? title : humanizeKey(key);
}

/**
 * The readable labels along a JSON Pointer's path, from the schema's titles (else humanized keys); an array element is
 * `Item n`, as the rendering above shows it. `/scenes/0/duration` -> `["Scenes", "Item 1", "Duration"]`.
 */
export function schemaPathLabels(pointer: string, root: JsonSchema | undefined, value?: unknown): string[] {
  let current = value;
  let schema = resolve(root, current, root);
  return jsonPointerTokens(pointer).map((token) => {
    current = current !== null && typeof current === "object" ? (current as Record<string, unknown>)[token] : undefined;
    const declared = schema?.properties?.[token];
    if (declared === undefined && /^(0|[1-9]\d*)$/.test(token) && (schema?.items !== undefined || schema?.properties === undefined)) {
      schema = resolve(schema?.items, current, root);
      return `Item ${Number(token) + 1}`;
    }
    schema = resolve(declared, current, root);
    return labelFor(token, schema);
  });
}

/**
 * Keys in schema order first, then any undeclared key present in at least one
 * of the objects, in first-encounter order. One object gives a field list's
 * rows; several give a table's columns.
 */
function orderedKeys(objects: ReadonlyArray<Record<string, unknown>>, schema: JsonSchema | undefined): string[] {
  const present = [...new Set(objects.flatMap((object) => Object.keys(object)))];
  const declared = Object.keys(schema?.properties ?? {}).filter((key) => present.includes(key));
  return [...declared, ...present.filter((key) => !declared.includes(key))];
}

function Scalar({ value }: { value: string | number | boolean | null }): ReactNode {
  if (value === null) return <span className="text-muted-foreground">—</span>;
  if (typeof value === "boolean") return <>{value ? "Yes" : "No"}</>;
  if (typeof value === "string" && isUrl(value)) {
    return (
      <a
        href={value}
        target="_blank"
        rel="noreferrer noopener"
        className="break-all font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        {value}
      </a>
    );
  }
  if (typeof value === "string" && HEX_COLOR.test(value)) {
    return (
      <span className="inline-flex items-center gap-2">
        <span data-swatch aria-hidden="true" className="size-3.5 shrink-0 rounded-sm ring-1 ring-border" style={{ backgroundColor: value }} />
        <span className="font-mono text-xs">{value}</span>
      </span>
    );
  }
  if (typeof value === "string" && value.length > LONG_TEXT) return <LongText text={value} />;
  return <span className="break-words">{String(value)}</span>;
}

const LONG_TEXT = 240;

/** A long text (a prompt, a caption) shows its first lines and unfolds on demand. */
function LongText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="grid gap-1">
      <span className={cn("whitespace-pre-wrap break-words", !open && "line-clamp-3")}>{text}</span>
      <Button type="button" variant="link" size="xs" className="h-auto w-fit p-0" onClick={() => setOpen((v) => !v)}>
        {open ? "Show less" : "Show more"}
      </Button>
    </span>
  );
}

/** An object whose values are scalars or lists of scalars: it fits a table row. */
function isFlatRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && Object.values(value).every((v) => isScalar(v) || (Array.isArray(v) && v.every(isScalar)));
}

const NAME_KEYS = ["id", "name", "title"] as const;
const KIND_KEYS = ["kind", "type"] as const;

/** `text · heading` from an item's kind and name, when it has them; else its position. */
export function itemTitle(item: unknown, index: number): string {
  if (!isRecord(item)) return `Item ${index + 1}`;
  const pick = (keys: readonly string[]) => keys.map((key) => item[key]).find((v): v is string | number => typeof v === "string" || typeof v === "number");
  const parts = [pick(KIND_KEYS), pick(NAME_KEYS)].filter((part) => part !== undefined).map(String);
  return parts.length > 0 ? parts.join(" · ") : `Item ${index + 1}`;
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <Badge
      data-chip>
      {children}
    </Badge>
  );
}

/** How a caller tunes the display of every value below it. The defaults are those of the Sources pages. */
type DisplayOptions = {
  /** Renders a value itself (a marker, for example), or returns `undefined` to leave it to the generic display. */
  renderValue?: (value: unknown, pointer: string) => ReactNode | undefined;
  /** Opens every folded block. */
  expanded?: boolean;
  /** Shows an object of plain values as a labelled group instead of folding it. */
  inlineFlatObjects?: boolean;
};

const DisplayContext = createContext<DisplayOptions>({});

export function SchemaDisplay({ children, ...options }: DisplayOptions & { children: ReactNode }) {
  return <DisplayContext.Provider value={options}>{children}</DisplayContext.Provider>;
}

/** RFC 6901: the JSON Pointer of a child. */
const childPointer = (pointer: string, key: string | number) => `${pointer}/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`;

function ArrayValue({
  items,
  schema,
  root,
  pointer,
}: {
  items: unknown[];
  schema: JsonSchema | undefined;
  root: JsonSchema | undefined;
  pointer: string;
}) {
  const { renderValue } = useContext(DisplayContext);
  if (items.length === 0) return <span className="text-muted-foreground">None</span>;

  if (items.every(isScalar)) {
    return (
      <div className="flex flex-wrap gap-1.5">
        {items.map((item, index) => (
          <Chip key={index}>
            <Scalar value={item} />
          </Chip>
        ))}
      </div>
    );
  }

  const custom = items.map((item, index) => renderValue?.(item, childPointer(pointer, index)));
  if (custom.every((node) => node === undefined) && items.every(isFlatRecord)) {
    const itemSchema = resolve(schema?.items, items[0], root);
    const columns = orderedKeys(items, itemSchema);
    return (
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="bg-muted">
              {columns.map((column) => (
                <th key={column} className="px-3 py-2 font-semibold text-muted-foreground">
                  {labelFor(column, resolve(itemSchema?.properties?.[column], items.find((item) => column in item)?.[column], root))}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((item, rowIndex) => (
              <tr key={rowIndex} className="border-t border-border align-top">
                {columns.map((column) => (
                  <td key={column} className="px-3 py-2">
                    {column in item ? (
                      <SchemaValue
                        value={item[column]}
                        schema={resolve(schema?.items, item, root)?.properties?.[column]}
                        root={root}
                        pointer={childPointer(childPointer(pointer, rowIndex), column)}
                      />
                    ) : null}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  // Mixed / nested arrays: one collapsible entry per item, titled by what names it.
  return (
    <div className="grid gap-2">
      {items.map((item, index) =>
        custom[index] !== undefined ? (
          <div key={index}>{custom[index]}</div>
        ) : isRecord(item) || Array.isArray(item) ? (
          <Collapsible key={index} title={itemTitle(item, index)} value={item}>
            <SchemaValue value={item} schema={schema?.items} root={root} pointer={childPointer(pointer, index)} />
          </Collapsible>
        ) : (
          <div key={index} className="text-sm">
            <SchemaValue value={item} schema={schema?.items} root={root} pointer={childPointer(pointer, index)} />
          </div>
        ),
      )}
    </div>
  );
}

/** `1 property`, `3 items`: what a folded value holds. */
function sizeOf(value: unknown): string | undefined {
  if (Array.isArray(value)) return `${value.length} ${value.length === 1 ? "item" : "items"}`;
  if (isRecord(value)) {
    const count = Object.keys(value).length;
    return `${count} ${count === 1 ? "property" : "properties"}`;
  }
  return undefined;
}

const hintOf = (schema: JsonSchema | undefined) => (typeof schema?.description === "string" ? schema.description : undefined);

function Collapsible({ title, hint, value, children }: { title: string; hint?: string; value?: unknown; children: ReactNode }) {
  const { expanded } = useContext(DisplayContext);
  const meta = sizeOf(value);
  return (
    <details open={expanded} className="rounded-xl border border-border bg-card/60 px-3 py-2">
      <summary className="cursor-pointer text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span data-title title={hint}>{title}</span>
        {meta ? <span data-meta className="ml-2 text-xs font-normal text-muted-foreground">{meta}</span> : null}
      </summary>
      <div className="pt-2">{children}</div>
    </details>
  );
}

/** Renders one JSON value: scalars inline, links clickable, lists of scalars
 * as chips, lists of flat objects as tables, nested objects collapsible. */
export function SchemaValue({
  value,
  schema,
  root,
  pointer = "",
}: {
  value: unknown;
  schema?: JsonSchema;
  root?: JsonSchema;
  /** The value's JSON Pointer in the document, handed to `renderValue`. */
  pointer?: string;
}) {
  const { renderValue } = useContext(DisplayContext);
  const custom = renderValue?.(value, pointer);
  if (custom !== undefined) return <>{custom}</>;
  const rootSchema = root ?? schema;
  const resolved = resolve(schema, value, rootSchema);
  if (Array.isArray(value)) return <ArrayValue items={value} schema={resolved} root={rootSchema} pointer={pointer} />;
  if (isRecord(value)) return <ObjectFields value={value} schema={resolved} root={rootSchema} pointer={pointer} nested />;
  return isScalar(value) ? <Scalar value={value} /> : <span>{String(value)}</span>;
}

function ObjectFields({
  value,
  schema,
  root,
  pointer,
  nested = false,
}: {
  value: Record<string, unknown>;
  schema: JsonSchema | undefined;
  root: JsonSchema | undefined;
  pointer: string;
  nested?: boolean;
}) {
  const { renderValue, inlineFlatObjects } = useContext(DisplayContext);
  const keys = orderedKeys([value], schema);
  if (keys.length === 0) return <span className="text-muted-foreground">Empty</span>;
  return (
    <dl className={nested ? "m-0 grid gap-3" : "m-0 grid gap-4"}>
      {keys.map((key) => {
        const child = value[key];
        const childAt = childPointer(pointer, key);
        const childSchema = resolve(schema?.properties?.[key], child, root);
        const label = labelFor(key, childSchema);
        const custom = renderValue?.(child, childAt);
        const folded = custom === undefined && isRecord(child) && !(inlineFlatObjects && isFlatRecord(child) && Object.keys(child).length > 0);
        return (
          <div key={key} className="grid gap-2">
            {folded ? (
              <Collapsible title={label} hint={hintOf(childSchema)} value={child}>
                <ObjectFields value={child as Record<string, unknown>} schema={childSchema} root={root} pointer={childAt} nested />
              </Collapsible>
            ) : (
              <>
                <dt title={hintOf(childSchema)} className="text-xs font-semibold text-muted-foreground">
                  {label}
                </dt>
                <dd className={cn("m-0 text-sm leading-relaxed text-foreground", isRecord(child) && custom === undefined && "border-l border-border pl-3")}>
                  {custom !== undefined ? custom : <SchemaValue value={child} schema={childSchema} root={root} pointer={childAt} />}
                </dd>
              </>
            )}
          </div>
        );
      })}
    </dl>
  );
}

/** A whole object as a labelled field list; `schema` supplies titles and order. */
export function SchemaFields({ value, schema }: { value: Record<string, unknown>; schema?: JsonSchema | null }) {
  const root = schema ?? undefined;
  return <ObjectFields value={value} schema={resolve(root, value, root)} root={root} pointer="" />;
}
