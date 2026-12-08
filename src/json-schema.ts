/**
 * Schemas as JSON Schema, for what describes an application to something
 * outside it: `openApi`'s description of its endpoints, and
 * `web.toJson()`.
 */

import { Schema as S } from 'effect'

/** A JSON value. */
export type JsonValue = string | number | boolean | null | ReadonlyArray<JsonValue> | { readonly [key: string]: JsonValue }

export type JsonObject = { readonly [key: string]: JsonValue }

export const isObject = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A JSON Schema document as Effect writes it: the schema, and the definitions its `$ref`s name. */
export interface SchemaDocument {
  readonly schema: JsonObject
  readonly definitions: Readonly<Record<string, JsonObject>>
}

export function documentOf(schema: S.Top): SchemaDocument {
  // SAFETY: Effect's JSON Schema documents are JSON.
  const document = S.toJsonSchemaDocument(schema) as unknown as { schema: JsonObject; definitions?: Record<string, JsonObject> }

  return { schema: document.schema, definitions: document.definitions ?? {} }
}

/**
 * Where the encoded side says nothing, as it does for a validator that
 * accepts form posts as well as JSON (it decodes from anything), the decoded
 * side's JSON form says what a JSON client sends; elsewhere the encoded side
 * is the wire format. Objects keep the encoded side's `required`.
 */
function mergeWire(encoded: JsonValue | undefined, decoded: JsonValue | undefined): JsonValue | undefined {
  if (!isObject(encoded)) return encoded ?? decoded
  if (Object.keys(encoded).length === 0) return decoded ?? encoded
  if (!isObject(decoded)) return encoded

  const merged: Record<string, JsonValue> = { ...encoded }

  // The decoded side's checks, such as a validator's maxLength, describe the
  // same value when both sides have one type.
  if (encoded.type !== undefined && encoded.type === decoded.type) {
    for (const keyword of CONSTRAINTS) {
      if (merged[keyword] === undefined && decoded[keyword] !== undefined) merged[keyword] = decoded[keyword]
    }
  }

  const encodedProperties = encoded.properties
  const decodedProperties = decoded.properties

  if (isObject(encodedProperties)) {
    const properties: Record<string, JsonValue> = {}

    for (const [key, value] of Object.entries(encodedProperties)) {
      properties[key] = mergeWire(value, isObject(decodedProperties) ? decodedProperties[key] : undefined) ?? value
    }

    merged.properties = properties
  }

  // A list whose length is checked before its items decode, as maxItems'
  // is, says nothing about its items on the encoded side.
  if (encoded.items !== undefined) merged.items = mergeWire(encoded.items, decoded.items) ?? encoded.items
  else if (encoded.type === 'array' && decoded.items !== undefined) merged.items = decoded.items

  for (const keyword of ['anyOf', 'oneOf'] as const) {
    const branches = encoded[keyword]
    const others = decoded[keyword]

    if (Array.isArray(branches) && Array.isArray(others) && branches.length === others.length) {
      merged[keyword] = branches.map((branch, index) => mergeWire(branch, others[index]) ?? branch)
    }
  }

  return merged
}

/** The keywords that constrain a value of one type, which the decoded side can add to the encoded side's. */
const CONSTRAINTS = [
  'minLength', 'maxLength', 'pattern', 'format', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'multipleOf', 'minItems', 'maxItems', 'uniqueItems', 'enum', 'description', 'examples', 'title',
] as const

/** The schema a JSON client sends for an input: its wire format, filled in where a validator decodes from anything. */
export function inputDocument(schema: S.Top): SchemaDocument {
  const encoded = documentOf(schema)
  const decoded = documentOf(S.toType(schema))
  const definitions: Record<string, JsonObject> = {}

  for (const [name, definition] of Object.entries(encoded.definitions)) {
    const merged = mergeWire(definition, decoded.definitions[name])
    definitions[name] = isObject(merged) ? merged : definition
  }

  const merged = mergeWire(encoded.schema, decoded.schema)

  return { schema: isObject(merged) ? merged : encoded.schema, definitions: { ...decoded.definitions, ...definitions } }
}

/** A tagged schema's `_tag`, for the description of the status it answers. */
export function schemaTag(schema: S.Top): string {
  const tag = documentOf(S.toType(schema))
  const definition = Object.values(tag.definitions)[0] ?? tag.schema
  const properties = definition.properties
  const literal = isObject(properties) && isObject(properties._tag) ? properties._tag.enum : undefined

  return Array.isArray(literal) && typeof literal[0] === 'string' ? literal[0] : 'Failure'
}

/**
 * A document as one schema that stands alone: the definitions its `$ref`s
 * name lie under its own `$defs`, where `#/$defs/Name` finds them.
 */
export function standalone(document: SchemaDocument): JsonObject {
  return Object.keys(document.definitions).length === 0 ? document.schema : { ...document.schema, $defs: document.definitions }
}
