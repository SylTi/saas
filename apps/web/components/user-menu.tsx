"use client";

import { useRouter } from "next/navigation";
import {
  User,
  Settings,
  LogOut,
  Shield,
  LayoutDashboard,
  Users,
  UsersRound,
} from "lucide-react";
import { DropdownMenuItem, DropdownMenuSeparator } from "@saas/ui/dropdown-menu";
import { UserMenuFrame } from "@/components/user-menu-frame";
import { useAuth } from "@/contexts/auth-context";
import { useI18n } from "@/contexts/i18n-context";

export function UserMenu(): React.ReactElement {
  const router = useRouter();
  const { user, logout } = useAuth();
  const { t } = useI18n("skeleton");

  if (!user) {
    return <></>;
  }

  const handleLogout = async (): Promise<void> => {
    await logout();
    router.push("/login");
  };

  return (
    <UserMenuFrame user={user}>
      <DropdownMenuItem onClick={() => router.push("/dashboard")}>
        <LayoutDashboard className="mr-2 h-4 w-4" />
        <span>{t("user.dashboard")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => router.push("/profile")}>
        <User className="mr-2 h-4 w-4" />
        <span>{t("user.profile")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => router.push("/profile/security")}>
        <Shield className="mr-2 h-4 w-4" />
        <span>{t("user.security")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => router.push("/profile/settings")}>
        <Settings className="mr-2 h-4 w-4" />
        <span>{t("user.settings")}</span>
      </DropdownMenuItem>
      {user.currentTenantId && user.effectiveSubscriptionTier.level > 0 && (
        <DropdownMenuItem onClick={() => router.push("/team")}>
          <UsersRound className="mr-2 h-4 w-4" />
          <span>{t("user.team")}</span>
        </DropdownMenuItem>
      )}
      {user.role === "admin" && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => router.push("/admin/dashboard")}>
            <Users className="mr-2 h-4 w-4" />
            <span>{t("user.adminPanel")}</span>
          </DropdownMenuItem>
        </>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={handleLogout}>
        <LogOut className="mr-2 h-4 w-4" />
        <span>{t("user.logout")}</span>
      </DropdownMenuItem>
    </UserMenuFrame>
  );
}
