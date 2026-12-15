# Product events

An application can optionally declare custom product events once: each event's
name and the Effect Schema of its payload. Actions, scheduled jobs, queue
consumers, and workflows track events through the declaration. Outside
Popcomputer each call is a zero-cost no-op; inside Popcomputer sensitive fields
are stripped before anything leaves the worker.

```ts
// src/events.ts
import { Schema as S } from 'effect'
import { defineEvents, event } from '@popcomputer/web/effect'
import { sensitive } from '@popcomputer/web/schema'

export const events = defineEvents({
  exportDownloaded: event(
    S.Struct({
      format: S.Literals(['csv', 'json']),
      rowCount: S.Int,
    })
  ),
  planUpgraded: event(
    S.Struct({
      plan: S.String,
      annual: S.Boolean,
      couponCode: sensitive(S.String),
    })
  ),
})
```

Give the declaration to `setupWeb` as `events`, so
[`web.toJson()`](application-json.md) lists each event and its payload schema:

```ts
import { Hono } from 'hono'
import { setupWeb } from '@popcomputer/web'
import { events } from '../events'

const eventsApp = new Hono()

setupWeb(eventsApp, { version, render: template, events })
```

Fields marked with `sensitive(...)` (or `S.Redacted` / `S.RedactedFromValue`)
are listed under `sensitiveFields` in `web.toJson().events` and stripped from
every tracked event payload before it reaches the runtime observer.

## Tracking events

An action or job tracks an event through `events.track.<name>(input)`:

```ts
import { events } from '../events'

yield* events.track.exportDownloaded({ format: 'csv', rowCount: 42 })
```

`events.track.<name>(input)` requires only `BindingsService`, so it runs in
HTTP actions, `routes.scheduled`, `routes.queue`, and workflow steps alike.
Inside a `dbTransaction`, the event waits until the transaction commits and is
dropped if the transaction rolls back. Outside a transaction, it dispatches
immediately (or via `ExecutionContext.waitUntil` when available) without ever
failing or delaying the caller.

## Testing

`testEvents()` from `@popcomputer/web/testing` provides a lightweight
`POPCOMPUTER_OBSERVER` binding that records every tracked event in memory:

```ts
import { testEnv, testEvents } from '@popcomputer/web/testing'
import { events } from '../events'

const tracked = testEvents()

await routes.run(
  events.track.planUpgraded({ plan: 'pro', annual: true, couponCode: 'VIP-2026' }),
  testEnv({ POPCOMPUTER_OBSERVER: tracked })
)

const recorded = tracked.events()
// recorded[0].payload === { plan: 'pro', annual: true } (couponCode stripped)
```

`testObserver()` also records custom product events on `observer.events()`
alongside forms, emails, AI calls, requests, and server errors on
`observer.errors()`. `tracked.fail()` makes `eventTracked` reject so you can
verify callers remain unaffected when the observer is unavailable.
