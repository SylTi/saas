import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { useMutation } from '@/lib/use-mutation'

const { toast } = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('sonner', () => ({ toast }))

const texts = { success: 'Saved', error: 'Could not save' }

describe('useMutation', () => {
  beforeEach(() => vi.resetAllMocks())

  it('exposes the key while the request runs', async () => {
    const answer = Promise.withResolvers<void>()
    const { result } = renderHook(() => useMutation<number>(async () => {}))
    expect(result.current.pending).toBeNull()

    act(() => void result.current.mutate(7, { ...texts, request: () => answer.promise }))
    expect(result.current.pending).toBe(7)
    expect(toast.success).not.toHaveBeenCalled()

    await act(async () => answer.resolve())
    expect(result.current.pending).toBeNull()
  })

  it('toasts, runs onSuccess and reloads, in that order and without waiting for the reload', async () => {
    const steps: string[] = []
    toast.success.mockImplementation((text: string) => steps.push(text))
    const reload = vi.fn(() => {
      steps.push('reload')
      return new Promise<void>(() => {})
    })
    const { result } = renderHook(() => useMutation(reload))

    await act(() =>
      result.current.mutate('save', {
        ...texts,
        request: async () => steps.push('request'),
        onSuccess: () => steps.push('onSuccess'),
      })
    )

    expect(steps).toEqual(['request', 'Saved', 'onSuccess', 'reload'])
    expect(result.current.pending).toBeNull()
  })

  it.each([
    ['the answer of the API', new ApiError(409, 'Conflict', 'Already exists'), 'Already exists'],
    ['the fallback without an answer', new TypeError('Failed to fetch'), 'Could not save'],
  ])('shows %s after a failure and changes nothing else', async (_name, failure, message) => {
    const reload = vi.fn()
    const onSuccess = vi.fn()
    const { result } = renderHook(() => useMutation(reload))

    await act(() =>
      result.current.mutate('save', { ...texts, request: () => Promise.reject(failure), onSuccess })
    )

    expect(toast.error).toHaveBeenCalledExactlyOnceWith(message)
    expect(toast.success).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
    expect(result.current.pending).toBeNull()
  })
})
