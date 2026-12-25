"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, Check, ChevronsUpDown, Plus, User } from "lucide-react";
import { Button } from "@saas/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@saas/ui/dropdown-menu";
import { useAuth } from "@/contexts/auth-context";
import { useI18n } from "@/contexts/i18n-context";
import { tenantsApi } from "@/lib/api";
import { toastApiError } from "@/lib/api-error";
import { useLoad } from "@/lib/use-load";
import { toast } from "sonner";

interface TenantSwitcherProps {
  className?: string;
}

export function TenantSwitcher({
  className,
}: TenantSwitcherProps): React.ReactElement | null {
  const { t } = useI18n("skeleton");
  const router = useRouter();
  const { user, refreshUser } = useAuth();
  const [isSwitching, setIsSwitching] = useState(false);

  // Creating or joining a workspace makes it the current one, so a change means a new list
  const { data, error, isLoading, reload } = useLoad(
    user ? `${user.id}:${user.currentTenantId}` : null,
    () => tenantsApi.list(),
  );
  const tenants = data ?? [];

  const handleSwitchTenant = async (tenantId: number): Promise<void> => {
    if (tenantId === user?.currentTenantId) return;

    setIsSwitching(true);
    try {
      await tenantsApi.switch(tenantId);
      await refreshUser();
      toast.success(t("tenantSwitcher.switchedWorkspace"));
      router.refresh();
    } catch (error) {
      toastApiError(error, t("tenantSwitcher.failedSwitchWorkspace"));
    } finally {
      setIsSwitching(false);
    }
  };

  const handleCreateTenant = (): void => {
    router.push("/tenant/new");
  };

  if (!user) {
    return null;
  }

  const currentTenant = tenants.find((t) => t.id === user.currentTenantId);
  const personalTenants = tenants.filter((t) => t.type === "personal");
  const teamTenants = tenants.filter((t) => t.type === "team");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          className={className}
          disabled={isLoading || isSwitching}
        >
          {currentTenant?.type === "personal" ? (
            <User className="mr-2 h-4 w-4" />
          ) : (
            <Building2 className="mr-2 h-4 w-4" />
          )}
          <span className="truncate max-w-[150px]">
            {currentTenant?.name || t("tenantSwitcher.selectWorkspace")}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[220px]">
        {error !== null && (
          <DropdownMenuItem onClick={() => void reload()} className="cursor-pointer text-destructive">
            {t("tenantSwitcher.loadError")}
          </DropdownMenuItem>
        )}

        {personalTenants.length > 0 && (
          <>
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t("tenantSwitcher.personal")}
            </DropdownMenuLabel>
            {personalTenants.map((tenant) => (
              <DropdownMenuItem
                key={tenant.id}
                onClick={() => handleSwitchTenant(tenant.id)}
                className="cursor-pointer"
              >
                <User className="mr-2 h-4 w-4" />
                <span className="truncate flex-1">{tenant.name}</span>
                <span className="shrink-0 text-muted-foreground">#{tenant.id}</span>
                {tenant.id === user.currentTenantId && (
                  <Check className="ml-2 h-4 w-4" />
                )}
              </DropdownMenuItem>
            ))}
          </>
        )}

        {teamTenants.length > 0 && (
          <>
            {personalTenants.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t("tenantSwitcher.teams")}
            </DropdownMenuLabel>
            {teamTenants.map((tenant) => (
              <DropdownMenuItem
                key={tenant.id}
                onClick={() => handleSwitchTenant(tenant.id)}
                className="cursor-pointer"
              >
                <Building2 className="mr-2 h-4 w-4" />
                <span className="truncate flex-1">{tenant.name}</span>
                <span className="shrink-0 text-muted-foreground">#{tenant.id}</span>
                {tenant.id === user.currentTenantId && (
                  <Check className="ml-2 h-4 w-4" />
                )}
              </DropdownMenuItem>
            ))}
          </>
        )}

        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={handleCreateTenant}
          className="cursor-pointer"
        >
          <Plus className="mr-2 h-4 w-4" />
          <span>{t("tenantSwitcher.createTeam")}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
