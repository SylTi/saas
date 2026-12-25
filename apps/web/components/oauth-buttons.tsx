"use client";

import { GoogleIcon, GitHubIcon } from "@/components/oauth-icons";
import { Button } from "@saas/ui/button";
import { Separator } from "@saas/ui/separator";
import { useI18n } from "@/contexts/i18n-context";
import { oauthApi } from "@/lib/auth";

const providers = [
  { id: "google", name: "Google", Icon: GoogleIcon },
  { id: "github", name: "GitHub", Icon: GitHubIcon },
] as const;

interface OAuthButtonsProps {
  /** Page to open after the sign-in */
  redirectPath?: string;
}

/** The sign-in providers, below the form of the login and register pages. */
export function OAuthButtons({ redirectPath }: OAuthButtonsProps): React.ReactElement {
  const { t } = useI18n("skeleton");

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

      <div className="grid grid-cols-2 gap-3">
        {providers.map(({ id, name, Icon }) => (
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
