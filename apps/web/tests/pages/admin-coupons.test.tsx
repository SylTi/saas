import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminCouponsPage from '@/app/admin/coupons/page'

const { coupons, i18n } = vi.hoisted(() => ({
  coupons: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  i18n: { locale: 'en-US', t: (key: string): string => key },
}))

vi.mock('@/lib/api', () => ({
  adminCouponsApi: coupons,
  ApiError: class ApiError extends Error {},
}))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => i18n }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

function coupon(code: string, expiresAt: string | null): Record<string, unknown> {
  return {
    id: 7,
    code,
    description: 'Launch credit',
    creditAmount: 500,
    currency: 'usd',
    expiresAt,
    isActive: true,
    redeemedByUserId: null,
    redeemedByUserEmail: null,
    redeemedAt: null,
  }
}

async function openEdit(code: string): Promise<void> {
  const row = (await screen.findByText(code)).closest('tr')!
  fireEvent.click(within(row).getAllByRole('button')[0])
}

describe('admin coupons', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    coupons.create.mockResolvedValue(undefined)
    coupons.update.mockResolvedValue(undefined)
  })

  it('sends null for an expiry and description cleared while editing', async () => {
    coupons.list.mockResolvedValue([coupon('CREDIT5', '2099-12-31T23:59:59.000+00:00')])
    render(<AdminCouponsPage />)
    await openEdit('CREDIT5')

    fireEvent.change(screen.getByLabelText('adminCoupons.fieldExpirationDate'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('adminCoupons.fieldDescription'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'adminCoupons.update' }))

    await waitFor(() =>
      expect(coupons.update).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ expiresAt: null, description: null })
      )
    )
  })

  it('creates a coupon that lasts through the end of the chosen day', async () => {
    coupons.list.mockResolvedValue([])
    render(<AdminCouponsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'adminCoupons.addCoupon' }))

    fireEvent.change(screen.getByLabelText('adminCoupons.fieldCode'), { target: { value: 'today1' } })
    fireEvent.change(screen.getByLabelText('adminCoupons.fieldCreditAmount'), { target: { value: '500' } })
    fireEvent.change(screen.getByLabelText('adminCoupons.fieldExpirationDate'), {
      target: { value: '2099-12-31' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'adminCoupons.create' }))

    await waitFor(() => expect(coupons.create).toHaveBeenCalledTimes(1))
    const payload = coupons.create.mock.calls[0][0]
    expect(payload).toMatchObject({ code: 'TODAY1', expiresAt: '2099-12-31 23:59:59' })
    expect(payload.description).toBeUndefined()
  })

  it.each(['2099-12-31T23:59:59.000-12:00', '2099-12-31T00:00:00.000+14:00'])(
    'shows and resaves the same calendar day for %s in any browser timezone',
    async (expiresAt) => {
      coupons.list.mockResolvedValue([coupon('CREDIT5', expiresAt)])
      render(<AdminCouponsPage />)
      expect(await screen.findByText('12/31/2099')).toBeInTheDocument()

      await openEdit('CREDIT5')
      expect(screen.getByLabelText('adminCoupons.fieldExpirationDate')).toHaveValue('2099-12-31')
      fireEvent.click(screen.getByRole('button', { name: 'adminCoupons.update' }))

      await waitFor(() =>
        expect(coupons.update).toHaveBeenCalledWith(
          7,
          expect.objectContaining({ expiresAt: '2099-12-31 23:59:59' })
        )
      )
    }
  )

  it('offers a retry instead of an empty list after a network failure', async () => {
    coupons.list
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce([coupon('CREDIT5', null)])
    render(<AdminCouponsPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('adminCoupons.fetchError')
    fireEvent.click(screen.getByRole('button', { name: 'common.tryAgain' }))
    expect(await screen.findByText('CREDIT5')).toBeInTheDocument()
  })

  it('says so when a change could not be saved', async () => {
    coupons.list.mockResolvedValue([coupon('CREDIT5', null)])
    coupons.update.mockRejectedValue(new TypeError('Failed to fetch'))
    render(<AdminCouponsPage />)
    await openEdit('CREDIT5')
    fireEvent.click(screen.getByRole('button', { name: 'adminCoupons.update' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('adminCoupons.saveError'))
  })

  it('asks for a longer code before creating a coupon', async () => {
    coupons.list.mockResolvedValue([])
    render(<AdminCouponsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'adminCoupons.addCoupon' }))
    fireEvent.change(screen.getByLabelText('adminCoupons.fieldCode'), { target: { value: 'GIFT5' } })
    fireEvent.click(screen.getByRole('button', { name: 'adminCoupons.create' }))

    expect(toast.error).toHaveBeenCalledWith('adminCoupons.codeTooShort')
    expect(coupons.create).not.toHaveBeenCalled()
  })

  it('names the icon buttons and the selects', async () => {
    coupons.list.mockResolvedValue([coupon('CREDIT5', null)])
    render(<AdminCouponsPage />)
    expect(await screen.findByRole('button', { name: 'adminCoupons.editNamed' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'adminCoupons.deleteNamed' })).toBeInTheDocument()
    await openEdit('CREDIT5')
    expect(screen.getByRole('combobox', { name: 'adminCoupons.fieldCurrency' })).toBeInTheDocument()
  })
})
