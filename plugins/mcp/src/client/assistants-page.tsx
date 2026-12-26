'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@saas/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@saas/ui/card'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@saas/ui/alert-dialog'
import { toast } from 'sonner'
import { Bot, Loader2 } from 'lucide-react'
import { McpApiError, mcpApi, type Grant } from './api'
import { useMcpI18n } from '../use_mcp_i18n'

type State =
  | { status: 'loading' }
  | { status: 'error'; unavailable: boolean }
  | { status: 'ready'; grants: Grant[] }

/** The signed-in user's assistants in the current workspace, and their revocation */
export function ConnectedAssistantsPage(): React.ReactElement {
  const { locale, t } = useMcpI18n()
  const [state, setState] = useState<State>({ status: 'loading' })
  const [revoking, setRevoking] = useState<Grant | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setState({ status: 'ready', grants: await mcpApi.listGrants() })
    } catch (error) {
      const status = error instanceof McpApiError ? error.status : 0
      setState({ status: 'error', unavailable: status === 403 || status === 404 || status === 503 })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function revoke(): Promise<void> {
    if (!revoking) return
    setBusy(true)
    try {
      await mcpApi.revokeGrant(revoking.id)
      toast.success(t('assistants.disconnected', { client: revoking.clientName }))
      setRevoking(null)
      await load()
    } catch {
      toast.error(t('assistants.disconnectError'))
    } finally {
      setBusy(false)
    }
  }

  const date = (iso: string): string => new Date(iso).toLocaleDateString(locale)

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">{t('assistants.title')}</h1>
        <p className="text-muted-foreground">{t('assistants.subtitle')}</p>
      </div>

      {state.status === 'loading' && (
        <div className="flex justify-center py-12" aria-busy="true">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
          <span className="sr-only">{t('assistants.loading')}</span>
        </div>
      )}

      {state.status === 'error' && (
        <p role="alert" className="text-destructive">
          {state.unavailable ? t('assistants.unavailable') : t('assistants.loadError')}
        </p>
      )}

      {state.status === 'ready' && state.grants.length === 0 && (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-12 text-center">
            <Bot className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
            <p className="text-muted-foreground">{t('assistants.empty')}</p>
          </CardContent>
        </Card>
      )}

      {state.status === 'ready' && state.grants.length > 0 && (
        <ul className="space-y-3">
          {state.grants.map((grant) => (
            <li key={grant.id}>
              <Card>
                <CardHeader className="flex flex-row items-start justify-between gap-4">
                  <div className="space-y-1">
                    <CardTitle>
                      <h2>{grant.clientName}</h2>
                    </CardTitle>
                    <CardDescription>
                      {t('assistants.connectedOn', { date: date(grant.createdAt) })}
                      {' · '}
                      {t('assistants.lastUsed', { date: date(grant.lastUsedAt) })}
                    </CardDescription>
                    <p className="text-muted-foreground text-xs">{grant.scopes.join(', ')}</p>
                  </div>
                  <Button variant="outline" onClick={() => setRevoking(grant)}>
                    {t('assistants.disconnect')}
                  </Button>
                </CardHeader>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog open={revoking !== null} onOpenChange={(open) => !open && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('assistants.disconnectTitle', { client: revoking?.clientName ?? '' })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('assistants.disconnectDescription', { client: revoking?.clientName ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t('assistants.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault()
                void revoke()
              }}
              disabled={busy}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {busy ? t('assistants.disconnecting') : t('assistants.disconnect')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
