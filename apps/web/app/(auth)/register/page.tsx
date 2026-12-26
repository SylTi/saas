"use client";

import { Suspense, useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "lucide-react";
import { OAuthButtons } from "@/components/oauth-buttons";
import { Button } from "@saas/ui/button";
import { Input } from "@saas/ui/input";
import { Label } from "@saas/ui/label";
import { Alert, AlertDescription } from "@saas/ui/alert";
import { useAuth } from "@/contexts/auth-context";
import { useI18n } from "@/contexts/i18n-context";
import { useHomePath } from "@/contexts/home-path-context";
import { authApi } from "@/lib/auth";
import { getErrorMessage } from "@/lib/api-error";
import { registerSchema, type RegisterFormData } from "@/lib/validations";

function RegisterForm(): React.ReactElement {
  const { t } = useI18n("skeleton");
  const router = useRouter();
  const homePath = useHomePath();
  const searchParams = useSearchParams();
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<{ joinedWorkspace: boolean } | null>(null);

  const returnTo = searchParams.get("returnTo");
  const invitationPrefix = "/tenant/invite?";
  const invitationToken = returnTo?.startsWith(invitationPrefix)
    ? new URLSearchParams(returnTo.slice(invitationPrefix.length)).get("token") || undefined
    : undefined;
  const invitationUrl = invitationToken
    ? `${invitationPrefix}${new URLSearchParams({ token: invitationToken })}`
    : undefined;
  const loginUrl = invitationUrl
    ? `/login?${new URLSearchParams({ returnTo: invitationUrl })}`
    : "/login";

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<RegisterFormData>({
    resolver: zodResolver(registerSchema),
    mode: "onBlur",
  });

  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      router.push(invitationUrl ?? homePath);
    }
  }, [isAuthenticated, authLoading, router, invitationUrl, homePath]);

  const onSubmit = async (data: RegisterFormData): Promise<void> => {
    try {
      setError(null);
      const account = await authApi.register({
        email: data.email,
        password: data.password,
        fullName: data.fullName,
        invitationToken,
      });
      setSuccess({ joinedWorkspace: Boolean(account?.joinedTenant) });
    } catch (err) {
      setError(getErrorMessage(err, t("common.unexpectedError")));
    }
  };

  if (success) {
    return (
      <>
        <div className="text-center">
          <h2 className="text-3xl font-bold tracking-tight text-foreground">
            {t("auth.register.checkEmailTitle")}
          </h2>
          <p className="mt-4 text-muted-foreground">
            {t("auth.register.checkEmailMessage")}
          </p>
          <Button className="mt-6" onClick={() => router.push(success.joinedWorkspace ? "/login" : loginUrl)}>
            {t("common.goToLogin")}
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="text-center">
        <h2 className="text-3xl font-bold tracking-tight text-foreground">
          {t("auth.register.title")}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {t("auth.register.alreadyHaveAccount")}{" "}
          <Link
            href={loginUrl}
            className="font-medium text-primary hover:text-primary/80"
          >
            {t("auth.register.signInLink")}
          </Link>
        </p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="mt-8 space-y-6">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-4">
          <div>
            <Label htmlFor="fullName">{t("auth.register.fullNameOptional")}</Label>
            <Input
              id="fullName"
              type="text"
              autoComplete="name"
              {...register("fullName")}
              className="mt-1"
            />
            {errors.fullName && (
              <p className="mt-1 text-sm text-destructive">
                {t(errors.fullName.message ?? "")}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="email">{t("auth.register.emailLabel")}</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              {...register("email")}
              className="mt-1"
            />
            {errors.email && (
              <p className="mt-1 text-sm text-destructive">
                {t(errors.email.message ?? "")}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="password">{t("auth.register.passwordLabel")}</Label>
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              {...register("password")}
              className="mt-1"
            />
            {errors.password && (
              <p className="mt-1 text-sm text-destructive">
                {t(errors.password.message ?? "")}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="passwordConfirmation">{t("auth.register.confirmPasswordLabel")}</Label>
            <Input
              id="passwordConfirmation"
              type="password"
              autoComplete="new-password"
              {...register("passwordConfirmation")}
              className="mt-1"
            />
            {errors.passwordConfirmation && (
              <p className="mt-1 text-sm text-destructive">
                {t(errors.passwordConfirmation.message ?? "")}
              </p>
            )}
          </div>
        </div>

        <Button type="submit" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t("auth.register.creatingAccount")}
            </>
          ) : (
            t("auth.register.createAccountButton")
          )}
        </Button>

        <OAuthButtons redirectPath={invitationUrl} />
      </form>
    </>
  );
}

export default function RegisterPage(): React.ReactElement {
  return (
    <Suspense fallback={<Loader2 className="mx-auto h-6 w-6 animate-spin text-primary" />}>
      <RegisterForm />
    </Suspense>
  );
}
