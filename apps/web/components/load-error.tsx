"use client"

import { useState } from "react"
import { Button } from "@saas/ui/button"
import { useI18n } from "@/contexts/i18n-context"

interface LoadErrorProps {
  message: string
  onRetry: () => Promise<void>
}

/** Shown in place of content that could not be loaded. */
export function LoadError({ message, onRetry }: LoadErrorProps): React.ReactElement {
  const { t } = useI18n("skeleton")
  const [isRetrying, setIsRetrying] = useState(false)

  const handleRetry = async (): Promise<void> => {
    setIsRetrying(true)
    await onRetry()
    setIsRetrying(false)
  }

  return (
    <div role="alert" className="flex flex-col items-center gap-4 px-4 py-8 text-center">
      <p className="text-sm text-destructive">{message}</p>
      <Button variant="outline" onClick={() => void handleRetry()} disabled={isRetrying}>
        {t("common.tryAgain")}
      </Button>
    </div>
  )
}
