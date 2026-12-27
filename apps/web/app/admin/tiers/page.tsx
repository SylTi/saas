"use client"

import { useState } from "react"
import { adminBillingApi } from "@/lib/api"
import { getErrorMessage } from "@/lib/api-error"
import { useLoad } from "@/lib/use-load"
import { useMutation } from "@/lib/use-mutation"
import { EmptyTableRow } from "@/components/empty-table-row"
import { LoadError } from "@/components/load-error"
import { PageSpinner } from "@/components/page-spinner"
import { useI18n } from "@/contexts/i18n-context"
import type { AdminSubscriptionTierDTO } from "@saas/shared"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@saas/ui/table"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@saas/ui/card"
import { Button } from "@saas/ui/button"
import { Badge } from "@saas/ui/badge"
import { Input } from "@saas/ui/input"
import { Label } from "@saas/ui/label"
import { Textarea } from "@saas/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@saas/ui/dialog"
import { Plus, Pencil, Trash2 } from "lucide-react"
import { toast } from "sonner"

type TierFormState = {
  slug: string;
  name: string;
  level: string;
  maxTeamMembers: string;
  priceMonthly: string;
  yearlyDiscountPercent: string;
  /** Default quotas by key; an empty one has no default */
  quotas: Record<string, string>;
  features: string;
  isActive: boolean;
  /** Plugins the tier includes itself */
  plugins: string[];
};

const defaultFormState: TierFormState = {
  slug: "",
  name: "",
  level: "",
  maxTeamMembers: "",
  priceMonthly: "",
  yearlyDiscountPercent: "",
  quotas: {},
  features: "",
  isActive: true,
  plugins: [],
}

const quotaFields = [
  {
    key: "maxPendingInvitations",
    snakeKey: "max_pending_invitations",
    inputId: "tier-quota-pending",
    labelKey: "adminTiers.maxPendingInvitations",
    errorKey: "adminTiers.maxPendingInvitationsValidation",
  },
  {
    key: "maxAuthTokensPerTenant",
    snakeKey: "max_auth_tokens_per_tenant",
    inputId: "tier-quota-tenant-tokens",
    labelKey: "adminTiers.maxTokensPerTenant",
    errorKey: "adminTiers.maxTokensPerTenantValidation",
  },
  {
    key: "maxAuthTokensPerUser",
    snakeKey: "max_auth_tokens_per_user",
    inputId: "tier-quota-user-tokens",
    labelKey: "adminTiers.maxTokensPerUser",
    errorKey: "adminTiers.maxTokensPerUserValidation",
  },
]

function readQuotaValue(source: Record<string, unknown>, camelKey: string, snakeKey: string): string {
  const raw = source[camelKey] ?? source[snakeKey]
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) {
    return String(raw)
  }
  return ""
}

/** Replace the default quotas of the features, and keep the quotas this page does not know. */
function withQuotas(
  features: Record<string, unknown>,
  defaults: Record<string, number>,
): Record<string, unknown> {
  const { quotas: current } = features
  const quotas: Record<string, unknown> =
    current && typeof current === "object" && !Array.isArray(current) ? { ...current } : {}
  for (const { key, snakeKey } of quotaFields) {
    delete quotas[key]
    delete quotas[snakeKey]
  }
  Object.assign(quotas, defaults)
  const next: Record<string, unknown> = { ...features, quotas }
  if (Object.keys(quotas).length === 0) {
    delete next.quotas
  }
  return next
}

export default function AdminTiersPage(): React.ReactElement {
  const { t } = useI18n("skeleton")
  const { data: tiers, error: loadError, isLoading, reload } = useLoad("tiers", () =>
    adminBillingApi.listTiers(),
  )
  const { data: tierPlugins } = useLoad("tier-plugins", () => adminBillingApi.listTierPlugins())
  const { pending, mutate } = useMutation<number>(reload)
  const isSaving = pending !== null
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingTier, setEditingTier] = useState<AdminSubscriptionTierDTO | null>(null)
  const [formData, setFormData] = useState<TierFormState>(defaultFormState)

  const resetForm = (): void => {
    setFormData(defaultFormState)
    setEditingTier(null)
  }

  const openCreateDialog = (): void => {
    resetForm()
    setIsDialogOpen(true)
  }

  const openEditDialog = (tier: AdminSubscriptionTierDTO): void => {
    const quotaSource =
      tier.features &&
      typeof tier.features === "object" &&
      !Array.isArray(tier.features) &&
      tier.features.quotas &&
      typeof tier.features.quotas === "object" &&
      !Array.isArray(tier.features.quotas)
        ? (tier.features.quotas as Record<string, unknown>)
        : {}

    setEditingTier(tier)
    setFormData({
      slug: tier.slug,
      name: tier.name,
      level: String(tier.level),
      maxTeamMembers: tier.maxTeamMembers?.toString() ?? "",
      priceMonthly: tier.priceMonthly?.toString() ?? "",
      yearlyDiscountPercent: tier.yearlyDiscountPercent?.toString() ?? "",
      quotas: Object.fromEntries(
        quotaFields.map(({ key, snakeKey }) => [key, readQuotaValue(quotaSource, key, snakeKey)]),
      ),
      features: tier.features ? JSON.stringify(tier.features, null, 2) : "",
      isActive: tier.isActive,
      plugins: tier.plugins,
    })
    setIsDialogOpen(true)
  }

  const buildPayload = (allowNullFeatures: boolean): {
    slug?: string;
    name?: string;
    level: number;
    maxTeamMembers?: number | null;
    priceMonthly?: number | null;
    yearlyDiscountPercent?: number | null;
    features?: Record<string, unknown> | null;
    isActive?: boolean;
    plugins: string[];
  } | null => {
    // Number("") is 0, the level of tenants that do not pay
    if (!formData.level.trim()) {
      toast.error(t("adminTiers.levelRequired"))
      return null
    }

    let features: Record<string, unknown> | null | undefined
    if (!formData.features.trim()) {
      features = allowNullFeatures ? null : undefined
    } else {
      try {
        const parsed = JSON.parse(formData.features)
        if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
          toast.error(t("adminTiers.featuresMustBeJsonObject"))
          return null
        }
        features = parsed as Record<string, unknown>
      } catch {
        toast.error(t("adminTiers.featuresMustBeValidJson"))
        return null
      }
    }

    const quotaDefaults: Record<string, number> = {}
    for (const { key, errorKey } of quotaFields) {
      const input = formData.quotas[key]?.trim()
      if (!input) {
        continue
      }
      const value = Number(input)
      if (!Number.isInteger(value) || value < 1) {
        toast.error(t(errorKey))
        return null
      }
      quotaDefaults[key] = value
    }

    const nextFeatures = withQuotas(features ?? {}, quotaDefaults)
    if (Object.keys(nextFeatures).length > 0) {
      features = nextFeatures
    } else {
      features = allowNullFeatures ? null : undefined
    }

    return {
      slug: formData.slug.trim() || undefined,
      name: formData.name.trim() || undefined,
      level: Number(formData.level),
      maxTeamMembers: formData.maxTeamMembers
        ? Number(formData.maxTeamMembers)
        : null,
      priceMonthly: formData.priceMonthly ? Number(formData.priceMonthly) : null,
      yearlyDiscountPercent: formData.yearlyDiscountPercent
        ? Number(formData.yearlyDiscountPercent)
        : null,
      features,
      isActive: formData.isActive,
      plugins: formData.plugins,
    }
  }

  const handleSubmit = async (): Promise<void> => {
    const payload = buildPayload(!!editingTier)
    if (!payload) {
      return
    }

    let request: () => Promise<unknown>
    if (editingTier) {
      request = () => adminBillingApi.updateTier(editingTier.id, payload)
    } else {
      const { slug, name } = payload
      if (!slug || !name) {
        toast.error(t("adminTiers.slugNameRequired"))
        return
      }
      request = () =>
        adminBillingApi.createTier({
          slug,
          name,
          level: payload.level,
          maxTeamMembers: payload.maxTeamMembers ?? undefined,
          priceMonthly: payload.priceMonthly ?? undefined,
          yearlyDiscountPercent: payload.yearlyDiscountPercent ?? undefined,
          features: payload.features ?? undefined,
          isActive: payload.isActive ?? true,
          plugins: payload.plugins,
        })
    }

    await mutate(editingTier?.id ?? -1, {
      request,
      success: t(editingTier ? "adminTiers.updateSuccess" : "adminTiers.createSuccess"),
      error: t("adminTiers.saveError"),
      onSuccess: () => {
        setIsDialogOpen(false)
        resetForm()
      },
    })
  }

  const handleToggleActive = async (tier: AdminSubscriptionTierDTO): Promise<void> => {
    await mutate(tier.id, {
      request: () => adminBillingApi.updateTier(tier.id, { isActive: !tier.isActive }),
      success: t(tier.isActive ? "adminTiers.disabledSuccess" : "adminTiers.enabledSuccess"),
      error: t("adminTiers.updateError"),
    })
  }

  const handleDelete = async (tier: AdminSubscriptionTierDTO): Promise<void> => {
    if (!confirm(t("adminTiers.confirmDelete", { name: tier.name }))) {
      return
    }

    await mutate(tier.id, {
      request: () => adminBillingApi.deleteTier(tier.id),
      success: t("adminTiers.deleteSuccess"),
      error: t("adminTiers.deleteError"),
    })
  }

  // Plugins that the edited tier includes through a tier of a lower level
  const inheritedFrom = new Map(
    (editingTier?.inheritedPlugins ?? []).map(({ pluginId, fromTier }) => [pluginId, fromTier.name]),
  )

  const togglePlugin = (pluginId: string, checked: boolean): void => {
    setFormData((prev) => ({
      ...prev,
      plugins: checked
        ? [...prev.plugins, pluginId]
        : prev.plugins.filter((id) => id !== pluginId),
    }))
  }

  if (isLoading) {
    return <PageSpinner />
  }

  if (!tiers) {
    return (
      <LoadError
        message={getErrorMessage(loadError, t("adminTiers.fetchError"))}
        onRetry={reload}
      />
    )
  }

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>{t("adminTiers.title")}</CardTitle>
              <CardDescription>
                {t("adminTiers.description")}
              </CardDescription>
            </div>
            <Button onClick={openCreateDialog}>
              <Plus className="h-4 w-4 mr-2" />
              {t("adminTiers.newTier")}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("adminTiers.tableName")}</TableHead>
                <TableHead>{t("adminTiers.tableSlug")}</TableHead>
                <TableHead>{t("adminTiers.tableLevel")}</TableHead>
                <TableHead>{t("adminTiers.tableTeamLimit")}</TableHead>
                <TableHead>{t("adminTiers.tablePriceMonthly")}</TableHead>
                <TableHead>{t("adminTiers.tableDiscount")}</TableHead>
                <TableHead>{t("adminTiers.tableStatus")}</TableHead>
                <TableHead className="text-right">{t("adminTiers.tableActions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tiers.length === 0 ? (
                <EmptyTableRow colSpan={8}>{t("adminTiers.noTiers")}</EmptyTableRow>
              ) : (
                tiers.map((tier) => (
                  <TableRow key={tier.id}>
                    <TableCell className="font-medium">{tier.name}</TableCell>
                    <TableCell className="font-mono text-sm">{tier.slug}</TableCell>
                    <TableCell>{tier.level}</TableCell>
                    <TableCell>{tier.maxTeamMembers ?? t("adminTiers.notAvailable")}</TableCell>
                    <TableCell>{tier.priceMonthly ?? t("adminTiers.notAvailable")}</TableCell>
                    <TableCell>{tier.yearlyDiscountPercent ?? t("adminTiers.notAvailable")}</TableCell>
                    <TableCell>
                      <Badge variant={tier.isActive ? "default" : "outline"}>
                        {tier.isActive ? t("adminTiers.active") : t("adminTiers.inactive")}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => openEditDialog(tier)}
                          disabled={isSaving}
                        >
                          <Pencil className="h-4 w-4 mr-1" />
                          {t("adminTiers.edit")}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleDelete(tier)}
                          disabled={isSaving}
                        >
                          <Trash2 className="h-4 w-4 mr-1" />
                          {t("adminTiers.delete")}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleToggleActive(tier)}
                          disabled={isSaving}
                        >
                          {tier.isActive ? t("adminTiers.disable") : t("adminTiers.enable")}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="max-w-2xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
          <DialogHeader>
            <DialogTitle>{editingTier ? t("adminTiers.editTier") : t("adminTiers.createTier")}</DialogTitle>
            <DialogDescription>
              {t("adminTiers.dialogDescription")}
            </DialogDescription>
          </DialogHeader>
          {/* The fields scroll between the header and the footer, which stay on screen */}
          <div className="-mx-6 -my-1 grid gap-4 overflow-y-auto px-6 py-1">
            <div className="grid gap-2">
              <Label htmlFor="tier-name">{t("adminTiers.fieldName")}</Label>
              <Input
                id="tier-name"
                value={formData.name}
                onChange={(event) =>
                  setFormData((prev) => ({ ...prev, name: event.target.value }))
                }
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="tier-slug">{t("adminTiers.fieldSlug")}</Label>
              <Input
                id="tier-slug"
                value={formData.slug}
                onChange={(event) =>
                  setFormData((prev) => ({ ...prev, slug: event.target.value }))
                }
                disabled={!!editingTier}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="tier-level">{t("adminTiers.fieldLevel")}</Label>
              <Input
                id="tier-level"
                type="number"
                value={formData.level}
                onChange={(event) =>
                  setFormData((prev) => ({ ...prev, level: event.target.value }))
                }
              />
            </div>
            <div className="grid gap-2 md:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="tier-team-limit">{t("adminTiers.fieldMaxTeamMembers")}</Label>
                <Input
                  id="tier-team-limit"
                  type="number"
                  value={formData.maxTeamMembers}
                  onChange={(event) =>
                    setFormData((prev) => ({
                      ...prev,
                      maxTeamMembers: event.target.value,
                    }))
                  }
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="tier-price-monthly">{t("adminTiers.fieldPriceMonthly")}</Label>
                <Input
                  id="tier-price-monthly"
                  type="number"
                  value={formData.priceMonthly}
                  onChange={(event) =>
                    setFormData((prev) => ({
                      ...prev,
                      priceMonthly: event.target.value,
                    }))
                  }
                />
              </div>
            </div>
            <div className="grid gap-2 md:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="tier-discount">{t("adminTiers.fieldYearlyDiscount")}</Label>
                <Input
                  id="tier-discount"
                  type="number"
                  value={formData.yearlyDiscountPercent}
                  onChange={(event) =>
                    setFormData((prev) => ({
                      ...prev,
                      yearlyDiscountPercent: event.target.value,
                    }))
                  }
                />
              </div>
              <div className="flex items-center gap-2 pt-6">
                <input
                  id="tier-active"
                  type="checkbox"
                  checked={formData.isActive}
                  onChange={(event) =>
                    setFormData((prev) => ({
                      ...prev,
                      isActive: event.target.checked,
                    }))
                  }
                />
                <Label htmlFor="tier-active">{t("adminTiers.active")}</Label>
              </div>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="tier-features">{t("adminTiers.fieldFeaturesJson")}</Label>
              <p className="text-xs text-muted-foreground">
                {t("adminTiers.featuresHint")}
              </p>
              <div className="grid gap-2 md:grid-cols-3">
                {quotaFields.map(({ key, inputId, labelKey }) => (
                  <div key={key} className="grid gap-2">
                    <Label htmlFor={inputId}>{t(labelKey)}</Label>
                    <Input
                      id={inputId}
                      type="number"
                      min={1}
                      placeholder={t("adminTiers.noDefault")}
                      value={formData.quotas[key] ?? ""}
                      onChange={(event) =>
                        setFormData((prev) => ({
                          ...prev,
                          quotas: { ...prev.quotas, [key]: event.target.value },
                        }))
                      }
                    />
                  </div>
                ))}
              </div>
              <Textarea
                id="tier-features"
                rows={6}
                value={formData.features}
                onChange={(event) =>
                  setFormData((prev) => ({ ...prev, features: event.target.value }))
                }
                placeholder={t("adminTiers.featuresPlaceholder")}
              />
            </div>
            <fieldset className="grid gap-2">
              <legend className="text-sm font-medium">{t("adminTiers.fieldPlugins")}</legend>
              <p className="text-xs text-muted-foreground">{t("adminTiers.pluginsHint")}</p>
              {!tierPlugins?.length ? (
                <p className="text-sm text-muted-foreground">{t("adminTiers.noPlugins")}</p>
              ) : (
                tierPlugins.map(({ pluginId, displayName }) => {
                  const inheritedTier = inheritedFrom.get(pluginId)
                  const inputId = `tier-plugin-${pluginId}`
                  return (
                    <div key={pluginId} className="flex items-center gap-2">
                      <input
                        id={inputId}
                        type="checkbox"
                        checked={inheritedTier !== undefined || formData.plugins.includes(pluginId)}
                        disabled={inheritedTier !== undefined}
                        onChange={(event) => togglePlugin(pluginId, event.target.checked)}
                      />
                      <Label htmlFor={inputId}>{displayName}</Label>
                      {inheritedTier !== undefined && (
                        <span className="text-xs text-muted-foreground">
                          {t("adminTiers.pluginInherited", { tier: inheritedTier })}
                        </span>
                      )}
                    </div>
                  )
                })
              )}
            </fieldset>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setIsDialogOpen(false)}
              disabled={isSaving}
            >
              {t("adminTiers.cancel")}
            </Button>
            <Button onClick={handleSubmit} disabled={isSaving}>
              {isSaving ? t("adminTiers.saving") : t("adminTiers.saveTier")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
