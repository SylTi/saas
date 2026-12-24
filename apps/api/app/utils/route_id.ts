import { errors, type HttpContext } from '@adonisjs/core/http'

/** Largest value of the integer columns that hold our ids */
export const MAX_DATABASE_ID = 2_147_483_647

/** Read an id that a client sent, or null when no record can have it */
export function parseDatabaseId(value: string | null | undefined): number | null {
  if (!value || !/^[1-9]\d*$/.test(value) || Number(value) > MAX_DATABASE_ID) {
    return null
  }
  return Number(value)
}

/**
 * No record can have the id of the URL. Answered like an unknown route, before any
 * middleware of the route runs.
 */
class InvalidRouteIdError extends errors.E_ROUTE_NOT_FOUND {
  handle(_error: this, { request, response }: HttpContext): void {
    response.notFound({
      error: 'NotFound',
      message: `Cannot ${request.method()}:${request.url()}`,
    })
  }
}

/**
 * Route matcher for a parameter that holds a database id. PostgreSQL would refuse a malformed
 * or too large one with an error, hence a 500.
 *
 * @example
 * router.get('/tiers/:id', [Controller, 'show']).where('id', databaseIdMatcher)
 */
export const databaseIdMatcher = {
  cast(value: string): number {
    const id = Number(value)
    if (!/^\d+$/.test(value) || id > MAX_DATABASE_ID) {
      throw new InvalidRouteIdError(['', value])
    }
    return id
  },
}
