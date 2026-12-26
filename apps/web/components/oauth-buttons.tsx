"use client";

import { GoogleIcon, GitHubIcon } from "@/components/oauth-icons";
import { Button } from "@saas/ui/button";
import { Separator } from "@saas/ui/separator";
import { useI18n } from "@/contexts/i18n-context";
import { useOAuthProviders } from "@/contexts/oauth-providers-context";
import { oauthApi } from "@/lib/auth";

const providers = [
  { id: "google", name: "Google", Icon: GoogleIcon },
  { id: "github", name: "GitHub", Icon: GitHubIcon },
] as const;

interface OAuthButtonsProps {
  /** Page to open after the sign-in */
  redirectPath?: string;
}

/** The enabled sign-in providers, below the form of the login and register pages. */
export function OAuthButtons({ redirectPath }: OAuthButtonsProps): React.ReactElement | null {
  const { t } = useI18n("skeleton");
  const enabledProviders = useOAuthProviders();
  const shownProviders = providers.filter(({ id }) => enabledProviders.includes(id));

  if (shownProviders.length === 0) {
    return null;
  }

  return (
    <>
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

      <div className={`grid gap-3 ${shownProviders.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
        {shownProviders.map(({ id, name, Icon }) => (
          <Button
            key={id}
            type="button"
            variant="outline"
            onClick={() => {
              window.location.href = oauthApi.getRedirectUrl(id, redirectPath);
            }}
          >
            <Icon className="mr-2" />
            {name}
          </Button>
        ))}
      </div>
    </>
  );
}
