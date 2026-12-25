import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminDiscountCodesPage from '@/app/admin/discount-codes/page'

const { codes, i18n } = vi.hoisted(() => ({
  codes: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  i18n: { locale: 'en-US', t: (key: string): string => key },
}))

vi.mock('@/lib/api', () => ({
  adminDiscountCodesApi: codes,
  ApiError: class ApiError extends Error {},
}))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => i18n }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

function discountCode(code: string, expiresAt: string): Record<string, unknown> {
  return {
    id: 9,
    code,
    description: 'Launch offer',
    discountType: 'percent',
    discountValue: 10,
    currency: null,
    minAmount: null,
    maxUses: 100,
    maxUsesPerTenant: 2,
    timesUsed: 0,
    expiresAt,
    isActive: true,
  }
}

async function openEdit(code: string): Promise<void> {
  const row = (await screen.findByText(code)).closest('tr')!
  fireEvent.click(within(row).getAllByRole('button')[0])
}

function clearField(label: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value: '' } })
}

describe('admin discount codes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    codes.create.mockResolvedValue(undefined)
    codes.update.mockResolvedValue(undefined)
  })

  it('sends null for the expiry, limits and description cleared while editing', async () => {
    codes.list.mockResolvedValue([discountCode('SAVE10', '2099-12-31T23:59:59.000+00:00')])
    render(<AdminDiscountCodesPage />)
    await openEdit('SAVE10')

    clearField('adminDiscountCodes.fieldExpirationDate')
    clearField('adminDiscountCodes.fieldMaxUsesTotal')
    clearField('adminDiscountCodes.fieldMaxUsesPerTenant')
    clearField('adminDiscountCodes.fieldDescription')
    fireEvent.click(screen.getByRole('button', { name: 'adminDiscountCodes.update' }))

    await waitFor(() =>
      expect(codes.update).toHaveBeenCalledWith(
        9,
        expect.objectContaining({
          expiresAt: null,
          maxUses: null,
          maxUsesPerTenant: null,
          description: null,
        })
      )
    )
  })

  it('creates a code that lasts through the end of the chosen day and omits empty limits', async () => {
    codes.list.mockResolvedValue([])
    render(<AdminDiscountCodesPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'adminDiscountCodes.addDiscountCode' }))

    fireEvent.change(screen.getByLabelText('adminDiscountCodes.fieldCode'), { target: { value: 'today' } })
    fireEvent.change(screen.getByLabelText('adminDiscountCodes.fieldPercentage'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('adminDiscountCodes.fieldExpirationDate'), {
      target: { value: '2099-12-31' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'adminDiscountCodes.create' }))

    await waitFor(() => expect(codes.create).toHaveBeenCalledTimes(1))
    const payload = codes.create.mock.calls[0][0]
    expect(payload).toMatchObject({ code: 'TODAY', expiresAt: '2099-12-31 23:59:59' })
    expect(payload.maxUses).toBeUndefined()
    expect(payload.maxUsesPerTenant).toBeUndefined()
  })

  it.each(['2099-12-31T23:59:59.000-12:00', '2099-12-31T00:00:00.000+14:00'])(
    'shows and resaves the same calendar day for %s in any browser timezone',
    async (expiresAt) => {
      codes.list.mockResolvedValue([discountCode('SAVE10', expiresAt)])
      render(<AdminDiscountCodesPage />)
      expect(await screen.findByText('12/31/2099')).toBeInTheDocument()

      await openEdit('SAVE10')
      expect(screen.getByLabelText('adminDiscountCodes.fieldExpirationDate')).toHaveValue('2099-12-31')
      fireEvent.click(screen.getByRole('button', { name: 'adminDiscountCodes.update' }))

      await waitFor(() =>
        expect(codes.update).toHaveBeenCalledWith(
          9,
          expect.objectContaining({ expiresAt: '2099-12-31 23:59:59', maxUses: 100, maxUsesPerTenant: 2 })
        )
      )
    }
  )

  it('offers a retry instead of an empty list after a network failure', async () => {
    codes.list
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce([discountCode('SAVE10', '2099-12-31T23:59:59.000+00:00')])
    render(<AdminDiscountCodesPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('adminDiscountCodes.fetchError')
    fireEvent.click(screen.getByRole('button', { name: 'common.tryAgain' }))
    expect(await screen.findByText('SAVE10')).toBeInTheDocument()
  })

  it('says so when a change could not be saved', async () => {
    codes.list.mockResolvedValue([discountCode('SAVE10', '2099-12-31T23:59:59.000+00:00')])
    codes.update.mockRejectedValue(new TypeError('Failed to fetch'))
    render(<AdminDiscountCodesPage />)
    await openEdit('SAVE10')
    fireEvent.click(screen.getByRole('button', { name: 'adminDiscountCodes.update' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('adminDiscountCodes.saveError'))
  })

  it('names the icon buttons and the selects', async () => {
    codes.list.mockResolvedValue([discountCode('SAVE10', '2099-12-31T23:59:59.000+00:00')])
    render(<AdminDiscountCodesPage />)
    expect(await screen.findByRole('button', { name: 'adminDiscountCodes.editNamed' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'adminDiscountCodes.deleteNamed' })).toBeInTheDocument()
    await openEdit('SAVE10')
    expect(screen.getByRole('combobox', { name: 'adminDiscountCodes.fieldType' })).toBeInTheDocument()
  })
})
