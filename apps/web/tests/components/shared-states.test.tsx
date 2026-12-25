import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { LoadError } from '@/components/load-error'
import { PaginationControls } from '@/components/pagination-controls'
import { Toaster } from '@/components/ui/sonner'

const { i18n } = vi.hoisted(() => ({
  i18n: {
    locale: 'en',
    t: (key: string, values?: Record<string, unknown>): string =>
      values ? `${key}(${Object.values(values).join(',')})` : key,
  },
}))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => i18n }))
vi.mock('sonner', () => ({
  Toaster: ({ theme }: { theme: string }) => <div data-testid="toaster" data-theme={theme} />,
}))

describe('LoadError', () => {
  it('announces the message and disables retry while it runs', async () => {
    const retry = Promise.withResolvers<void>()
    const onRetry = vi.fn(() => retry.promise)
    render(<LoadError message="Server is down" onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Server is down')

    const button = screen.getByRole('button', { name: 'common.tryAgain' })
    fireEvent.click(button)
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(button).toBeDisabled()
    await act(async () => retry.resolve())
    expect(button).toBeEnabled()
  })
})

describe('ConfirmDialog', () => {
  const onConfirm = vi.fn()
  const onClose = vi.fn()
  const dialog = (
    <ConfirmDialog open title="Sure?" description="It is final." confirmLabel="Do it" onConfirm={onConfirm} onClose={onClose} />
  )
  afterEach(() => vi.clearAllMocks())

  it('does nothing but close on cancel', () => {
    render(dialog)
    expect(screen.getByRole('alertdialog', { name: 'Sure?' })).toHaveTextContent('It is final.')
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('confirms once and closes', () => {
    render(dialog)
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('PaginationControls', () => {
  const meta = { total: 45, perPage: 20, currentPage: 1, lastPage: 3 }

  it('is hidden when everything fits on one page', () => {
    const { container } = render(
      <PaginationControls meta={{ ...meta, lastPage: 1 }} onPageChange={vi.fn()} />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('moves between pages and stops at both ends', () => {
    const onPageChange = vi.fn()
    const { rerender } = render(<PaginationControls meta={meta} onPageChange={onPageChange} />)
    expect(screen.getByRole('navigation', { name: 'common.pagination.label' })).toHaveTextContent(
      'common.pagination.status(1,3,45)'
    )
    expect(screen.getByRole('button', { name: 'common.pagination.previous' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'common.pagination.next' }))
    expect(onPageChange).toHaveBeenLastCalledWith(2)

    rerender(<PaginationControls meta={{ ...meta, currentPage: 3 }} onPageChange={onPageChange} />)
    expect(screen.getByRole('button', { name: 'common.pagination.next' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'common.pagination.previous' }))
    expect(onPageChange).toHaveBeenLastCalledWith(2)
  })
})

describe('Toaster', () => {
  afterEach(() => document.documentElement.classList.remove('dark'))

  it('follows the theme of the app', async () => {
    render(<Toaster />)
    expect(screen.getByTestId('toaster')).toHaveAttribute('data-theme', 'light')
    await act(async () => document.documentElement.classList.add('dark'))
    expect(screen.getByTestId('toaster')).toHaveAttribute('data-theme', 'dark')
  })
})
