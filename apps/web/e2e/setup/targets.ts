/**
 * Origins of the web and API servers the e2e suite starts and talks to.
 * Override them with E2E_WEB_URL and E2E_API_URL, e.g. to run on free ports.
 */
export const webOrigin = process.env.E2E_WEB_URL ?? 'http://localhost:3000'
export const apiOrigin = process.env.E2E_API_URL ?? 'http://localhost:3333'
