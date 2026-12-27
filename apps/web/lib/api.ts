/**
 * API client for communicating with the backend
 */

/**
 * Get API URL with safe fallback for development only.
 * Throws in production if NEXT_PUBLIC_API_URL is not set.
 */
function getApiUrl(): string {
  const url = process.env.NEXT_PUBLIC_API_URL

  if (!url) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "Configuration Error: NEXT_PUBLIC_API_URL is required in production. " +
          "Set this environment variable before deploying.",
      )
    }
    // Safe fallback for development only
    return "http://localhost:3333"
  }

  return url
}

const API_BASE_URL = getApiUrl()

// Export for use in other modules (e.g., auth.ts for OAuth URLs)
export { API_BASE_URL }

function getXsrfToken(): string | null {
  if (typeof document === "undefined") {
    return null
  }
  const match = document.cookie.match(/(?:^|; )XSRF-TOKEN=([^;]+)/)
  return match ? match[1] : null
}

function getTenantId(): string | null {
  if (typeof document === "undefined") {
    return null
  }
  const match = document.cookie.match(/(?:^|; )tenant_id=([^;]+)/)
  return match ? match[1] : null
}

/**
 * Set the current tenant ID in a cookie
 */
export function setTenantId(tenantId: number | string | null): void {
  if (typeof document === "undefined") {
    return
  }
  if (tenantId === null) {
    document.cookie = "tenant_id=; path=/; max-age=0"
  } else {
    // Cookie expires in 30 days
    document.cookie = `tenant_id=${tenantId}; path=/; max-age=${30 * 24 * 60 * 60}`
  }
}

/**
 * Get the current tenant ID from cookie (exported for external use)
 */
export function getCurrentTenantId(): number | null {
  const id = getTenantId()
  return id ? parseInt(id, 10) : null
}

/**
 * The account and workspace this page shows, set by the auth context. Requests name them, so a
 * page left open on one account cannot act as another one signed in from another tab: the API
 * refuses a different session user (403 AccountChanged), and the tenant header comes from the
 * page instead of the cookie all tabs share.
 */
let displayedAccount: { userId: number; tenantId: number | null } | null = null

export function setDisplayedAccount(account: typeof displayedAccount): void {
  displayedAccount = account
}

// The session check is how a page learns that the account changed: it is never refused for it
const SESSION_ENDPOINT = "/api/v1/auth/me"

function bindToDisplayedAccount(endpoint: string): { endpoint: string; tenantId: string | null } {
  if (!displayedAccount || endpoint === SESSION_ENDPOINT) {
    return { endpoint, tenantId: getTenantId() }
  }
  const separator = endpoint.includes("?") ? "&" : "?"
  return {
    endpoint: `${endpoint}${separator}expectedUserId=${displayedAccount.userId}`,
    tenantId: displayedAccount.tenantId?.toString() ?? null,
  }
}

async function ensureXsrfToken(): Promise<string | null> {
  const existing = getXsrfToken()
  if (existing || typeof window === "undefined") {
    return existing
  }

  try {
    await fetch(`${API_BASE_URL}/api/v1/auth/me`, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      credentials: "include",
    })
  } catch {
    // Ignore: token cookie may still be set even on 401.
  }

  return getXsrfToken()
}

export type PageMeta = PaginatedResponse<unknown>["meta"];

export interface ApiResponse<T> {
  data?: T;
  /** Only on endpoints that paginate */
  meta?: PageMeta;
  message?: string;
  error?: string;
  errors?: Array<{ field: string; message: string; rule: string }>;
}

export class ApiError extends Error {
  constructor(
    public statusCode: number,
    public error: string,
    message: string,
    public errors?: Array<{ field: string; message: string; rule: string }>,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

async function handleResponse<T>(response: Response): Promise<ApiResponse<T>> {
  // 204 No Content has no body — return empty response
  if (response.status === 204) {
    return {} as ApiResponse<T>
  }

  if (!response.ok) {
    // A reverse proxy can answer with HTML, so the body may not be JSON
    const data = await response.json().catch(() => null)
    throw new ApiError(
      response.status,
      data?.error || "UnknownError",
      data?.message || "An error occurred",
      data?.errors,
    )
  }

  return response.json()
}

async function request<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  endpoint: string,
  body?: unknown,
): Promise<ApiResponse<T>> {
  const xsrfToken = method === "GET" ? null : await ensureXsrfToken()
  const bound = bindToDisplayedAccount(endpoint)
  const tenantId = bound.tenantId
  const response = await fetch(`${API_BASE_URL}${bound.endpoint}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(xsrfToken ? { "X-XSRF-TOKEN": xsrfToken } : {}),
      ...(tenantId ? { "X-Tenant-ID": tenantId } : {}),
    },
    credentials: "include",
    body: body ? JSON.stringify(body) : undefined,
  })

  return handleResponse<T>(response)
}

export const api = {
  async get<T>(endpoint: string): Promise<ApiResponse<T>> {
    return request<T>("GET", endpoint)
  },

  async post<T>(endpoint: string, body?: unknown): Promise<ApiResponse<T>> {
    return request<T>("POST", endpoint, body)
  },

  async put<T>(endpoint: string, body?: unknown): Promise<ApiResponse<T>> {
    return request<T>("PUT", endpoint, body)
  },

  async delete<T>(endpoint: string): Promise<ApiResponse<T>> {
    return request<T>("DELETE", endpoint)
  },
}

// Import types for API
import type {
  BillingTierDTO,
  CheckoutSessionDTO,
  CreatePortalRequest,
  CustomerPortalDTO,
  BillingSubscriptionDTO,
  AdminSubscriptionTierDTO,
  TierPluginOptionDTO,
  PriceDTO,
  PaymentInterval,
  TaxBehavior,
  DiscountCodeDTO,
  CreateDiscountCodeDTO,
  UpdateDiscountCodeDTO,
  CouponDTO,
  CreateCouponDTO,
  UpdateCouponDTO,
  ValidateDiscountCodeResponse,
  RedeemCouponResponse,
  BalanceDTO,
  TenantDTO,
  TenantWithMembersDTO,
  TenantInvitationDTO,
  InvitationDetailsDTO,
  AcceptInvitationResponseDTO,
  TenantRole,
  SendInvitationDTO,
  TenantQuotaSnapshotDTO,
  TenantQuotaOverridesDTO,
  AdminTenantDTO,
  AdminTenantQuotasDTO,
  AdminUserDTO,
  PaginatedResponse,
} from "@saas/shared"

/**
 * The data of an answer that must have some
 */
async function requireData<T>(pending: Promise<ApiResponse<T>>, message: string): Promise<T> {
  const { data } = await pending
  if (!data) {
    throw new Error(message)
  }
  return data
}

/**
 * GET a list that is not paginated
 */
async function getList<T>(endpoint: string): Promise<T[]> {
  const { data } = await api.get<T[]>(endpoint)
  return data || []
}

/**
 * GET one page of a paginated list
 */
async function getPage<T>(endpoint: string, page: number): Promise<PaginatedResponse<T>> {
  const response = await api.get<T[]>(`${endpoint}?page=${page}`)
  if (!response.data || !response.meta) {
    throw new Error("Failed to get page")
  }
  return { data: response.data, meta: response.meta }
}

/**
 * Sign out on every device, this one included
 */
export async function logoutEverywhere(): Promise<void> {
  await api.post("/api/v1/auth/logout-all")
}

interface TenantQuotasDTO {
  tenantId: number;
  maxMembers: number | null;
  quotaOverrides: TenantQuotaOverridesDTO;
  quotas: TenantQuotaSnapshotDTO;
}

/**
 * Tenants API client
 */
export const tenantsApi = {
  /**
   * Get all tenants for the current user
   */
  async list(): Promise<TenantDTO[]> {
    return getList<TenantDTO>("/api/v1/tenants")
  },

  /**
   * Create a new tenant
   */
  async create(data: { name: string }): Promise<TenantDTO> {
    return requireData(api.post<TenantDTO>("/api/v1/tenants", data), "Failed to create tenant")
  },

  /**
   * Get a tenant by ID with members
   */
  async get(id: number): Promise<TenantWithMembersDTO> {
    return requireData(
      api.get<TenantWithMembersDTO>(`/api/v1/tenants/${id}`),
      "Failed to get tenant",
    )
  },

  /**
   * Update a tenant
   */
  async update(id: number, data: { name?: string }): Promise<TenantDTO> {
    return requireData(api.put<TenantDTO>(`/api/v1/tenants/${id}`, data), "Failed to update tenant")
  },

  /**
   * Delete a tenant
   */
  async delete(id: number): Promise<void> {
    await api.delete(`/api/v1/tenants/${id}`)
  },

  /**
   * Switch current tenant
   */
  async switch(tenantId: number): Promise<void> {
    await api.post(`/api/v1/tenants/${tenantId}/switch`)
    setTenantId(tenantId)
  },

  /**
   * Update a member role
   */
  async updateMemberRole(
    tenantId: number,
    userId: number,
    data: { role: TenantRole },
  ): Promise<void> {
    await api.put(`/api/v1/tenants/${tenantId}/members/${userId}/role`, data)
  },

  /**
   * Remove a member from a tenant
   */
  async removeMember(tenantId: number, userId: number): Promise<void> {
    await api.delete(`/api/v1/tenants/${tenantId}/members/${userId}`)
  },

  /**
   * Leave a tenant
   */
  async leave(tenantId: number): Promise<void> {
    await api.post(`/api/v1/tenants/${tenantId}/leave`)
  },

  /**
   * Get pending invitations for a tenant
   */
  async getInvitations(tenantId: number): Promise<TenantInvitationDTO[]> {
    return getList<TenantInvitationDTO>(`/api/v1/tenants/${tenantId}/invitations`)
  },

  /**
   * Send an invitation
   */
  async sendInvitation(
    tenantId: number,
    data: SendInvitationDTO,
  ): Promise<{ invitationLink: string }> {
    return requireData(
      api.post<{ invitationLink: string }>(`/api/v1/tenants/${tenantId}/invitations`, data),
      "Failed to send invitation",
    )
  },

  /**
   * Cancel an invitation
   */
  async cancelInvitation(tenantId: number, invitationId: number): Promise<void> {
    await api.delete(`/api/v1/tenants/${tenantId}/invitations/${invitationId}`)
  },

  /**
   * Get tenant quota usage and limits
   */
  async getQuotas(tenantId: number): Promise<TenantQuotasDTO> {
    return requireData(
      api.get<TenantQuotasDTO>(`/api/v1/tenants/${tenantId}/quotas`),
      "Failed to fetch tenant quotas",
    )
  },
}

/**
 * Invitations API client (public routes)
 */
export const invitationsApi = {
  /**
   * Get invitation details by token
   */
  async getByToken(token: string): Promise<InvitationDetailsDTO> {
    return requireData(
      api.get<InvitationDetailsDTO>(`/api/v1/invitations/${encodeURIComponent(token)}`),
      "Failed to get invitation",
    )
  },

  /**
   * Accept an invitation
   */
  async accept(token: string): Promise<AcceptInvitationResponseDTO> {
    return requireData(
      api.post<AcceptInvitationResponseDTO>(`/api/v1/invitations/${encodeURIComponent(token)}/accept`),
      "Failed to accept invitation",
    )
  },

  /**
   * Decline an invitation
   */
  async decline(token: string): Promise<void> {
    await api.post(`/api/v1/invitations/${encodeURIComponent(token)}/decline`)
  },
}

/**
 * Billing API client
 */
export const billingApi = {
  /**
   * Get all billing tiers with prices (public)
   */
  async getTiers(): Promise<BillingTierDTO[]> {
    return getList<BillingTierDTO>("/api/v1/billing/tiers")
  },

  /**
   * Create a checkout session
   */
  async createCheckout(params: {
    priceId: string;
    successUrl: string;
    cancelUrl: string;
    discountCode?: string;
    /** The API refuses a checkout without it */
    tenantId?: number;
  }): Promise<CheckoutSessionDTO> {
    return requireData(
      api.post<CheckoutSessionDTO>("/api/v1/billing/checkout", params),
      "Failed to create checkout session",
    )
  },

  /**
   * Create a customer portal session
   */
  async createPortal(request: CreatePortalRequest): Promise<CustomerPortalDTO> {
    return requireData(
      api.post<CustomerPortalDTO>("/api/v1/billing/portal", request),
      "Failed to create portal session",
    )
  },

  /**
   * Get current subscription status
   */
  async getSubscription(tenantId: number): Promise<BillingSubscriptionDTO> {
    return requireData(
      api.get<BillingSubscriptionDTO>(`/api/v1/billing/subscription?tenantId=${tenantId}`),
      "Failed to get subscription",
    )
  },

  /**
   * Cancel current subscription
   */
  async cancelSubscription(tenantId: number): Promise<void> {
    await api.post("/api/v1/billing/cancel", { tenantId })
  },

  /**
   * Validate a discount code
   */
  async validateDiscountCode(
    code: string,
    priceId: number,
    /** The API refuses the request without it */
    tenantId?: number,
  ): Promise<ValidateDiscountCodeResponse> {
    return requireData(
      api.post<ValidateDiscountCodeResponse>("/api/v1/billing/validate-discount-code", { code, priceId, tenantId }),
      "Failed to validate discount code",
    )
  },

  /**
   * Redeem a coupon
   */
  async redeemCoupon(
    code: string,
    tenantId?: number,
  ): Promise<RedeemCouponResponse> {
    return requireData(
      api.post<RedeemCouponResponse>("/api/v1/billing/redeem-coupon", { code, tenantId }),
      "Failed to redeem coupon",
    )
  },

  /**
   * Get current balance
   */
  async getBalance(tenantId: number): Promise<BalanceDTO> {
    return requireData(
      api.get<BalanceDTO>(`/api/v1/billing/balance?tenantId=${tenantId}`),
      "Failed to get balance",
    )
  },
}

/**
 * Admin API for managing tiers and prices
 */
export const adminBillingApi = {
  /**
   * List all subscription tiers, with the plugins they include
   */
  async listTiers(): Promise<AdminSubscriptionTierDTO[]> {
    return getList<AdminSubscriptionTierDTO>("/api/v1/admin/tiers")
  },

  /**
   * List the plugins that a tier can include
   */
  async listTierPlugins(): Promise<TierPluginOptionDTO[]> {
    return getList<TierPluginOptionDTO>("/api/v1/admin/tiers/plugins")
  },

  /**
   * Create a new tier
   */
  async createTier(data: {
    name: string;
    slug: string;
    level: number;
    features?: Record<string, unknown>;
    maxTeamMembers?: number;
    priceMonthly?: number;
    yearlyDiscountPercent?: number;
    isActive?: boolean;
    plugins?: string[];
  }): Promise<AdminSubscriptionTierDTO> {
    return requireData(
      api.post<AdminSubscriptionTierDTO>("/api/v1/admin/tiers", data),
      "Failed to create tier",
    )
  },

  /**
   * Update a tier
   */
  async updateTier(
    id: number,
    data: {
      name?: string;
      level?: number;
      features?: Record<string, unknown> | null;
      maxTeamMembers?: number | null;
      priceMonthly?: number | null;
      yearlyDiscountPercent?: number | null;
      isActive?: boolean;
      plugins?: string[];
    },
  ): Promise<AdminSubscriptionTierDTO> {
    return requireData(
      api.put<AdminSubscriptionTierDTO>(`/api/v1/admin/tiers/${id}`, data),
      "Failed to update tier",
    )
  },

  /**
   * Delete a tier
   */
  async deleteTier(id: number): Promise<void> {
    await api.delete(`/api/v1/admin/tiers/${id}`)
  },

  /**
   * List all prices
   */
  async listPrices(): Promise<StripePriceDTO[]> {
    return getList<StripePriceDTO>("/api/v1/admin/prices")
  },

  /**
   * Create a new price
   */
  async createPrice(data: {
    productId: number;
    provider: string;
    providerPriceId: string;
    interval: PaymentInterval;
    currency: string;
    unitAmount: number;
    taxBehavior?: TaxBehavior;
    isActive?: boolean;
    trialDays?: number | null;
  }): Promise<StripePriceDTO> {
    return requireData(api.post<StripePriceDTO>("/api/v1/admin/prices", data), "Failed to create price")
  },

  /**
   * Update a price
   */
  async updatePrice(
    id: number,
    data: {
      isActive?: boolean;
    },
  ): Promise<StripePriceDTO> {
    return requireData(
      api.put<StripePriceDTO>(`/api/v1/admin/prices/${id}`, data),
      "Failed to update price",
    )
  },

  /**
   * Delete a price
   */
  async deletePrice(id: number): Promise<void> {
    await api.delete(`/api/v1/admin/prices/${id}`)
  },

  /**
   * List all products (Stripe products linked to tiers)
   */
  async listProducts(): Promise<StripeProductDTO[]> {
    return getList<StripeProductDTO>("/api/v1/admin/products")
  },

  /**
   * Create a product (link tier to Stripe product)
   */
  async createProduct(data: {
    tierId: number;
    provider: string;
    providerProductId: string;
  }): Promise<StripeProductDTO> {
    return requireData(
      api.post<StripeProductDTO>("/api/v1/admin/products", data),
      "Failed to create product",
    )
  },

  /**
   * Update a product
   */
  async updateProduct(
    id: number,
    data: {
      providerProductId?: string;
    },
  ): Promise<StripeProductDTO> {
    return requireData(
      api.put<StripeProductDTO>(`/api/v1/admin/products/${id}`, data),
      "Failed to update product",
    )
  },

  /**
   * Delete a product
   */
  async deleteProduct(id: number): Promise<void> {
    await api.delete(`/api/v1/admin/products/${id}`)
  },
}

/**
 * Stripe Product DTO for admin management
 */
export interface StripeProductDTO {
  id: number;
  tierId: number;
  tierSlug: string;
  tierName: string;
  provider: string;
  providerProductId: string;
}

/**
 * Stripe Price DTO for admin management (extended with provider info)
 */
export interface StripePriceDTO extends PriceDTO {
  productId: number;
  tierSlug: string;
  tierName: string;
  provider: string;
  providerPriceId: string;
}

/**
 * Admin API for listing users
 */
export const adminUsersApi = {
  async listPage(page: number): Promise<PaginatedResponse<AdminUserDTO>> {
    return getPage<AdminUserDTO>("/api/v1/admin/users", page)
  },
}

/**
 * Admin API for managing tenants
 */
export const adminTenantsApi = {
  /**
   * List one page of tenants with admin details
   */
  async listPage(page: number): Promise<PaginatedResponse<AdminTenantDTO>> {
    return getPage<AdminTenantDTO>("/api/v1/admin/tenants", page)
  },

  /**
   * Update a tenant's subscription tier
   */
  async updateTier(
    id: number,
    data: { subscriptionTier: string },
  ): Promise<void> {
    await api.put(`/api/v1/admin/tenants/${id}/tier`, data)
  },

  /**
   * Get tenant quotas and effective limits (admin)
   */
  async getQuotas(id: number): Promise<AdminTenantQuotasDTO> {
    return requireData(
      api.get<AdminTenantQuotasDTO>(`/api/v1/admin/tenants/${id}/quotas`),
      "Failed to fetch tenant quotas",
    )
  },

  /**
   * Update tenant quotas (admin)
   */
  async updateQuotas(
    id: number,
    data: TenantQuotaOverridesDTO & { maxMembers?: number | null },
  ): Promise<AdminTenantQuotasDTO> {
    return requireData(
      api.put<AdminTenantQuotasDTO>(`/api/v1/admin/tenants/${id}/quotas`, data),
      "Failed to update tenant quotas",
    )
  },
}

/**
 * Admin API for managing discount codes
 */
export const adminDiscountCodesApi = {
  async list(): Promise<DiscountCodeDTO[]> {
    return getList<DiscountCodeDTO>("/api/v1/admin/discount-codes")
  },

  async create(data: CreateDiscountCodeDTO): Promise<DiscountCodeDTO> {
    return requireData(
      api.post<DiscountCodeDTO>("/api/v1/admin/discount-codes", data),
      "Failed to create discount code",
    )
  },

  async update(id: number, data: UpdateDiscountCodeDTO): Promise<DiscountCodeDTO> {
    return requireData(
      api.put<DiscountCodeDTO>(`/api/v1/admin/discount-codes/${id}`, data),
      "Failed to update discount code",
    )
  },

  async delete(id: number): Promise<void> {
    await api.delete(`/api/v1/admin/discount-codes/${id}`)
  },
}

/**
 * Admin API for managing coupons
 */
export const adminCouponsApi = {
  async list(): Promise<CouponDTO[]> {
    return getList<CouponDTO>("/api/v1/admin/coupons")
  },

  async create(data: CreateCouponDTO): Promise<CouponDTO> {
    return requireData(
      api.post<CouponDTO>("/api/v1/admin/coupons", data),
      "Failed to create coupon",
    )
  },

  async update(id: number, data: UpdateCouponDTO): Promise<CouponDTO> {
    return requireData(
      api.put<CouponDTO>(`/api/v1/admin/coupons/${id}`, data),
      "Failed to update coupon",
    )
  },

  async delete(id: number): Promise<void> {
    await api.delete(`/api/v1/admin/coupons/${id}`)
  },
}

export interface AuthTokenDTO {
  id: string;
  kind: string;
  name: string;
  scopes: string[];
  metadata: Record<string, unknown> | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface CreateAuthTokenInput {
  pluginId: string;
  kind: string;
  name: string;
  scopes: string[];
  expiresAt?: string;
}

function authTokenQuery({ pluginId, kind }: { pluginId: string; kind?: string }): string {
  return new URLSearchParams({ pluginId, ...(kind ? { kind } : {}) }).toString()
}

export const authTokensApi = {
  async list(params: { pluginId: string; kind?: string }): Promise<AuthTokenDTO[]> {
    return getList<AuthTokenDTO>(`/api/v1/auth-tokens?${authTokenQuery(params)}`)
  },

  async create(input: CreateAuthTokenInput): Promise<{
    token: AuthTokenDTO;
    tokenValue: string;
  }> {
    return requireData(
      api.post<{ token: AuthTokenDTO; tokenValue: string }>("/api/v1/auth-tokens", input),
      "Failed to create token",
    )
  },

  async revoke(
    id: string,
    params: { pluginId: string; kind?: string },
  ): Promise<void> {
    await api.delete(`/api/v1/auth-tokens/${id}?${authTokenQuery(params)}`)
  },
}

