"use client"

import { useState } from "react"
import { toast } from "sonner"
import { toastApiError } from "@/lib/api-error"

interface Mutation {
  request: () => Promise<unknown>
  /** Toast after the request succeeded */
  success: string
  /** Toast when the request got no answer from the API; otherwise the API's message is shown */
  error: string
  /** Close a dialog or reset a form; not called after a failure */
  onSuccess?: () => void
}

interface MutationResult<K> {
  /** The key passed to the running `mutate`, or null */
  pending: K | null
  mutate: (key: K, mutation: Mutation) => Promise<void>
}

/**
 * Send a change to the API, tell the user how it went and load the page data again.
 *
 * The key names what is changing, for example a row id, so that a page can disable that row
 * only. `reload` is the one of `useLoad`; `pending` is cleared without waiting for it.
 */
export function useMutation<K extends string | number>(
  reload: () => Promise<void>,
): MutationResult<K> {
  const [pending, setPending] = useState<K | null>(null)

  const mutate = async (
    key: K,
    { request, success, error, onSuccess }: Mutation,
  ): Promise<void> => {
    setPending(key)
    try {
      await request()
      toast.success(success)
      onSuccess?.()
      void reload()
    } catch (err) {
      toastApiError(err, error)
    } finally {
      setPending(null)
    }
  }

  return { pending, mutate }
}
