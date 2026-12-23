import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BalanceCard } from '@/components/billing/balance-card'
import { I18nProvider } from '@/contexts/i18n-context'
import { billingApi } from '@/lib/api'

describe('BalanceCard', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps its title while loading and after a failure, and shows the balance after a retry', async () => {
    vi.spyOn(billingApi, 'getBalance')
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ balance: 1500, currency: 'usd' })
    render(
      <I18nProvider>
        <BalanceCard tenantId={7} />
      </I18nProvider>,
    )

    expect(screen.getByText('Account Balance')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load balance')
    expect(screen.getByText('Account Balance')).toBeInTheDocument()
    expect(screen.queryByText('Your available credit balance')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('$15.00')).toBeInTheDocument()
    expect(screen.getByText('Your available credit balance')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
