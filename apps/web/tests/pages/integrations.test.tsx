import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { PluginAuthTokenKind } from '@saas/plugins-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import IntegrationsClient from '@/app/profile/settings/integrations/integrations-client'
import { ApiError } from '@/lib/api'

const { tokens, toast, i18n } = vi.hoisted(() => ({
  tokens: { list: vi.fn(), create: vi.fn(), revoke: vi.fn() },
  toast: { error: vi.fn(), success: vi.fn() },
  i18n: { locale: 'en', t: (key: string): string => key },
}))

vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => i18n }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  authTokensApi: tokens,
}))

const kinds = [
  { id: 'api', title: 'API', scopes: [{ id: 'read', label: 'Read', defaultChecked: true }] },
] as PluginAuthTokenKind[]

const token = {
  id: 't1',
  kind: 'api',
  name: 'Laptop',
  scopes: ['read'],
  lastUsedAt: null,
  createdAt: '2026-01-05T12:00:00',
  expiresAt: null,
}

function open(): void {
  render(<IntegrationsClient pluginId="notes" tokenKinds={kinds} appName="App" />)
}

async function submitToken(): Promise<void> {
  await screen.findByText('Laptop')
  fireEvent.click(screen.getByRole('button', { name: 'integrations.createToken' }))
  fireEvent.change(screen.getByLabelText('integrations.tokenName'), { target: { value: 'Phone' } })
  fireEvent.click(screen.getByRole('button', { name: 'integrations.createToken' }))
}

describe('integration tokens', () => {
  const writeText = vi.fn()

  beforeEach(() => {
    vi.resetAllMocks()
    tokens.list.mockResolvedValue([token])
    tokens.create.mockResolvedValue({ token: { ...token, id: 't2', name: 'Phone' }, tokenValue: 'value-once' })
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    return () => vi.unstubAllGlobals()
  })

  it('shows a load failure with a retry instead of an empty list', async () => {
    tokens.list.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent('integrations.loadTokensError')
    expect(screen.queryByText('integrations.noTokensYet')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'common.tryAgain' }))
    expect(await screen.findByText('Laptop')).toBeInTheDocument()
  })

  it('shows a refused creation inside the dialog', async () => {
    tokens.create.mockRejectedValue(new ApiError(403, 'Error', 'Token limit reached'))
    open()
    await submitToken()
    expect(await screen.findByText('Token limit reached')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toContainElement(screen.getByText('Token limit reached'))
  })

  it('keeps the one-time token on screen until Done', async () => {
    open()
    await submitToken()
    expect(await screen.findByText('value-once')).toBeInTheDocument()

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.getByText('value-once')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'integrations.done' }))
    await waitFor(() => expect(screen.queryByText('value-once')).not.toBeInTheDocument())
  })

  it('does not claim a copy that the browser blocked', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    open()
    await submitToken()
    fireEvent.click(await screen.findByRole('button', { name: 'integrations.copy' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('integrations.copyFailed'))
    expect(screen.queryByText('integrations.copied')).not.toBeInTheDocument()
  })

  it('shows a refused revocation inside the dialog and closes it once revoked', async () => {
    tokens.revoke
      .mockRejectedValueOnce(new ApiError(403, 'Error', 'Not yours'))
      .mockResolvedValueOnce(undefined)
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'integrations.revokeTokenSr' }))
    fireEvent.click(screen.getByRole('button', { name: 'integrations.revokeToken' }))
    expect(await screen.findByText('Not yours')).toBeInTheDocument()
    expect(screen.getByRole('alertdialog')).toContainElement(screen.getByText('Not yours'))

    fireEvent.click(await screen.findByRole('button', { name: 'integrations.revokeToken' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.queryByText('Laptop')).not.toBeInTheDocument()
  })

  it('keeps a required scope ticked and sends it with the token', async () => {
    render(
      <IntegrationsClient
        pluginId="notes"
        tokenKinds={[
          {
            id: 'api',
            title: 'API',
            scopes: [
              { id: 'read', label: 'Read', required: true },
              { id: 'write', label: 'Write', defaultChecked: true },
            ],
          },
        ]}
        appName="App"
      />,
    )
    await submitToken()
    await waitFor(() => expect(tokens.create).toHaveBeenCalled())
    expect(tokens.create.mock.calls[0][0].scopes).toEqual(['read', 'write'])

    fireEvent.click(screen.getByRole('button', { name: 'integrations.done' }))
    fireEvent.click(screen.getByRole('button', { name: 'integrations.createToken' }))
    const read = screen.getByRole('checkbox', { name: 'Read' })
    expect(read).toBeChecked()
    expect(read).toBeDisabled()
  })

  it('links to the page of a kind managed elsewhere', async () => {
    render(
      <IntegrationsClient
        pluginId="notes"
        tokenKinds={kinds}
        linkedKinds={[{ id: 'assistant', title: 'Assistants', page: '/dashboard/assistants', scopes: [{ id: 'read', label: 'Read' }] }]}
        appName="App"
      />,
    )
    expect(await screen.findByText('Laptop')).toBeInTheDocument()
    expect(screen.getByText('Assistants')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'integrations.open' })).toHaveAttribute('href', '/dashboard/assistants')
    expect(screen.queryByRole('tab', { name: 'Assistants' })).not.toBeInTheDocument()
  })
})
