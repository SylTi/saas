'use client'

import { useEffect, useState } from 'react'
import { Button } from '@saas/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@saas/ui/card'
import { Label } from '@saas/ui/label'
import { Loader2 } from 'lucide-react'
import { translateDeclaredText } from '@saas/plugins-core'
import { McpApiError, mcpApi, type ConnectRequest, type Workspace } from './api'
import { useMcpI18n } from '../use_mcp_i18n'

type State =
  | { status: 'loading' }
  /** `reason` is set for the errors the client must hear about, with `redirectTo` */
  | { status: 'invalid'; reason: string | null; redirectTo: string | null }
  | { status: 'ready'; request: ConnectRequest; workspaces: Workspace[] }

/**
 * The connect page of the OAuth sign-in: the signed-in user chooses a workspace and the
 * permissions, then allows or denies. `query` holds the authorization request.
 */
export function OAuthConnectPage({ query }: { query: Record<string, string> }): React.ReactElement {
  const { locale, t } = useMcpI18n()
  const [state, setState] = useState<State>({ status: 'loading' })
  const [tenantId, setTenantId] = useState<number | null>(null)
  const [scopes, setScopes] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    let active = true
    Promise.all([mcpApi.checkAuthorization(query), mcpApi.listWorkspaces()])
      .then(([request, workspaces]) => {
        if (!active) return
        setState({ status: 'ready', request, workspaces })
        setTenantId((workspaces.find((w) => w.isCurrentTenant) ?? workspaces[0])?.id ?? null)
        setScopes(
          new Set(request.scopes.filter((s) => s.required || s.defaultChecked).map((s) => s.id))
        )
      })
      .catch((caught: unknown) => {
        if (!active) return
        const redirectTo = caught instanceof McpApiError ? caught.redirectTo : null
        setState({
          status: 'invalid',
          redirectTo,
          reason: redirectTo ? (caught as Error).message : null,
        })
      })
    return () => {
      active = false
    }
  }, [query])

  async function decide(approved: boolean): Promise<void> {
    if (tenantId === null) return
    setSubmitting(true)
    setError(null)
    try {
      const redirectTo = await mcpApi.decide(tenantId, query, {
        approved,
        scopes: approved ? [...scopes] : [],
      })
      window.location.assign(redirectTo)
    } catch (caught) {
      const status = caught instanceof McpApiError ? caught.status : 0
      setError(
        status === 403 || status === 404
          ? t('connect.disabled')
          : status === 422
            ? t('connect.noPermission')
            : t('connect.failed')
      )
      setSubmitting(false)
    }
  }

  if (state.status === 'loading') {
    return (
      <main className="flex min-h-screen items-center justify-center p-6" aria-busy="true">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
        <span className="sr-only">{t('connect.loading')}</span>
      </main>
    )
  }

  if (state.status === 'invalid') {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>
              <h1>{t('connect.errorTitle')}</h1>
            </CardTitle>
            <CardDescription>
              {state.reason === null
                ? t('connect.unknownClient')
                : t('connect.invalidRequest', { reason: state.reason })}
            </CardDescription>
          </CardHeader>
          {state.redirectTo && (
            <CardFooter>
              <Button asChild variant="outline">
                <a href={state.redirectTo}>{t('connect.backToClient')}</a>
              </Button>
            </CardFooter>
          )}
        </Card>
      </main>
    )
  }

  const { request, workspaces } = state
  const client = request.client.clientName
  const required = request.scopes.filter((scope) => scope.required)
  const canApprove = tenantId !== null && scopes.size > 0 && !submitting

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>
            <h1>{t('connect.title', { client })}</h1>
          </CardTitle>
          <CardDescription>
            {t('connect.subtitle', { client })}{' '}
            {request.client.metadataHost &&
              `${t('connect.publishedBy', { host: request.client.metadataHost })} `}
            {request.client.redirectOrigin
              ? t('connect.redirectNotice', { origin: request.client.redirectOrigin })
              : t('connect.redirectNoticeApp', { scheme: request.client.redirectScheme })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {workspaces.length === 0 ? (
            <p role="alert">{t('connect.noWorkspace')}</p>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="mcp-workspace">{t('connect.workspace')}</Label>
              <select
                id="mcp-workspace"
                className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
                value={tenantId ?? ''}
                onChange={(event) => setTenantId(Number(event.target.value))}
                disabled={submitting}
              >
                {workspaces.map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>
                    {workspace.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">{t('connect.permissions', { client })}</legend>
            {request.scopes.map((scope) => {
              const description = translateDeclaredText(
                scope.description,
                scope.descriptionKey,
                locale
              )
              return (
                <div key={scope.id} className="flex items-start gap-3">
                  <input
                    id={`mcp-scope-${scope.id}`}
                    type="checkbox"
                    className="mt-1"
                    checked={scope.required || scopes.has(scope.id)}
                    disabled={scope.required || submitting}
                    onChange={(event) => {
                      const next = new Set(scopes)
                      if (event.target.checked) next.add(scope.id)
                      else next.delete(scope.id)
                      setScopes(next)
                    }}
                  />
                  <Label htmlFor={`mcp-scope-${scope.id}`} className="flex-col items-start gap-0.5">
                    <span>
                      {translateDeclaredText(scope.label, scope.labelKey, locale)}
                      {scope.required && (
                        <span className="text-muted-foreground"> ({t('connect.required')})</span>
                      )}
                    </span>
                    {description && (
                      <span className="text-muted-foreground text-xs font-normal">
                        {description}
                      </span>
                    )}
                  </Label>
                </div>
              )
            })}
          </fieldset>

          <p className="text-muted-foreground text-xs">{t('connect.manageLater')}</p>
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          {required.length === 0 && scopes.size === 0 && (
            <p className="text-muted-foreground text-sm">{t('connect.noPermission')}</p>
          )}
        </CardContent>
        <CardFooter className="justify-end gap-2">
          <Button
            variant="outline"
            onClick={() => decide(false)}
            disabled={tenantId === null || submitting}
          >
            {t('connect.deny')}
          </Button>
          <Button onClick={() => decide(true)} disabled={!canApprove}>
            {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            {submitting ? t('connect.approving') : t('connect.approve')}
          </Button>
        </CardFooter>
      </Card>
    </main>
  )
}
