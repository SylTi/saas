"use client";

import { useState, useEffect, useMemo } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "lucide-react";
import { GoogleIcon, GitHubIcon } from "@/components/oauth-icons";
import { Button } from "@saas/ui/button";
import { Input } from "@saas/ui/input";
import { Label } from "@saas/ui/label";
import { Alert, AlertDescription } from "@saas/ui/alert";
import { Separator } from "@saas/ui/separator";
import { useAuth } from "@/contexts/auth-context";
import { useI18n } from "@/contexts/i18n-context";
import { mfaApi, oauthApi } from "@/lib/auth";
import { getSafeRedirectPath } from "@/lib/safe-redirect";
import {
  disableMfaSchema,
  loginSchema,
  type DisableMfaFormData,
  type LoginFormData,
} from "@/lib/validations";

export default function LoginPage(): React.ReactElement {
  const { t } = useI18n("skeleton");
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login, refreshUser, isAuthenticated, isLoading: authLoading } = useAuth();
  // The API returns here when a sign-in with a provider fails. The query string can be
  // written by anyone, so its content is never displayed.
  const [error, setError] = useState<string | null>(
    searchParams.has("error") ? t("auth.oauth.refreshError") : null,
  );
  const [requiresMfa, setRequiresMfa] = useState(false);

  // Get safe callback URL from query params (supports both callbackUrl and returnTo)
  const redirectUrl = useMemo(() => {
    const callbackUrl = searchParams.get("callbackUrl");
    const returnTo = searchParams.get("returnTo");
    return getSafeRedirectPath(callbackUrl ?? returnTo, "/dashboard");
  }, [searchParams]);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
    mode: "onBlur",
  });

  // Set by the API after a sign-in with a provider, when the account has a second factor
  const isMfaChallenge = searchParams.get("mfaRequired") === "true";
  const challengeForm = useForm<DisableMfaFormData>({
    resolver: zodResolver(disableMfaSchema),
    mode: "onBlur",
  });

  // Redirect authenticated users to callback URL or dashboard
  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      router.push(redirectUrl);
    }
  }, [isAuthenticated, authLoading, router, redirectUrl]);

  const openSession = async (): Promise<void> => {
    const refreshedUser = await refreshUser();
    if (!refreshedUser) {
      setError(t("auth.login.sessionVerifyError"));
      return;
    }

    router.replace(redirectUrl);
    router.refresh();
  };

  const showError = (err: unknown): void => {
    const message = err instanceof Error ? err.message : "";
    setError(message || t("common.unexpectedError"));
  };

  const onSubmit = async (data: LoginFormData): Promise<void> => {
    try {
      setError(null);
      const result = await login(data.email, data.password, data.mfaCode);

      if (result.requiresMfa) {
        setRequiresMfa(true);
        return;
      }

      await openSession();
    } catch (err) {
      showError(err);
    }
  };

  const onSubmitChallenge = async (data: DisableMfaFormData): Promise<void> => {
    try {
      setError(null);
      await mfaApi.challenge(data.code);
      await openSession();
    } catch (err) {
      showError(err);
    }
  };

  const handleOAuthLogin = (provider: "google" | "github"): void => {
    // Pass callbackUrl to OAuth flow so it can be restored after authentication
    const oauthUrl = oauthApi.getRedirectUrl(provider, redirectUrl);
    window.location.href = oauthUrl;
  };

  if (isMfaChallenge) {
    const { errors: challengeErrors, isSubmitting: isVerifying } = challengeForm.formState;

    return (
      <form
        onSubmit={challengeForm.handleSubmit(onSubmitChallenge)}
        className="space-y-6"
      >
        <h2 className="text-center text-3xl font-bold tracking-tight text-foreground">
          {t("auth.login.title")}
        </h2>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div>
          <Label htmlFor="challengeCode">{t("auth.login.mfaLabel")}</Label>
          <Input
            id="challengeCode"
            type="text"
            maxLength={11}
            autoComplete="one-time-code"
            placeholder={t("auth.login.mfaPlaceholder")}
            {...challengeForm.register("code")}
            className="mt-1"
          />
          {challengeErrors.code && (
            <p className="mt-1 text-sm text-destructive">
              {challengeErrors.code.message}
            </p>
          )}
        </div>
        <Button type="submit" className="w-full" disabled={isVerifying}>
          {isVerifying ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t("auth.login.signingIn")}
            </>
          ) : (
            t("auth.login.signInButton")
          )}
        </Button>
        <p className="text-center text-sm">
          <Link
            href="/login"
            className="font-medium text-primary hover:text-primary/80"
          >
            {t("auth.oauth.backToLogin")}
          </Link>
        </p>
      </form>
    );
  }

  return (
    <>
      <div className="text-center">
        <h2 className="text-3xl font-bold tracking-tight text-foreground">
          {t("auth.login.title")}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {t("auth.login.createAccountPrefix")}{" "}
          <Link
            href={redirectUrl.startsWith("/tenant/invite?")
              ? `/register?${new URLSearchParams({ returnTo: redirectUrl })}`
              : "/register"}
            className="font-medium text-primary hover:text-primary/80"
          >
            {t("auth.login.createAccountLink")}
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
            <Label htmlFor="email">{t("auth.login.emailLabel")}</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              required
              aria-required="true"
              {...register("email")}
              className="mt-1"
            />
            {errors.email && (
              <p className="mt-1 text-sm text-destructive">
                {errors.email.message}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="password">{t("auth.login.passwordLabel")}</Label>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              {...register("password")}
              className="mt-1"
            />
            {errors.password && (
              <p className="mt-1 text-sm text-destructive">
                {errors.password.message}
              </p>
            )}
          </div>

          {requiresMfa && (
            <div>
              <Label htmlFor="mfaCode">{t("auth.login.mfaLabel")}</Label>
              <Input
                id="mfaCode"
                type="text"
                maxLength={11}
                autoComplete="one-time-code"
                placeholder={t("auth.login.mfaPlaceholder")}
                {...register("mfaCode")}
                className="mt-1"
              />
              {errors.mfaCode && (
                <p className="mt-1 text-sm text-destructive">
                  {errors.mfaCode.message}
                </p>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between">
          <div className="text-sm">
            <Link
              href="/forgot-password"
              className="font-medium text-primary hover:text-primary/80"
            >
              {t("auth.login.forgotPassword")}
            </Link>
          </div>
        </div>

        <Button type="submit" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t("auth.login.signingIn")}
            </>
          ) : (
            t("auth.login.signInButton")
          )}
        </Button>

        <div className="relative">
          <div className="absolute inset-0 flex items-center">
            <Separator className="w-full" />
          </div>
          <div className="relative flex justify-center text-sm">
            <span className="bg-background px-2 text-muted-foreground">
              {t("auth.login.orContinueWith")}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => handleOAuthLogin("google")}
          >
            <GoogleIcon className="mr-2" />
            Google
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => handleOAuthLogin("github")}
          >
            <GitHubIcon className="mr-2" />
            GitHub
          </Button>
        </div>
      </form>
    </>
  );
}
