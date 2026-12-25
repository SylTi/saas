import { toast } from "sonner"
import { ApiError } from "@/lib/api"

/** The message the API sent, or the fallback when the request got no answer from it. */
export function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback
}

export function toastApiError(error: unknown, fallback: string): void {
  toast.error(getErrorMessage(error, fallback))
}
