import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import AdminCouponsPage from '@/app/admin/coupons/page'
import AdminDiscountCodesPage from '@/app/admin/discount-codes/page'
import AdminStripePage from '@/app/admin/stripe/page'
import AdminTiersPage from '@/app/admin/tiers/page'
import AdminUsersPage from '@/app/admin/users/page'
import TeamPage from '@/app/team/page'
import { ApiError } from '@/lib/api'

const { api, auth, billing, codes, coupons, i18n, router, tenants, toast, users } = vi.hoisted(() => ({
  api: { post: vi.fn(), delete: vi.fn() },
  auth: {
    user: { id: 1, currentTenantId: 7, effectiveSubscriptionTier: { level: 1, name: 'Pro' } },
    isLoading: false,
  },
  billing: {
    listProducts: vi.fn(),
    listPrices: vi.fn(),
    listTiers: vi.fn(),
    listTierPlugins: vi.fn(),
    createProduct: vi.fn(),
    updateProduct: vi.fn(),
    deleteProduct: vi.fn(),
    createPrice: vi.fn(),
    updatePrice: vi.fn(),
    deletePrice: vi.fn(),
    createTier: vi.fn(),
    updateTier: vi.fn(),
    deleteTier: vi.fn(),
  },
  codes: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  coupons: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  i18n: {
    locale: 'en',
    t: (key: string, values?: Record<string, unknown>): string =>
      values ? `${key}(${Object.values(values).join(',')})` : key,
  },
  router: { push: vi.fn(), refresh: vi.fn() },
  tenants: {
    get: vi.fn(),
    getInvitations: vi.fn(),
    cancelInvitation: vi.fn(),
    removeMember: vi.fn(),
    updateMemberRole: vi.fn(),
  },
  toast: { error: vi.fn(), success: vi.fn() },
  users: { listPage: vi.fn() },
}))

vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }))
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => auth }))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => i18n }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api,
  adminBillingApi: billing,
  adminCouponsApi: coupons,
  adminDiscountCodesApi: codes,
  adminUsersApi: users,
  tenantsApi: tenants,
}))

const buttons = (name: string): HTMLElement[] => screen.getAllByRole('button', { name, hidden: true })
const press = (name: string): boolean => fireEvent.click(buttons(name)[0])
const type = (label: string, value: string): boolean =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

async function choose(select: string, option: string): Promise<void> {
  fireEvent.keyDown(screen.getByRole('combobox', { name: select }), { key: 'Enter' })
  fireEvent.keyDown(await screen.findByRole('option', { name: option }), { key: 'Enter' })
}

interface Change {
  Page: () => React.ReactElement
  list: Mock
  /** Text shown once the page has loaded */
  loaded: string
  send: () => void | Promise<void>
  request: Mock
  args: unknown[]
  success: string
  error: string
  /** Controls that are disabled only while the request runs */
  busy: () => HTMLElement[]
  /** Controls that stay enabled */
  idle?: () => HTMLElement[]
  /** The change is sent from a dialog that closes only after a success */
  inDialog?: boolean
}

function codePage(
  prefix: 'adminCoupons' | 'adminDiscountCodes',
  Page: Change['Page'],
  requests: typeof coupons,
  add: string
): [string, Change][] {
  const page = { Page, list: requests.list, loaded: 'FIRST1' }
  const row = {
    busy: () => [...buttons(`${prefix}.editNamed(FIRST1)`), ...buttons(`${prefix}.deleteNamed(FIRST1)`)],
    idle: () => [...buttons(`${prefix}.editNamed(OTHER2)`), ...buttons(`${prefix}.deleteNamed(OTHER2)`)],
  }
  const others = (): HTMLElement[] => buttons(`${prefix}.deleteNamed(FIRST1)`)
  return [
    [`${prefix} create`, {
      ...page,
      send: () => {
        press(`${prefix}.${add}`)
        type(`${prefix}.fieldCode`, 'newcode')
        press(`${prefix}.create`)
      },
      request: requests.create,
      args: [expect.objectContaining({ code: 'NEWCODE', isActive: true })],
      success: `${prefix}.createSuccess`,
      error: `${prefix}.saveError`,
      busy: () => buttons(`${prefix}.create`),
      idle: () => [...others(), ...buttons(`${prefix}.cancel`)],
      inDialog: true,
    }],
    [`${prefix} update`, {
      ...page,
      send: () => {
        press(`${prefix}.editNamed(FIRST1)`)
        press(`${prefix}.update`)
      },
      request: requests.update,
      args: [
        7,
        // An unchanged coupon code is left out
        expect.objectContaining({ isActive: true, code: prefix === 'adminCoupons' ? undefined : 'FIRST1' }),
      ],
      success: `${prefix}.updateSuccess`,
      error: `${prefix}.saveError`,
      busy: () => buttons(`${prefix}.update`),
      idle: others,
      inDialog: true,
    }],
    [`${prefix} disable`, {
      ...page,
      ...row,
      send: () => void press(`${prefix}.disable`),
      request: requests.update,
      args: [7, { isActive: false }],
      success: `${prefix}.disabledSuccess`,
      error: `${prefix}.updateError`,
    }],
    [`${prefix} enable`, {
      ...page,
      send: () => void press(`${prefix}.enable`),
      request: requests.update,
      args: [8, { isActive: true }],
      success: `${prefix}.enabledSuccess`,
      error: `${prefix}.updateError`,
      busy: row.idle,
      idle: row.busy,
    }],
    [`${prefix} delete`, {
      ...page,
      ...row,
      send: () => void press(`${prefix}.deleteNamed(FIRST1)`),
      request: requests.delete,
      args: [7],
      success: `${prefix}.deleteSuccess`,
      error: `${prefix}.deleteError`,
    }],
  ]
}

const tiersPage = {
  Page: AdminTiersPage,
  list: billing.listTiers,
  loaded: 'Basic',
  busy: () => [...buttons('adminTiers.edit'), ...buttons('adminTiers.delete')],
}
const tierDialog = {
  inDialog: true,
  error: 'adminTiers.saveError',
  busy: () => [...buttons('adminTiers.cancel'), ...buttons('adminTiers.edit')],
}
const stripePage = {
  Page: AdminStripePage,
  list: billing.listProducts,
  loaded: 'prod_11',
  busy: () => [
    ...buttons('adminStripe.editProductNamed(Basic)'),
    ...buttons('adminStripe.deleteProductNamed(Pro)'),
    ...buttons('adminStripe.deletePriceNamed(price_21)'),
  ],
}
const usersPage = { Page: AdminUsersPage, list: users.listPage, loaded: 'user2@example.com' }
const teamPage = { Page: TeamPage, list: tenants.get, loaded: 'other@example.com' }
const roleSelect = (): HTMLElement[] => [
  screen.getByRole('combobox', { name: 'team.roleOf(other@example.com)', hidden: true }),
]

const changes: [string, Change][] = [
  ...codePage('adminCoupons', AdminCouponsPage, coupons, 'addCoupon'),
  ...codePage('adminDiscountCodes', AdminDiscountCodesPage, codes, 'addDiscountCode'),
  ['tier create', {
    ...tiersPage,
    ...tierDialog,
    send: () => {
      press('adminTiers.newTier')
      type('adminTiers.fieldName', 'Max')
      type('adminTiers.fieldSlug', 'max')
      type('adminTiers.fieldLevel', '3')
      press('adminTiers.saveTier')
    },
    request: billing.createTier,
    args: [{ slug: 'max', name: 'Max', level: 3, isActive: true, plugins: [] }],
    success: 'adminTiers.createSuccess',
  }],
  ['tier update', {
    ...tiersPage,
    ...tierDialog,
    send: () => {
      press('adminTiers.edit')
      press('adminTiers.saveTier')
    },
    request: billing.updateTier,
    args: [1, expect.objectContaining({ slug: 'basic', name: 'Basic', features: null })],
    success: 'adminTiers.updateSuccess',
  }],
  ['tier disable', {
    ...tiersPage,
    send: () => void press('adminTiers.disable'),
    request: billing.updateTier,
    args: [1, { isActive: false }],
    success: 'adminTiers.disabledSuccess',
    error: 'adminTiers.updateError',
  }],
  ['tier delete', {
    ...tiersPage,
    send: () => void press('adminTiers.delete'),
    request: billing.deleteTier,
    args: [1],
    success: 'adminTiers.deleteSuccess',
    error: 'adminTiers.deleteError',
  }],
  ['product create', {
    ...stripePage,
    send: async () => {
      press('adminStripe.linkProduct')
      await choose('adminStripe.fieldLocalTier', 'Max (max)')
      type('adminStripe.fieldStripeProductId', ' prod_new ')
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'adminStripe.linkProduct' }))
    },
    request: billing.createProduct,
    args: [{ tierId: 3, provider: 'stripe', providerProductId: 'prod_new' }],
    success: 'adminStripe.productCreateSuccess',
    error: 'adminStripe.productSaveError',
    inDialog: true,
  }],
  ['product update', {
    ...stripePage,
    send: () => {
      press('adminStripe.editProductNamed(Pro)')
      press('adminStripe.update')
    },
    request: billing.updateProduct,
    args: [12, { providerProductId: 'prod_12' }],
    success: 'adminStripe.productUpdateSuccess',
    error: 'adminStripe.productSaveError',
    inDialog: true,
  }],
  ['product delete', {
    ...stripePage,
    send: () => void press('adminStripe.deleteProductNamed(Pro)'),
    request: billing.deleteProduct,
    args: [12],
    success: 'adminStripe.productDeleteSuccess',
    error: 'adminStripe.productDeleteError',
  }],
  ['price create', {
    ...stripePage,
    send: () => {
      const row = screen.getByText('prod_12').closest('tr')!
      fireEvent.click(within(row).getByRole('button', { name: 'adminStripe.addPrice' }))
      type('adminStripe.fieldStripePriceId', ' price_new ')
      type('adminStripe.fieldAmountCents', '1500')
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'adminStripe.addPrice' }))
    },
    request: billing.createPrice,
    args: [
      {
        productId: 12,
        provider: 'paddle',
        providerPriceId: 'price_new',
        interval: 'month',
        currency: 'usd',
        unitAmount: 1500,
        taxBehavior: 'exclusive',
        isActive: true,
        trialDays: null,
      },
    ],
    success: 'adminStripe.priceCreateSuccess',
    error: 'adminStripe.priceSaveError',
    inDialog: true,
  }],
  ['price disable', {
    ...stripePage,
    send: () => void press('adminStripe.disable'),
    request: billing.updatePrice,
    args: [21, { isActive: false }],
    success: 'adminStripe.priceDisabledSuccess',
    error: 'adminStripe.priceUpdateError',
  }],
  ['price delete', {
    ...stripePage,
    send: () => void press('adminStripe.deletePriceNamed(price_21)'),
    request: billing.deletePrice,
    args: [21],
    success: 'adminStripe.priceDeleteSuccess',
    error: 'adminStripe.priceDeleteError',
  }],
  ['user verify', {
    ...usersPage,
    send: () => void press('adminUsers.verify'),
    request: api.post,
    args: ['/api/v1/admin/users/2/verify-email'],
    success: 'adminUsers.verifyEmailSuccess',
    error: 'adminUsers.verifyEmailError',
    busy: () => [buttons('adminUsers.delete')[0]],
    idle: () => [buttons('adminUsers.delete')[1]],
  }],
  ['user unverify', {
    ...usersPage,
    send: () => void press('adminUsers.unverify'),
    request: api.post,
    args: ['/api/v1/admin/users/3/unverify-email'],
    success: 'adminUsers.unverifyEmailSuccess',
    error: 'adminUsers.unverifyEmailError',
    busy: () => [buttons('adminUsers.delete')[1]],
    idle: () => [buttons('adminUsers.delete')[0]],
  }],
  ['user delete', {
    ...usersPage,
    send: () => {
      press('adminUsers.delete')
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'adminUsers.delete' }))
    },
    request: api.delete,
    args: ['/api/v1/admin/users/2'],
    success: 'adminUsers.deleteSuccess',
    error: 'adminUsers.deleteError',
    busy: () => [buttons('adminUsers.delete')[0]],
    idle: () => [buttons('adminUsers.delete')[1]],
    inDialog: true,
  }],
  ['invitation cancel', {
    ...teamPage,
    send: () => {
      press('team.cancelInvitationFor(guest@example.com)')
      press('team.cancelInvitationAction')
    },
    request: tenants.cancelInvitation,
    args: [7, 5],
    success: 'team.invitationCancelled',
    error: 'team.invitationCancelError',
    busy: () => [],
    idle: roleSelect,
  }],
  ['member remove', {
    ...teamPage,
    send: () => {
      press('team.removeMemberNamed(other@example.com)')
      press('team.remove')
    },
    request: tenants.removeMember,
    args: [7, 2],
    success: 'team.memberRemoved',
    error: 'team.memberRemoveError',
    busy: () => [],
    idle: roleSelect,
  }],
  ['member role', {
    ...teamPage,
    send: () => choose('team.roleOf(other@example.com)', 'team.roleAdmin'),
    request: tenants.updateMemberRole,
    args: [7, 2, { role: 'admin' }],
    success: 'team.memberRoleUpdated',
    error: 'team.memberRoleUpdateError',
    busy: roleSelect,
  }],
]

function code(id: number, name: string, isActive: boolean): Record<string, unknown> {
  return {
    id,
    code: name,
    isActive,
    discountType: 'percent',
    discountValue: 10,
    creditAmount: 500,
    currency: 'usd',
    maxUses: null,
    timesUsed: 0,
    expiresAt: null,
    redeemedByUserId: null,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('confirm', () => true)
  const list = [code(7, 'FIRST1', true), code(8, 'OTHER2', false)]
  coupons.list.mockResolvedValue(list)
  codes.list.mockResolvedValue(list)
  billing.listTiers.mockResolvedValue([
    { id: 1, slug: 'basic', name: 'Basic', level: 1, isActive: true, plugins: [], inheritedPlugins: [] },
    { id: 2, slug: 'pro', name: 'Pro', level: 2, isActive: true, plugins: [], inheritedPlugins: [] },
    { id: 3, slug: 'max', name: 'Max', level: 3, isActive: true, plugins: [], inheritedPlugins: [] },
  ])
  billing.listTierPlugins.mockResolvedValue([])
  billing.listProducts.mockResolvedValue([
    { id: 11, tierId: 1, provider: 'stripe', providerProductId: 'prod_11' },
    { id: 12, tierId: 2, provider: 'paddle', providerProductId: 'prod_12' },
  ])
  billing.listPrices.mockResolvedValue([
    { id: 21, productId: 11, providerPriceId: 'price_21', interval: 'month', currency: 'usd', unitAmount: 1000, isActive: true },
  ])
  const user = { role: 'user', createdAt: '2026-01-05T12:00:00' }
  users.listPage.mockResolvedValue({
    data: [
      { ...user, id: 2, email: 'user2@example.com', emailVerified: false },
      { ...user, id: 3, email: 'user3@example.com', emailVerified: true },
    ],
    meta: { total: 2, perPage: 20, currentPage: 1, lastPage: 1 },
  })
  const member = { createdAt: '2026-01-05T12:00:00' }
  tenants.get.mockResolvedValue({
    id: 7,
    name: 'Acme',
    members: [
      { ...member, id: 1, userId: 1, role: 'owner', user: { email: 'me@example.com' } },
      { ...member, id: 2, userId: 2, role: 'member', user: { email: 'other@example.com' } },
    ],
  })
  tenants.getInvitations.mockResolvedValue([
    { id: 5, email: 'guest@example.com', role: 'member', status: 'pending', isExpired: false, expiresAt: '2026-02-06T12:00:00' },
  ])
})

afterEach(() => vi.unstubAllGlobals())

describe.each(changes)('%s', (_, change) => {
  const { Page, list, loaded, send, request, args, success, error, busy, idle = () => [], inDialog } = change

  async function start(): Promise<void> {
    render(<Page />)
    await screen.findByText(loaded)
    await send()
  }

  it('disables its controls while it runs, then reports the success and loads the page again', async () => {
    const answer = Promise.withResolvers<void>()
    request.mockReturnValue(answer.promise)
    await start()

    await waitFor(() => expect(request).toHaveBeenCalledExactlyOnceWith(...args))
    for (const control of busy()) expect(control).toBeDisabled()
    for (const control of idle()) expect(control).toBeEnabled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(list).toHaveBeenCalledTimes(1)

    await act(async () => answer.resolve())
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(success)
    expect(toast.error).not.toHaveBeenCalled()
    expect(list).toHaveBeenCalledTimes(2)
    expect(toast.success.mock.invocationCallOrder[0]).toBeLessThan(list.mock.invocationCallOrder[1])
    if (inDialog) expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    else for (const control of busy()) expect(control).toBeEnabled()
  })

  it.each([
    ['the message of the API', new ApiError(409, 'Conflict', 'Refused by the API'), 'Refused by the API'],
    ['its own message without an answer', new TypeError('Failed to fetch'), error],
  ])('shows %s after a failure and keeps the page', async (_name, failure, message) => {
    request.mockRejectedValue(failure)
    await start()

    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(message))
    expect(toast.success).not.toHaveBeenCalled()
    expect(list).toHaveBeenCalledTimes(1)
    for (const control of busy()) expect(control).toBeEnabled()
    if (inDialog) expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

describe('coupon with a code shorter than new codes may be', () => {
  async function edit(change: () => void): Promise<void> {
    coupons.list.mockResolvedValue([code(9, 'OLD1', true)])
    render(<AdminCouponsPage />)
    await screen.findByText('OLD1')
    press('adminCoupons.editNamed(OLD1)')
    change()
    press('adminCoupons.update')
  }

  it('can be edited without sending its code', async () => {
    await edit(() => type('adminCoupons.fieldDescription', 'For partners'))

    await waitFor(() => expect(coupons.update).toHaveBeenCalledOnce())
    const [id, changes] = coupons.update.mock.calls[0]
    expect(id).toBe(9)
    expect(changes).toMatchObject({ description: 'For partners', creditAmount: 500 })
    expect(changes.code).toBeUndefined()
  })

  it('can get a new code that is long enough, but not another short one', async () => {
    await edit(() => type('adminCoupons.fieldCode', 'new2'))
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('adminCoupons.codeTooShort')
    expect(coupons.update).not.toHaveBeenCalled()

    type('adminCoupons.fieldCode', 'newcode')
    press('adminCoupons.update')
    await waitFor(() =>
      expect(coupons.update).toHaveBeenCalledExactlyOnceWith(9, expect.objectContaining({ code: 'NEWCODE' }))
    )
  })
})
