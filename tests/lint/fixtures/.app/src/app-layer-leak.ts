// Isolate-scoped app layers in `web.services({ app })` must not capture request-bound I/O.
import { Effect, Layer } from 'effect'
import { DatabaseService, RequestService } from '@popcomputer/web/effect'
import { web } from './app'

const badAppLayer = Layer.effectDiscard(Effect.gen(function* () {
  const db = yield* DatabaseService
  const req = yield* RequestService
  void [db, req]
}))

export const wired = web.services({
  app: badAppLayer, // expect: no-request-io-in-app-layer
})
