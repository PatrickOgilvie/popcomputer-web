import { Effect, Layer } from 'effect'
import { createGuestLayer, guard, RequireAuthLayer, RequireGuestLayer } from '@popcomputer/web/effect'
import { routes } from './app'
import { showDashboard, showStatus } from './actions'

routes.provide(RequireAuthLayer) // expect: no-dropped-route-builder
routes.middleware(async (_c, next) => next()) // expect: no-dropped-route-builder
routes.prefix('/api') // expect: no-dropped-route-builder
routes.jsonApi() // expect: no-dropped-route-builder
routes.workflowHandler() // expect: no-dropped-route-builder
void routes.provide(RequireAuthLayer).prefix('/admin') // expect: no-dropped-route-builder

routes.group((route) => {
  route.provide(RequireAuthLayer) // expect: no-dropped-route-builder
  route.get('/dashboard', showDashboard)
})

// Composing framework route layers via Effect's Layer.merge/provide erases layer-facts metadata.
routes.provide(Layer.merge(RequireAuthLayer, Layer.empty)).get('/merged-auth', showDashboard) // expect: no-composed-framework-layer
routes.provide(Layer.mergeAll(RequireGuestLayer, Layer.empty)).get('/merged-guest', showDashboard) // expect: no-composed-framework-layer
routes.provide(Layer.provide(guard(Effect.void), Layer.empty)).get('/provided-guard', showDashboard) // expect: no-composed-framework-layer
routes.provide(Layer.provideMerge(createGuestLayer(() => false), Layer.empty)).get('/provided-guest', showDashboard) // expect: no-composed-framework-layer

// Registered on, or kept: no mistake.
routes.provide(RequireAuthLayer).get('/dashboard', showDashboard)
routes.prefix('/api').jsonApi().get('/api/status', showStatus)
export const authed = routes.provide(RequireAuthLayer)

// Effect's own provide builds no route.
Layer.provide(Layer.empty, Layer.empty)
