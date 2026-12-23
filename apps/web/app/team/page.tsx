"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@saas/ui/card";
import { Button } from "@saas/ui/button";
import { Input } from "@saas/ui/input";
import { Badge } from "@saas/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@saas/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@saas/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@saas/ui/alert-dialog";
import { useAuth } from "@/contexts/auth-context";
import { useI18n } from "@/contexts/i18n-context";
import { tenantsApi, ApiError } from "@/lib/api";
import { getErrorMessage, toastApiError } from "@/lib/api-error";
import { formatDate } from "@/lib/format";
import { useLoad } from "@/lib/use-load";
import { LoadError } from "@/components/load-error";
import { toast } from "sonner";
import {
  Users,
  UserPlus,
  Mail,
  Trash2,
  Loader2,
  Crown,
  Shield,
  Clock,
  AlertCircle,
  Eye,
} from "lucide-react";
import {
  type TenantInvitationDTO,
  type TenantRole,
  type TenantWithMembersDTO,
  type UserDTO,
} from "@saas/shared";

interface TeamData {
  tenant: TenantWithMembersDTO;
  invitations: TenantInvitationDTO[];
}

async function loadTeam(tenantId: number): Promise<TeamData> {
  const [tenant, invitations] = await Promise.all([
    tenantsApi.get(tenantId),
    tenantsApi.getInvitations(tenantId).catch((error: unknown) => {
      // The API lets some roles see the members but not the invitations
      if (error instanceof ApiError && error.statusCode === 403) return [];
      throw error;
    }),
  ]);
  return { tenant, invitations };
}

function getRoleBadgeVariant(
  role: string,
): "default" | "secondary" | "destructive" | "outline" {
  switch (role) {
    case "owner":
      return "default";
    case "admin":
      return "secondary";
    default:
      return "outline";
  }
}

function formatQuota(limit: number | null, used: number): string {
  if (limit === null) {
    return `${used} / \u221e`;
  }
  return `${used} / ${limit}`;
}

function getMemberName(member: TenantWithMembersDTO["members"][number]): string {
  return member.user?.fullName || member.user?.email || "";
}

export default function TenantManagementPage(): React.ReactElement {
  const { user, isLoading } = useAuth();
  return (
    <TenantManagement
      key={`${user?.id}:${user?.currentTenantId}`}
      user={user}
      authLoading={isLoading}
    />
  );
}

function TenantManagement({ user, authLoading }: {
  user: UserDTO | null;
  authLoading: boolean;
}): React.ReactElement {
  const { locale, t } = useI18n("skeleton");
  const router = useRouter();
  const tenantId = user?.currentTenantId ?? null;
  const hasPaidTier = (user?.effectiveSubscriptionTier.level ?? 0) > 0;
  const isSignedOut = !authLoading && !user;
  const { data, error, isLoading, reload } = useLoad(
    hasPaidTier ? tenantId : null,
    () => loadTeam(tenantId!),
  );
  const statusCode = error instanceof ApiError ? error.statusCode : null;
  const mustSignIn = isSignedOut || statusCode === 401;
  const refusalKey = !tenantId
    ? "team.notPartOfTenant"
    : !hasPaidTier
      ? "team.requiresPaidTier"
      : statusCode === 403
        ? "team.permissionDenied"
        : null;
  const mustLeave = mustSignIn || refusalKey !== null;
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"admin" | "member" | "viewer">(
    "member",
  );
  const [isSending, setIsSending] = useState(false);
  const [updatingMemberId, setUpdatingMemberId] = useState<number | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (mustSignIn) {
      router.push("/login");
      return;
    }

    if (refusalKey) {
      toast.error(t(refusalKey));
      router.push("/dashboard");
    }
  }, [authLoading, mustSignIn, refusalKey, router, t]);

  const tenant = data?.tenant;

  const handleSendInvitation = async (): Promise<void> => {
    if (!inviteEmail.trim() || !tenant) return;

    setIsSending(true);
    try {
      const response = await tenantsApi.sendInvitation(tenant.id, {
        email: inviteEmail.trim(),
        role: inviteRole,
      });

      toast.success(t("team.invitationSent"));
      setInviteEmail("");
      setInviteRole("member");
      void reload();

      // Show invitation link for testing
      if (response.invitationLink) {
        console.log("Invitation link:", response.invitationLink);
      }
    } catch (error) {
      toastApiError(error, t("team.invitationSendError"));
    } finally {
      setIsSending(false);
    }
  };

  const handleCancelInvitation = async (
    invitationId: number,
  ): Promise<void> => {
    if (!tenant) return;

    try {
      await tenantsApi.cancelInvitation(tenant.id, invitationId);
      toast.success(t("team.invitationCancelled"));
      void reload();
    } catch (error) {
      toastApiError(error, t("team.invitationCancelError"));
    }
  };

  const handleRemoveMember = async (userId: number): Promise<void> => {
    if (!tenant) return;

    try {
      await tenantsApi.removeMember(tenant.id, userId);
      toast.success(t("team.memberRemoved"));
      void reload();
    } catch (error) {
      toastApiError(error, t("team.memberRemoveError"));
    }
  };

  const handleUpdateMemberRole = async (
    userId: number,
    role: TenantRole,
  ): Promise<void> => {
    if (!tenant) return;

    setUpdatingMemberId(userId);
    try {
      await tenantsApi.updateMemberRole(tenant.id, userId, { role });
      toast.success(t("team.memberRoleUpdated"));
      void reload();
    } catch (error) {
      toastApiError(error, t("team.memberRoleUpdateError"));
    } finally {
      setUpdatingMemberId(null);
    }
  };

  if (authLoading || isLoading) {
    return (
      <div className="container mx-auto py-8 px-4">
        <div className="flex items-center justify-center min-h-[400px]">
          <Loader2 className="h-8 w-8 animate-spin text-blue-600" />
        </div>
      </div>
    );
  }

  if (error !== null && !mustLeave) {
    return (
      <div className="container mx-auto py-8 px-4">
        <LoadError message={getErrorMessage(error, t("team.fetchError"))} onRetry={reload} />
      </div>
    );
  }

  if (mustLeave || !user || !data || !tenant) {
    return (
      <div className="container mx-auto py-8 px-4">
        <div className="flex flex-col items-center justify-center min-h-[400px] text-muted-foreground">
          <Loader2 className="h-8 w-8 animate-spin mb-4" />
          <p>{t("team.redirecting")}</p>
        </div>
      </div>
    );
  }

  const pendingInvitations = data.invitations.filter(
    (inv) => inv.status === "pending" && !inv.isExpired,
  );
  const userRole = tenant.members.find((member) => member.userId === user.id)?.role;
  const userIsOwner = userRole === "owner";
  const userIsAdmin = userIsOwner || userRole === "admin";

  return (
    <div className="container mx-auto py-8 px-4 max-w-4xl">
      <div className="mb-8">
        <div className="flex items-center gap-3 mb-2">
          <Users className="h-8 w-8 text-blue-600" />
          <h1 className="text-3xl font-bold">{tenant.name}</h1>
        </div>
        <p className="text-muted-foreground">
          {t("team.subtitle")}
        </p>
        <div className="flex items-center gap-2 mt-2">
          <Badge variant="secondary">
            {tenant.subscription?.tier.name ??
              user.effectiveSubscriptionTier.name}
          </Badge>
          <span className="text-sm text-muted-foreground">
            {t("team.memberCount", { count: tenant.members.length })}
          </span>
        </div>
      </div>

      {tenant.quotas && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>{t("team.quotasTitle")}</CardTitle>
            <CardDescription>
              {t("team.quotasDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="flex items-center justify-between rounded-md border p-3">
              <span className="text-sm text-muted-foreground">{t("team.membersLabel")}</span>
              <span className="font-medium">
                {formatQuota(tenant.quotas.members.limit, tenant.quotas.members.used)}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-md border p-3">
              <span className="text-sm text-muted-foreground">
                {t("team.pendingInvitationsLabel")}
              </span>
              <span className="font-medium">
                {formatQuota(
                  tenant.quotas.pendingInvitations.limit,
                  tenant.quotas.pendingInvitations.used,
                )}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-md border p-3">
              <span className="text-sm text-muted-foreground">
                {t("team.authTokensTenantLabel")}
              </span>
              <span className="font-medium">
                {formatQuota(
                  tenant.quotas.authTokensPerTenant.limit,
                  tenant.quotas.authTokensPerTenant.used,
                )}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-md border p-3">
              <span className="text-sm text-muted-foreground">
                {t("team.authTokensCurrentUserLabel")}
              </span>
              <span className="font-medium">
                {formatQuota(
                  tenant.quotas.authTokensPerUser.limit,
                  tenant.quotas.authTokensPerUser.used,
                )}
              </span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Invite New Member */}
      {userIsAdmin && (
        <Card className="mb-6">
          <CardHeader>
            <div className="flex items-center gap-2">
              <UserPlus className="h-5 w-5" />
              <CardTitle>{t("team.inviteTitle")}</CardTitle>
            </div>
            <CardDescription>
              {t("team.inviteDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col sm:flex-row gap-3">
              <Input
                type="email"
                aria-label={t("team.emailAddress")}
                placeholder={t("team.emailAddress")}
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                className="flex-1"
              />
              <Select
                value={inviteRole}
                onValueChange={(value: "admin" | "member" | "viewer") =>
                  setInviteRole(value)
                }
              >
                <SelectTrigger className="w-[140px]" aria-label={t("team.role")}>
                  <SelectValue placeholder={t("team.role")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="member">{t("team.roleMember")}</SelectItem>
                  <SelectItem value="viewer">{t("team.roleViewer")}</SelectItem>
                  <SelectItem value="admin">{t("team.roleAdmin")}</SelectItem>
                </SelectContent>
              </Select>
              <Button
                onClick={handleSendInvitation}
                disabled={isSending || !inviteEmail.trim()}
              >
                {isSending ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                ) : (
                  <Mail className="h-4 w-4 mr-2" />
                )}
                {t("team.sendInvite")}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Pending Invitations */}
      {userIsAdmin && pendingInvitations.length > 0 && (
        <Card className="mb-6">
          <CardHeader>
            <div className="flex items-center gap-2">
              <Clock className="h-5 w-5" />
              <CardTitle>{t("team.pendingInvitationsTitle")}</CardTitle>
            </div>
            <CardDescription>
              {t("team.pendingInvitationsCount", { count: pendingInvitations.length })}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("team.tableEmail")}</TableHead>
                  <TableHead>{t("team.tableRole")}</TableHead>
                  <TableHead>{t("team.tableExpires")}</TableHead>
                  <TableHead className="text-right">{t("team.tableActions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pendingInvitations.map((invitation) => (
                  <TableRow key={invitation.id}>
                    <TableCell className="font-medium">
                      {invitation.email}
                    </TableCell>
                    <TableCell>
                      <Badge variant={getRoleBadgeVariant(invitation.role)}>
                        {t(`team.role.${invitation.role}`, undefined, invitation.role)}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDate(invitation.expiresAt, locale)}
                    </TableCell>
                    <TableCell className="text-right">
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={t("team.cancelInvitationFor", { email: invitation.email })}
                          >
                            <Trash2 className="h-4 w-4 text-red-500" />
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>
                              {t("team.cancelInvitationTitle")}
                            </AlertDialogTitle>
                            <AlertDialogDescription>
                              {t("team.cancelInvitationDescription", { email: invitation.email })}
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>{t("team.keep")}</AlertDialogCancel>
                            <AlertDialogAction
                              onClick={() =>
                                handleCancelInvitation(invitation.id)
                              }
                              className="bg-red-600 hover:bg-red-700"
                            >
                              {t("team.cancelInvitationAction")}
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* Tenant Members */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5" />
            <CardTitle>{t("team.membersTitle")}</CardTitle>
          </div>
          <CardDescription>{t("team.currentMembersOf", { tenant: tenant.name })}</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("team.tableMember")}</TableHead>
                <TableHead>{t("team.tableRole")}</TableHead>
                <TableHead>{t("team.tableJoined")}</TableHead>
                {userIsAdmin && (
                  <TableHead className="text-right">{t("team.tableActions")}</TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {tenant.members.map((member) => (
                <TableRow key={member.id}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      {member.role === "owner" && (
                        <Crown className="h-4 w-4 text-yellow-500" />
                      )}
                      {member.role === "admin" && (
                        <Shield className="h-4 w-4 text-blue-500" />
                      )}
                      {member.role === "viewer" && (
                        <Eye className="h-4 w-4 text-slate-500" />
                      )}
                      <div>
                        <div className="font-medium">
                          {member.user?.fullName || t("team.unknownUser")}
                        </div>
                        <div className="text-sm text-muted-foreground">
                          {member.user?.email}
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={getRoleBadgeVariant(member.role)}>
                      {t(`team.role.${member.role}`, undefined, member.role)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatDate(member.createdAt, locale)}
                  </TableCell>
                  {userIsAdmin && (
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-2">
                        {userIsOwner &&
                          member.role !== "owner" &&
                          member.userId !== user.id && (
                            <Select
                              value={member.role}
                              onValueChange={(
                                value: "admin" | "member" | "viewer",
                              ) =>
                                handleUpdateMemberRole(
                                  member.userId,
                                  value as TenantRole,
                                )
                              }
                              disabled={updatingMemberId === member.userId}
                            >
                              <SelectTrigger
                                className="w-[130px] h-8"
                                aria-label={t("team.roleOf", { user: getMemberName(member) })}
                              >
                                <SelectValue placeholder={t("team.role")} />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="viewer">{t("team.roleViewer")}</SelectItem>
                                <SelectItem value="member">{t("team.roleMember")}</SelectItem>
                                <SelectItem value="admin">{t("team.roleAdmin")}</SelectItem>
                              </SelectContent>
                            </Select>
                          )}
                        {member.role !== "owner" && member.userId !== user.id && (
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={t("team.removeMemberNamed", { user: getMemberName(member) })}
                              >
                                <Trash2 className="h-4 w-4 text-red-500" />
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>{t("team.removeMemberTitle")}</AlertDialogTitle>
                                <AlertDialogDescription>
                                  {t("team.removeMemberDescription", { user: getMemberName(member) })}
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>{t("team.cancel")}</AlertDialogCancel>
                                <AlertDialogAction
                                  onClick={() =>
                                    handleRemoveMember(member.userId)
                                  }
                                  className="bg-red-600 hover:bg-red-700"
                                >
                                  {t("team.remove")}
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        )}
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Warning for non-admins */}
      {!userIsAdmin && (
        <Card className="mt-6 border-yellow-200 bg-yellow-50">
          <CardContent className="pt-6">
            <div className="flex items-center gap-2 text-yellow-800">
              <AlertCircle className="h-5 w-5" />
              <p>
                {t("team.readOnlyWarning")}
              </p>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
