'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { Badge } from '@saas/ui/badge'
import { Button } from '@saas/ui/button'
import { Input } from '@saas/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@saas/ui/table'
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
import { Download, Loader2, Search } from 'lucide-react'
import { leadCaptureApi, type AdminLead, type LeadPage, type LeadQuery } from './api'
import { useLeadCaptureI18n } from '../use_lead_capture_i18n'

type State =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; result: LeadPage }

/** List, search, export and delete the captured leads */
export function LeadsAdminPage(): React.ReactElement {
  const { locale, t } = useLeadCaptureI18n()
  const [query, setQuery] = useState<LeadQuery>({ search: '', filter: 'all', page: 1 })
  const [searchInput, setSearchInput] = useState('')
  const [state, setState] = useState<State>({ status: 'loading' })
  const [deleting, setDeleting] = useState<AdminLead | null>(null)
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    // A slower answer to an earlier query must not replace the current one
    let current = true
    leadCaptureApi.list(query).then(
      (result) => current && setState({ status: 'ready', result }),
      () => current && setState({ status: 'error' })
    )
    return () => {
      current = false
    }
  }, [query])

  function submitSearch(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    setQuery((current) => ({ ...current, search: searchInput, page: 1 }))
  }

  async function exportCsv(): Promise<void> {
    setExporting(true)
    try {
      const blob = await leadCaptureApi.exportCsv(query)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'leads.csv'
      link.click()
      URL.revokeObjectURL(url)
    } catch {
      toast.error(t('admin.exportError'))
    } finally {
      setExporting(false)
    }
  }

  async function remove(): Promise<void> {
    if (!deleting) return
    setBusy(true)
    try {
      await leadCaptureApi.remove(deleting.id)
      toast.success(t('admin.deleted', { email: deleting.email }))
      setDeleting(null)
      // A new query object loads the page again
      setQuery((current) => ({ ...current }))
    } catch {
      toast.error(t('admin.deleteError'))
    } finally {
      setBusy(false)
    }
  }

  const date = (iso: string): string => new Date(iso).toLocaleDateString(locale)
  const result = state.status === 'ready' ? state.result : null
  const pages = result ? Math.max(1, Math.ceil(result.total / result.perPage)) : 1

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">{t('admin.title')}</h1>
          <p className="text-muted-foreground">{t('admin.subtitle')}</p>
        </div>
        <Button variant="outline" onClick={() => void exportCsv()} disabled={exporting}>
          <Download className="h-4 w-4" aria-hidden="true" />
          {t('admin.export')}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <form onSubmit={submitSearch} className="flex flex-1 items-center gap-2" role="search">
          <Input
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder={t('admin.search')}
            aria-label={t('admin.search')}
            className="max-w-sm"
          />
          <Button type="submit" variant="secondary" aria-label={t('admin.search')}>
            <Search className="h-4 w-4" aria-hidden="true" />
          </Button>
        </form>
        <div className="flex gap-2" role="group">
          <Button
            variant={query.filter === 'all' ? 'default' : 'outline'}
            aria-pressed={query.filter === 'all'}
            onClick={() => setQuery((current) => ({ ...current, filter: 'all', page: 1 }))}
          >
            {t('admin.filterAll')}
          </Button>
          <Button
            variant={query.filter === 'toDelete' ? 'default' : 'outline'}
            aria-pressed={query.filter === 'toDelete'}
            onClick={() => setQuery((current) => ({ ...current, filter: 'toDelete', page: 1 }))}
          >
            {t('admin.filterToDelete')}
            {result && result.toDeleteCount > 0 && (
              <Badge variant="destructive">{result.toDeleteCount}</Badge>
            )}
          </Button>
        </div>
      </div>

      {result && (
        <p className="text-sm text-muted-foreground">
          {t('admin.toDeleteCount', { count: result.toDeleteCount })}
          {' · '}
          {t('admin.retentionHint', { days: result.retentionDays })}
        </p>
      )}

      {state.status === 'loading' && (
        <div className="flex justify-center py-12" aria-busy="true">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
          <span className="sr-only">{t('admin.loading')}</span>
        </div>
      )}

      {state.status === 'error' && (
        <p role="alert" className="text-destructive">
          {t('admin.loadError')}
        </p>
      )}

      {result && result.leads.length === 0 && (
        <p className="py-12 text-center text-muted-foreground">{t('admin.empty')}</p>
      )}

      {result && result.leads.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('admin.email')}</TableHead>
              <TableHead>{t('admin.source')}</TableHead>
              <TableHead>{t('admin.notice')}</TableHead>
              <TableHead>{t('admin.firstSeen')}</TableHead>
              <TableHead>{t('admin.lastSeen')}</TableHead>
              <TableHead>{t('admin.status')}</TableHead>
              <TableHead>
                <span className="sr-only">{t('admin.delete')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.leads.map((lead) => (
              <TableRow key={lead.id}>
                <TableCell className="font-medium">{lead.email}</TableCell>
                <TableCell>{lead.source}</TableCell>
                <TableCell title={lead.noticeText ?? undefined}>
                  {lead.notice}
                  <span className="block text-xs text-muted-foreground">
                    {date(lead.noticeShownAt)}
                  </span>
                </TableCell>
                <TableCell>{date(lead.createdAt)}</TableCell>
                <TableCell>{date(lead.lastSeenAt)}</TableCell>
                <TableCell className="space-x-1">
                  {lead.unsubscribedAt ? (
                    <Badge variant="secondary">
                      {t('admin.unsubscribed', { date: date(lead.unsubscribedAt) })}
                    </Badge>
                  ) : (
                    <Badge variant="outline">{t('admin.subscribed')}</Badge>
                  )}
                  {lead.toDelete && <Badge variant="destructive">{t('admin.toDelete')}</Badge>}
                </TableCell>
                <TableCell className="text-right">
                  <Button variant="ghost" size="sm" onClick={() => setDeleting(lead)}>
                    {t('admin.delete')}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {result && pages > 1 && (
        <div className="flex items-center justify-end gap-3">
          <span className="text-sm text-muted-foreground">
            {t('admin.pageOf', { page: result.page, pages })}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={result.page <= 1}
            onClick={() => setQuery((current) => ({ ...current, page: current.page - 1 }))}
          >
            {t('admin.previous')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={result.page >= pages}
            onClick={() => setQuery((current) => ({ ...current, page: current.page + 1 }))}
          >
            {t('admin.next')}
          </Button>
        </div>
      )}

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('admin.deleteTitle', { email: deleting?.email ?? '' })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('admin.deleteDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t('admin.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault()
                void remove()
              }}
              disabled={busy}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {busy ? t('admin.deleting') : t('admin.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
