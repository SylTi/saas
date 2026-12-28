// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  registerPluginTranslations,
  setActiveLocale,
  setPluginTranslationOverrides,
} from '@saas/plugins-core'
import type { ConnectRequest, ConnectScope } from '../src/client/api.js'
import { translations } from '../src/translations.js'

const { checkAuthorization } = vi.hoisted(() => ({ checkAuthorization: vi.fn() }))
vi.mock('../src/client/api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/client/api.js')>()),
  mcpApi: {
    checkAuthorization,
    listWorkspaces: async () => [{ id: 1, name: 'Atelier', isCurrentTenant: true }],
  },
}))

import { OAuthConnectPage } from '../src/client/connect-page.js'

function connectRequest(scopes: ConnectScope[]): ConnectRequest {
  return {
    client: {
      clientId: 'client-1',
      clientName: 'Claude',
      clientUri: null,
      metadataHost: null,
      redirectOrigin: 'https://claude.ai',
      redirectScheme: 'https',
    },
    kind: { title: 'Assistants' },
    scopes,
  }
}

const readScope: ConnectScope = {
  id: 'notes:read',
  label: 'Read your notes',
  labelKey: { namespace: 'notes', key: 'scopes.read' },
  description: 'List and open your notes',
  descriptionKey: { namespace: 'notes', key: 'scopes.readDescription' },
  required: false,
  defaultChecked: true,
}

const writeScope: ConnectScope = {
  id: 'notes:write',
  label: 'Edit your notes',
  labelKey: null,
  description: null,
  descriptionKey: null,
  required: false,
  defaultChecked: false,
}

describe('OAuth connect page', () => {
  beforeAll(() => {
    registerPluginTranslations('mcp', translations)
    registerPluginTranslations('notes', {
      en: { 'scopes.read': 'Read your notes', 'scopes.readDescription': 'List and open your notes' },
      fr: { 'scopes.read': 'Lire vos notes', 'scopes.readDescription': 'Lister et ouvrir vos notes' },
    })
  })

  afterEach(() => {
    cleanup()
    setActiveLocale('en')
    setPluginTranslationOverrides(undefined)
  })

  it('shows the scopes in the language of the user, and plain texts as they are', async () => {
    setActiveLocale('fr')
    checkAuthorization.mockResolvedValue(connectRequest([readScope, writeScope]))

    render(<OAuthConnectPage query={{}} />)

    expect(await screen.findByRole('heading', { name: 'Connecter Claude' })).toBeTruthy()
    expect(screen.getByLabelText(/Lire vos notes/)).toBeTruthy()
    expect(screen.getByText('Lister et ouvrir vos notes')).toBeTruthy()
    expect(screen.getByLabelText(/Edit your notes/)).toBeTruthy()
    expect(screen.queryByText('Read your notes')).toBeNull()
  })

  it('follows a change of language', async () => {
    setActiveLocale('fr')
    checkAuthorization.mockResolvedValue(connectRequest([readScope]))

    render(<OAuthConnectPage query={{}} />)
    expect(await screen.findByText('Lire vos notes')).toBeTruthy()

    setActiveLocale('en')
    expect(await screen.findByText('Read your notes')).toBeTruthy()
    expect(screen.getByText('List and open your notes')).toBeTruthy()
  })

  it('shows the wording of the app where it overrides the texts of the plugin', async () => {
    setPluginTranslationOverrides({
      mcp: { fr: { 'connect.subtitle': '{client} demande à utiliser ton compte.' } },
    })
    setActiveLocale('fr')
    checkAuthorization.mockResolvedValue(connectRequest([readScope]))

    render(<OAuthConnectPage query={{}} />)

    expect(await screen.findByText(/Claude demande à utiliser ton compte\./)).toBeTruthy()
    // The keys the app leaves alone keep the plugin's French
    expect(screen.getByRole('heading', { name: 'Connecter Claude' })).toBeTruthy()
    expect(screen.getByText(/Vous pourrez le déconnecter/)).toBeTruthy()
  })

  it('translates the scopes when their catalog is registered after they render', async () => {
    setActiveLocale('fr')
    checkAuthorization.mockResolvedValue(
      connectRequest([
        {
          ...readScope,
          labelKey: { namespace: 'late-app', key: 'scopes.read' },
          descriptionKey: { namespace: 'late-app', key: 'scopes.readDescription' },
        },
      ])
    )

    render(<OAuthConnectPage query={{}} />)
    expect(await screen.findByText('Read your notes')).toBeTruthy()

    act(() => {
      registerPluginTranslations('late-app', {
        en: { 'scopes.read': 'Read your notes' },
        fr: { 'scopes.read': 'Lire vos notes', 'scopes.readDescription': 'Lister vos notes' },
      })
    })

    expect(screen.getByText('Lire vos notes')).toBeTruthy()
    expect(screen.getByText('Lister vos notes')).toBeTruthy()
  })
})
