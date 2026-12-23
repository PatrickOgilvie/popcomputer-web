/**
 * What the framework knows about a layer an application provides to routes,
 * recorded where the layer is made, so the route table can say who a route
 * lets in and whether a guard decides for it.
 */

import { Layer } from 'effect'

/**
 * What a provided layer does before the action: a `guard(...)` decides,
 * `RequireAuthLayer` lets in signed-in visitors only, and `RequireGuestLayer`
 * or `createGuestLayer` sends signed-in ones away.
 */
export type LayerFact = 'guard' | 'signed-in' | 'guests' | 'sensitive'

/** A layer as routes are provided it. */
type ProvidedLayer = Layer.Layer<never, unknown, unknown>

const facts = new WeakMap<ProvidedLayer, ReadonlySet<LayerFact>>()

const EMPTY_FACTS: ReadonlySet<LayerFact> = new Set()

/** Record what `layer` does, returning it. */
export function withLayerFact<L extends ProvidedLayer>(layer: L, fact: LayerFact): L {
  const existing = facts.get(layer)
  const merged = new Set<LayerFact>(existing)

  merged.add(fact)
  facts.set(layer, merged)

  return layer
}

/** Record a set of facts on `layer`, returning it. */
export function withLayerFacts<L extends ProvidedLayer>(layer: L, collected: Iterable<LayerFact>): L {
  const merged = new Set<LayerFact>(facts.get(layer))

  for (const fact of collected) merged.add(fact)
  if (merged.size > 0) facts.set(layer, merged)

  return layer
}

/** Every framework fact recorded on `layer`. */
export const layerFactsOf = (layer: ProvidedLayer): ReadonlySet<LayerFact> => facts.get(layer) ?? EMPTY_FACTS

/** What `layer` does, if the framework made it: returns the first recorded fact. */
export const layerFactOf = (layer: ProvidedLayer): LayerFact | undefined => {
  const set = facts.get(layer)

  if (set === undefined) return undefined

  for (const fact of set) return fact

  return undefined
}

/**
 * Compose route layers while preserving every framework layer fact
 * (`RequireAuthLayer`, `RequireGuestLayer`, `createGuestLayer`, `guard`, and
 * `sensitive`), so `routes.access()`, `ssr`, `pageCache`, and `web.toJson()`
 * stay accurate.
 *
 * Prefer chaining `routes.provide(a).provide(b)` on the route builder when
 * order matters; use `composeRouteLayers(a, b)` when bundling reusable route
 * middleware/guard stacks into one shared constant.
 */
export function composeRouteLayers<const Layers extends readonly [Layer.Any, ...Layer.Any[]]>(
  ...layers: Layers
): Layer.Layer<
  Layer.Success<Layers[number]>,
  Layer.Error<Layers[number]>,
  Layer.Services<Layers[number]>
> {
  const [first, ...rest] = layers
  let merged = first as Layer.Layer<unknown, unknown, unknown>

  for (const next of rest) {
    merged = Layer.merge(merged, next as Layer.Layer<unknown, unknown, unknown>)
  }

  const collected = new Set<LayerFact>()

  for (const layer of layers) {
    for (const fact of layerFactsOf(layer as ProvidedLayer)) collected.add(fact)
  }

  return withLayerFacts(merged as ProvidedLayer, collected) as Layer.Layer<
    Layer.Success<Layers[number]>,
    Layer.Error<Layers[number]>,
    Layer.Services<Layers[number]>
  >
}
