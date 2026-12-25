import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { getErrorMessage, toastApiError } from '@/lib/api-error'

const { toast } = vi.hoisted(() => ({ toast: { error: vi.fn() } }))
vi.mock('sonner', () => ({ toast }))

describe('API error messages', () => {
  beforeEach(() => vi.resetAllMocks())

  it('shows what the API answered', () => {
    const error = new ApiError(409, 'Conflict', 'Already subscribed')
    expect(getErrorMessage(error, 'Fallback')).toBe('Already subscribed')
    toastApiError(error, 'Fallback')
    expect(toast.error).toHaveBeenCalledWith('Already subscribed')
  })

  it('shows the fallback when the request got no answer', () => {
    const error = new TypeError('Failed to fetch')
    expect(getErrorMessage(error, 'Fallback')).toBe('Fallback')
    toastApiError(error, 'Fallback')
    expect(toast.error).toHaveBeenCalledWith('Fallback')
  })
})
