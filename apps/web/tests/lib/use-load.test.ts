import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useLoad } from '@/lib/use-load'

describe('useLoad', () => {
  it('keeps only the answer to the latest request', async () => {
    const answers: Record<string, PromiseWithResolvers<string>> = {
      a: Promise.withResolvers<string>(),
      b: Promise.withResolvers<string>(),
    }
    const { result, rerender } = renderHook(
      ({ id }) => useLoad(id, () => answers[id].promise),
      { initialProps: { id: 'a' } }
    )
    expect(result.current.isLoading).toBe(true)

    rerender({ id: 'b' })
    await act(async () => answers.b.resolve('from b'))
    expect(result.current.data).toBe('from b')

    await act(async () => answers.a.resolve('from a'))
    expect(result.current.data).toBe('from b')
  })

  it('loads once while the key stays the same', async () => {
    const load = vi.fn().mockResolvedValue('data')
    const { result, rerender } = renderHook(() => useLoad('key', () => load()))
    await waitFor(() => expect(result.current.data).toBe('data'))
    rerender()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('exposes a failure and recovers on reload', async () => {
    const failure = new Error('down')
    const load = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce('data')
    const { result } = renderHook(() => useLoad('key', () => load()))
    await waitFor(() => expect(result.current.error).toBe(failure))
    expect(result.current).toMatchObject({ data: null, isLoading: false })

    await act(() => result.current.reload())
    expect(result.current).toMatchObject({ data: 'data', error: null })
  })

  it('keeps the current data on screen during a reload', async () => {
    const second = Promise.withResolvers<string>()
    const load = vi.fn().mockResolvedValueOnce('old').mockReturnValueOnce(second.promise)
    const { result } = renderHook(() => useLoad('key', () => load()))
    await waitFor(() => expect(result.current.data).toBe('old'))

    act(() => void result.current.reload())
    expect(result.current).toMatchObject({ data: 'old', isLoading: false })
    await act(async () => second.resolve('new'))
    expect(result.current.data).toBe('new')
  })

  it('loads nothing for a null key', () => {
    const load = vi.fn()
    const { result } = renderHook(() => useLoad(null, load))
    expect(load).not.toHaveBeenCalled()
    expect(result.current.isLoading).toBe(false)
  })
})
