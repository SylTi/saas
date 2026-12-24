"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { adminTenantsApi, adminBillingApi } from "@/lib/api"
import { getErrorMessage, toastApiError } from "@/lib/api-error"
import { formatDateTime, formatMoney } from "@/lib/format"
import { useLeaveAdminWhenRefused } from "@/lib/use-leave-admin"
import { useLoad } from "@/lib/use-load"
import { EmptyTableRow } from "@/components/empty-table-row"
import { LoadError } from "@/components/load-error"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { PaginationControls } from "@/components/pagination-controls"
import { useAuth } from "@/contexts/auth-context"
import { useI18n } from "@/contexts/i18n-context"
import { Badge } from "@saas/ui/badge"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@saas/ui/table"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@saas/ui/card"
import { Button } from "@saas/ui/button"
import { Input } from "@saas/ui/input"
import { Label } from "@saas/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@saas/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@saas/ui/dialog"
import { toast } from "sonner"
import type {
  AdminTenantDTO,
  AdminTenantQuotasDTO,
  PaginatedResponse,
  SubscriptionTierDTO,
} from "@saas/shared"
import { Loader2, SlidersHorizontal } from "lucide-react"

const quotaFields = [
  {
    field: "maxMembers",
    limit: "members",
    inputId: "quota-max-members",
    labelKey: "adminTenants.maxMembers",
  },
  {
    field: "maxPendingInvitations",
    limit: "pendingInvitations",
    inputId: "quota-max-invitations",
    labelKey: "adminTenants.maxPendingInvitations",
  },
  {
    field: "maxAuthTokensPerTenant",
    limit: "authTokensPerTenant",
    inputId: "quota-max-tenant-tokens",
    labelKey: "adminTenants.maxTokensPerTenant",
  },
  {
    field: "maxAuthTokensPerUser",
    limit: "authTokensPerUser",
    inputId: "quota-max-user-tokens",
    labelKey: "adminTenants.maxTokensPerUser",
  },
] as const

type TierOption = Pick<SubscriptionTierDTO, "slug" | "name" | "level">

interface TenantsPageData {
  tenants: PaginatedResponse<AdminTenantDTO>
  tiers: SubscriptionTierDTO[]
}

async function loadTenantsPage(page: number): Promise<TenantsPageData> {
  const [tenants, tiers] = await Promise.all([
    adminTenantsApi.listPage(page),
    adminBillingApi.listTiers(),
  ])
  return { tenants, tiers }
}

export default function AdminTenantsPage(): React.ReactElement {
  const { locale, t } = useI18n("skeleton")
  const router = useRouter()
  const { user, refreshUser } = useAuth()
  const [page, setPage] = useState(1)
  const { data, error: loadError, isLoading, reload } = useLoad(page, () => loadTenantsPage(page))
  useLeaveAdminWhenRefused(loadError)
  const [tierChange, setTierChange] = useState<{
    tenant: AdminTenantDTO
    tier: TierOption
  } | null>(null)
  const [actionLoading, setActionLoading] = useState<number | null>(null)
  const [quotaDialogOpen, setQuotaDialogOpen] = useState(false)
  const [quotaLoading, setQuotaLoading] = useState(false)
  const [quotaSaving, setQuotaSaving] = useState(false)
  const [selectedTenant, setSelectedTenant] = useState<AdminTenantDTO | null>(null)
  const [selectedTenantQuotas, setSelectedTenantQuotas] =
    useState<AdminTenantQuotasDTO | null>(null)
  const [quotaForm, setQuotaForm] = useState({
    maxMembers: "",
    maxPendingInvitations: "",
    maxAuthTokensPerTenant: "",
    maxAuthTokensPerUser: "",
  })

  async function handleUpdateTier(tenantId: number, tier: string): Promise<void> {
    setActionLoading(tenantId)
    try {
      await adminTenantsApi.updateTier(tenantId, { subscriptionTier: tier })
      toast.success(t("adminTenants.tierUpdateSuccess"))
      await reload()

      // Keep the current session in sync if its active tenant tier changed.
      if (user?.currentTenantId === tenantId) {
        await refreshUser()
        router.refresh()
      }
    } catch (error) {
      toastApiError(error, t("adminTenants.tierUpdateError"))
    } finally {
      setActionLoading(null)
    }
  }

  async function openQuotaDialog(tenant: AdminTenantDTO): Promise<void> {
    setSelectedTenant(tenant)
    setQuotaDialogOpen(true)
    setQuotaLoading(true)
    setSelectedTenantQuotas(null)

    try {
      const quotaData = await adminTenantsApi.getQuotas(tenant.id)
      setSelectedTenantQuotas(quotaData)
      setQuotaForm({
        maxMembers: quotaData.maxMembers?.toString() ?? "",
        maxPendingInvitations:
          quotaData.quotaOverrides.maxPendingInvitations?.toString() ?? "",
        maxAuthTokensPerTenant:
          quotaData.quotaOverrides.maxAuthTokensPerTenant?.toString() ?? "",
        maxAuthTokensPerUser:
          quotaData.quotaOverrides.maxAuthTokensPerUser?.toString() ?? "",
      })
    } catch (error) {
      toastApiError(error, t("adminTenants.loadQuotasError"))
      setQuotaDialogOpen(false)
      setSelectedTenant(null)
    } finally {
      setQuotaLoading(false)
    }
  }

  async function handleSaveQuotas(): Promise<void> {
    if (!selectedTenant) {
      return
    }

    try {
      setQuotaSaving(true)
      const payload = {
        maxMembers: normalizeLimitInput(quotaForm.maxMembers),
        maxPendingInvitations: normalizeLimitInput(quotaForm.maxPendingInvitations),
        maxAuthTokensPerTenant: normalizeLimitInput(quotaForm.maxAuthTokensPerTenant),
        maxAuthTokensPerUser: normalizeLimitInput(quotaForm.maxAuthTokensPerUser),
      }

      const updated = await adminTenantsApi.updateQuotas(selectedTenant.id, payload)
      setSelectedTenantQuotas(updated)
      void reload()
      toast.success(t("adminTenants.quotasUpdateSuccess"))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("adminTenants.quotasUpdateError"))
    } finally {
      setQuotaSaving(false)
    }
  }

  function getTierBadgeVariant(
    level: number,
  ): "default" | "secondary" | "outline" {
    if (level >= 2) return "default"
    if (level >= 1) return "secondary"
    return "outline"
  }

  function getTypeBadgeVariant(
    type: string,
  ): "default" | "secondary" | "outline" {
    return type === "personal" ? "outline" : "secondary"
  }

  function formatOptionalDate(value: string | null): string {
    return value ? formatDateTime(value, locale) : t("adminTenants.notAvailable")
  }

  function normalizeLimitInput(value: string): number | null {
    const trimmed = value.trim()
    if (!trimmed) {
      return null
    }
    const parsed = Number(trimmed)
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new Error(t("adminTenants.limitValidationError"))
    }
    return parsed
  }

  function formatLimit(limit: number | null | undefined): string {
    if (limit === null || limit === undefined) {
      return t("adminTenants.tierDefaultUnlimited")
    }
    return String(limit)
  }

  if (isLoading) {
    return (
      <div className="animate-pulse space-y-4">
        <div className="h-8 w-64 bg-muted rounded" />
        <div className="h-64 bg-muted rounded" />
      </div>
    )
  }

  if (!data) {
    return (
      <LoadError
        message={getErrorMessage(loadError, t("adminTenants.fetchError"))}
        onRetry={reload}
      />
    )
  }

  const { data: tenants, meta } = data.tenants
  // Only active tiers can be assigned. Without an active free tier, "free" means "no plan"
  const activeTiers = data.tiers.filter((tier) => tier.isActive)
  const inactiveTiers = data.tiers.filter((tier) => !tier.isActive)
  const hasFreeTier = activeTiers.some((tier) => tier.slug === "free")
  const noPlan = { slug: "free", name: t("adminTenants.noPlan"), level: 0 }
  const tierOptions: TierOption[] = [...(hasFreeTier ? [] : [noPlan]), ...activeTiers].sort(
    (a, b) => a.level - b.level,
  )

  /** A tenant can keep an inactive tier. That is not an option, so it must not select one */
  function selectedOption({ subscriptionTier, subscriptionTierName }: AdminTenantDTO): string {
    const keepsInactiveTier = inactiveTiers.some(
      ({ slug, name }) => slug === subscriptionTier && name === subscriptionTierName,
    )
    return keepsInactiveTier ? `inactive:${subscriptionTier}` : subscriptionTier
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t("adminTenants.title")}</CardTitle>
          <CardDescription>
            {t("adminTenants.description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("adminTenants.tableId")}</TableHead>
                <TableHead>{t("adminTenants.tableName")}</TableHead>
                <TableHead>{t("adminTenants.tableType")}</TableHead>
                <TableHead>{t("adminTenants.tableSlug")}</TableHead>
                <TableHead>{t("adminTenants.tableOwner")}</TableHead>
                <TableHead>{t("adminTenants.tableMembers")}</TableHead>
                <TableHead>{t("adminTenants.tableSubscription")}</TableHead>
                <TableHead>{t("adminTenants.tableBalance")}</TableHead>
                <TableHead>{t("adminTenants.tableExpires")}</TableHead>
                <TableHead>{t("adminTenants.tableCreated")}</TableHead>
                <TableHead>{t("adminTenants.tableQuotaOverrides")}</TableHead>
                <TableHead className="text-right">{t("adminTenants.tableActions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tenants.length === 0 ? (
                <EmptyTableRow colSpan={12}>{t("adminTenants.noTenants")}</EmptyTableRow>
              ) : (
                tenants.map((tenant) => (
                  <TableRow key={tenant.id}>
                  <TableCell className="font-mono text-sm">{tenant.id}</TableCell>
                  <TableCell className="font-medium">{tenant.name}</TableCell>
                  <TableCell>
                    <Badge variant={getTypeBadgeVariant(tenant.type)}>
                      {tenant.type}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-mono text-sm text-muted-foreground">
                    {tenant.slug}
                  </TableCell>
                  <TableCell>{tenant.ownerEmail || t("adminTenants.notAvailable")}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{tenant.memberCount}</Badge>
                  </TableCell>
                  <TableCell>
                    <Select
                      value={selectedOption(tenant)}
                      onValueChange={(value: string) => {
                        const tier = tierOptions.find(({ slug }) => slug === value)
                        if (tier) setTierChange({ tenant, tier })
                      }}
                      disabled={actionLoading === tenant.id}
                    >
                      <SelectTrigger
                        className="w-[140px]"
                        aria-label={t("adminTenants.tierOf", { tenant: tenant.name })}
                      >
                        <SelectValue>
                          {(() => {
                            const tierLevel = 
                              data.tiers.find(({ slug }) => slug === tenant.subscriptionTier)?.level ?? 0
                            return (
                              <Badge variant={getTierBadgeVariant(tierLevel)}>
                                {tenant.subscriptionTierName}
                              </Badge>
                            )
                          })()}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {tierOptions.map((tier) => (
                          <SelectItem key={tier.slug} value={tier.slug}>
                            <Badge variant={getTierBadgeVariant(tier.level)}>
                              {tier.name}
                            </Badge>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell>
                    {tenant.balance > 0 ? (
                      <Badge variant="secondary">
                        {formatMoney(tenant.balance, tenant.balanceCurrency, locale)}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">{t("adminTenants.notAvailable")}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatOptionalDate(tenant.subscriptionExpiresAt)}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatOptionalDate(tenant.createdAt)}
                  </TableCell>
                  <TableCell>
                    <div className="text-xs text-muted-foreground space-y-1">
                      <div>{t("adminTenants.quotaMembers", { value: formatLimit(tenant.maxMembers) })}</div>
                      <div>
                        {t("adminTenants.quotaPendingInvites", {
                          value: formatLimit(tenant.quotaOverrides?.maxPendingInvitations),
                        })}
                      </div>
                      <div>
                        {t("adminTenants.quotaTenantTokens", {
                          value: formatLimit(tenant.quotaOverrides?.maxAuthTokensPerTenant),
                        })}
                      </div>
                      <div>
                        {t("adminTenants.quotaUserTokens", {
                          value: formatLimit(tenant.quotaOverrides?.maxAuthTokensPerUser),
                        })}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openQuotaDialog(tenant)}
                      disabled={quotaLoading || quotaSaving}
                    >
                      <SlidersHorizontal className="h-4 w-4 mr-2" />
                      {t("adminTenants.limits")}
                    </Button>
                  </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          <PaginationControls meta={meta} onPageChange={setPage} />
        </CardContent>
      </Card>

      <ConfirmDialog
        open={tierChange !== null}
        title={t("adminTenants.tierConfirmTitle")}
        description={t("adminTenants.tierConfirmDescription", {
          tenant: tierChange?.tenant.name ?? "",
          tier: tierChange?.tier.name ?? "",
        })}
        confirmLabel={t("adminTenants.tierConfirmAction")}
        onConfirm={() =>
          tierChange && void handleUpdateTier(tierChange.tenant.id, tierChange.tier.slug)
        }
        onClose={() => setTierChange(null)}
      />

      <Dialog
        open={quotaDialogOpen}
        onOpenChange={(open) => {
          setQuotaDialogOpen(open)
          if (!open) {
            setSelectedTenant(null)
            setSelectedTenantQuotas(null)
          }
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {t("adminTenants.dialogTitle")}
              {selectedTenant ? ` - ${selectedTenant.name}` : ""}
            </DialogTitle>
            <DialogDescription>
              {t("adminTenants.dialogDescription")}
            </DialogDescription>
          </DialogHeader>

          {quotaLoading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
          ) : (
            <div className="grid gap-4">
              {quotaFields.map(({ field, limit, inputId, labelKey }) => (
                <div key={field} className="grid gap-2">
                  <Label htmlFor={inputId}>{t(labelKey)}</Label>
                  <Input
                    id={inputId}
                    inputMode="numeric"
                    placeholder={t("adminTenants.tierDefaultPlaceholder")}
                    value={quotaForm[field]}
                    onChange={(event) =>
                      setQuotaForm((prev) => ({ ...prev, [field]: event.target.value }))
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    {t("adminTenants.effective")}{" "}
                    {formatLimit(selectedTenantQuotas?.effectiveLimits[limit])}
                  </p>
                </div>
              ))}
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setQuotaDialogOpen(false)}
              disabled={quotaSaving}
            >
              {t("adminTenants.close")}
            </Button>
            <Button
              onClick={handleSaveQuotas}
              disabled={quotaLoading || quotaSaving}
            >
              {quotaSaving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              {t("adminTenants.saveLimits")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
