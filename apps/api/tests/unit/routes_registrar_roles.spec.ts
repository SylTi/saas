import { test } from '@japa/runner'
import type router from '@adonisjs/core/services/router'
import { createRoutesRegistrar, type RouteHandler } from '#services/plugins/routes_registrar'

type MountedRoute = { path: string; middleware: unknown[] }

function createFakeRouter(): { router: typeof router; mounted: MountedRoute[] } {
  const mounted: MountedRoute[] = []
  const add = (path: string, _handler: RouteHandler): { use: (middleware: unknown[]) => void } => {
    const route: MountedRoute = { path, middleware: [] }
    mounted.push(route)
    return { use: (middleware) => void route.middleware.push(...middleware) }
  }
  return { router: { get: add, post: add } as unknown as typeof router, mounted }
}

test.group('RoutesRegistrar roles', () => {
  test('refuses roles on a public route and unknown roles', async ({ assert }) => {
    const registrar = createRoutesRegistrar('demo', createFakeRouter().router)

    await assert.rejects(
      () => registrar.get('/public/items', () => {}, { public: true, roles: ['admin'] }),
      /public route "\/public\/items" cannot require roles/
    )
    await assert.rejects(
      () => registrar.get('/items', () => {}, { roles: ['superuser' as never] }),
      /route requires unknown role "superuser"/
    )
  })

  test('hands the route roles to the plugin enforcement middleware', async ({ assert }) => {
    const { router: fakeRouter, mounted } = createFakeRouter()
    const registrar = createRoutesRegistrar('demo', fakeRouter)
    await registrar.post('/settings', () => {}, { roles: ['owner', 'admin'] })

    await registrar.commit()

    const enforcement = mounted[0].middleware[3] as { name: string; args: unknown }
    assert.equal(enforcement.name, 'pluginEnforcement')
    assert.deepInclude(enforcement.args as object, { guards: ['demo'], roles: ['owner', 'admin'] })
  })
})
