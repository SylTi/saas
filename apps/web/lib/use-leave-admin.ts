"use client"

import { useEffect } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { ApiError } from "@/lib/api"

/** Leave the admin pages when the API answers that the user may not see them. */
export function useLeaveAdminWhenRefused(error: unknown): void {
  const router = useRouter()

  useEffect(() => {
    if (error instanceof ApiError && (error.statusCode === 401 || error.statusCode === 403)) {
      toast.error(error.message)
      router.push("/dashboard")
    }
  }, [error, router])
}
