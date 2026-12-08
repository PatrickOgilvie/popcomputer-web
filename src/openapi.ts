/**
 * An OpenAPI 3.1 description of an application's endpoints, built from their
 * contracts, so the published description and the running API cannot drift.
 */

import { ErrorResponse } from './effect/error-response.js'
import type { Endpoint, EndpointSpec } from './endpoint.js'
import { documentOf, inputDocument, isObject, schemaTag, type JsonObject, type JsonValue, type SchemaDocument } from './json-schema.js'

export type { JsonValue }

/** What the description says about the API itself. */
export interface OpenApiInfo {
  readonly title: string
  readonly version: string
  readonly description?: string
  /** Where the API answers, such as `https://api.example.com`. */
  readonly servers?: ReadonlyArray<string>
  /**
   * The ways a client signs in, as OpenAPI security schemes by name, such as
   * `{ session: { type: 'apiKey', in: 'cookie', name: 'better-auth.session_token' } }`:
   * an endpoint whose contract has `auth: true` accepts any of them.
   */
  readonly security?: Readonly<Record<string, JsonObject>>
}

/** Collects every document's definitions as the description's components, renaming one whose name another took. */
class Components {
  readonly schemas: Record<string, JsonObject> = { ErrorResponse: documentOf(ErrorResponse).schema }

  /**
   * The document's schema, its `$ref`s pointing at the components. A
   * definition shares the component of its name when the two are the same
   * once its `$ref`s point where this document's definitions go, and takes
   * the next name, `Outer2`, otherwise. Each starts at its own name, so one
   * that names itself, or another that names it back, shares its component;
   * one whose `$ref` names a definition that moved compares again, and moves
   * too.
   */
  add(document: SchemaDocument): JsonObject {
    const definitions = Object.entries(document.definitions)
    // Where each of the document's definitions goes: its own name, until it moves.
    const renamed = new Map(definitions.map(([name]) => [name, name]))
    const suffixes = new Map<string, number>()

    const point = (value: JsonValue): JsonValue => {
      if (Array.isArray(value)) return value.map(point)
      if (!isObject(value)) return value

      return Object.fromEntries(Object.entries(value).map(([key, item]) => {
        if (key === '$ref' && typeof item === 'string' && item.startsWith('#/$defs/')) {
          const name = decodeURIComponent(item.slice('#/$defs/'.length))

          return [key, `#/components/schemas/${encodeURIComponent(renamed.get(name) ?? name)}`]
        }

        return [key, point(item)]
      }))
    }

    // A name two of the document's definitions go to belongs to the one it
    // is the name of, else to the earliest.
    const holder = (target: string) =>
      renamed.get(target) === target ? target : definitions.find(([name]) => renamed.get(name) === target)?.[0]

    for (let moved = true; moved;) {
      moved = false

      for (const [name, definition] of definitions) {
        const target = renamed.get(name) ?? name
        const stored = this.schemas[target]

        if (holder(target) !== name || (stored !== undefined && JSON.stringify(stored) !== JSON.stringify(point(definition)))) {
          const suffix = (suffixes.get(name) ?? 1) + 1

          suffixes.set(name, suffix)
          renamed.set(name, `${name}${suffix}`)
          moved = true
        }
      }
    }

    for (const [name, definition] of definitions) {
      const pointed = point(definition)
      this.schemas[renamed.get(name) ?? name] = isObject(pointed) ? pointed : definition
    }

    const schema = point(document.schema)

    return isObject(schema) ? schema : document.schema
  }
}

/** Each property of an object schema as an OpenAPI parameter in `location`. */
function parametersOf(schema: JsonObject, location: 'query' | 'header'): JsonValue[] {
  const properties = schema.properties
  const required = Array.isArray(schema.required) ? schema.required : []

  if (!isObject(properties)) return []

  return Object.entries(properties).map(([name, property]) => {
    const parameter: Record<string, JsonValue> = { name, in: location, required: required.includes(name), schema: property }

    if (isObject(property) && typeof property.description === 'string') parameter.description = property.description

    return parameter
  })
}

const json = (schema: JsonValue): JsonObject => ({ content: { 'application/json': { schema } } })

/** The envelope a declared failure answers with, its `body` one of the failures declared on its status. */
function failureEnvelope(bodies: ReadonlyArray<JsonValue>): JsonObject {
  return {
    allOf: [
      { $ref: '#/components/schemas/ErrorResponse' },
      { type: 'object', properties: { body: bodies.length === 1 ? bodies[0] : { oneOf: bodies } }, required: ['body'] },
    ],
  }
}

function operationOf(
  name: string,
  spec: EndpointSpec,
  path: string,
  components: Components,
  security: Readonly<Record<string, JsonObject>> | undefined
): JsonObject {
  const pathParameters: JsonValue[] = [...path.matchAll(/\{([^}:]+)(?::[^}]+)?\}/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }))
  const queryParameters = spec.query === undefined ? [] : parametersOf(components.add(inputDocument(spec.query)), 'query')
  const headerParameters = spec.headers === undefined ? [] : parametersOf(components.add(inputDocument(spec.headers)), 'header')
  const responses: Record<string, JsonValue> = {}

  if (spec.success === undefined) {
    responses[String(spec.status ?? 204)] = { description: 'Success, with no body.' }
  } else {
    responses[String(spec.status ?? 200)] = { description: 'Success.', ...json(components.add(documentOf(spec.success))) }
  }

  for (const [status, declared] of Object.entries(spec.errors ?? {})) {
    const schemas = Array.isArray(declared) ? declared : [declared]
    const tags = schemas.map((schema) => schemaTag(schema)).join(', ')

    responses[status] = {
      description: tags,
      ...json(failureEnvelope(schemas.map((schema) => components.add(documentOf(schema))))),
    }
  }

  if (spec.auth === true && responses['401'] === undefined) {
    responses['401'] = { description: 'No one is signed in.', ...json({ $ref: '#/components/schemas/ErrorResponse' }) }
  }

  if (pathParameters.length > 0 && responses['404'] === undefined) {
    responses['404'] = {
      description: 'No record the client may see matches the path.',
      ...json({ $ref: '#/components/schemas/ErrorResponse' }),
    }
  }

  if ((spec.query !== undefined || spec.body !== undefined || spec.headers !== undefined) && responses['422'] === undefined) {
    responses['422'] = {
      description: 'The input does not validate: `errors` holds each invalid field’s message.',
      ...json({ $ref: '#/components/schemas/ErrorResponse' }),
    }
  }

  const operation: Record<string, JsonValue> = { operationId: name }

  if (spec.summary !== undefined) operation.summary = spec.summary
  operation.parameters = [...pathParameters, ...queryParameters, ...headerParameters]
  if (spec.body !== undefined) operation.requestBody = { required: true, ...json(components.add(inputDocument(spec.body))) }
  if (spec.auth === true && security !== undefined) operation.security = Object.keys(security).map((name) => ({ [name]: [] }))
  operation.responses = responses

  return operation
}

/**
 * Describe endpoints as an OpenAPI 3.1 document: each one's parameters, body,
 * success and declared failures, from its contract, with each operation named
 * by its key. Serve it from a route, or write it to a file in a build step.
 *
 * @example
 * routes.get(paths.openApi, action(json(openApi(endpoints, { title: 'Places API', version: '1' }))))
 */
export function openApi(endpoints: Readonly<Record<string, Endpoint>>, info: OpenApiInfo): JsonObject {
  const components = new Components()
  const paths: Record<string, Record<string, JsonValue>> = {}

  for (const [name, ep] of Object.entries(endpoints)) {
    const path = ep.path.replace(/\{([^}:]+):[^}]+\}/g, '{$1}')
    const operations = paths[path] ?? {}

    operations[ep.method] = operationOf(name, ep.spec, ep.path, components, info.security)
    paths[path] = operations
  }

  const described: Record<string, JsonValue> = { title: info.title, version: info.version }

  if (info.description !== undefined) described.description = info.description

  const document: Record<string, JsonValue> = { openapi: '3.1.0', info: described }

  if (info.servers !== undefined) document.servers = info.servers.map((url) => ({ url }))
  document.paths = paths
  document.components = info.security === undefined
    ? { schemas: components.schemas }
    : { schemas: components.schemas, securitySchemes: info.security }

  return document
}
