/**
 * Main-App Plugin Client Module (web only)
 *
 * Imported statically so the first render (server and client) already has the
 * main-app design. The API imports plugins.config.ts, so this import cannot live there.
 *
 * When switching main-app plugins, edit this import along with MAIN_APP_PLUGIN
 * in plugins.config.ts.
 */
export * as mainAppClientModule from '@plugins/main-app/client'
