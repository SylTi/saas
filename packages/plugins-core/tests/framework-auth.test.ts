import { beforeEach, describe, expect, it, vi } from 'vitest'

const { useContext } = vi.hoisted(() => ({ useContext: vi.fn() }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), useContext }))

import { isPluginApiError, usePluginAuth } from '../src/framework/framework-context.js'

describe('usePluginAuth', () => {
  beforeEach(() => {
    useContext.mockReset()
  })

  it('outside a FrameworkProvider stays loading with no user, and its functions reject', async () => {
    useContext.mockReturnValue(null)
    const auth = usePluginAuth()

    expect(auth.user).toBeNull()
    expect(auth.isLoading).toBe(true)
    expect(auth.isAuthenticated).toBe(false)
    expect(usePluginAuth()).toBe(auth)
    await expect(auth.refreshUser()).rejects.toThrow('no host session')
    await expect(auth.logout()).rejects.toThrow('no host session')
    await expect(auth.api.get('/api/v1/example')).rejects.toThrow('no host session')
    await expect(auth.api.post('/api/v1/example', {})).rejects.toThrow('no host session')
    await expect(auth.api.put('/api/v1/example', {})).rejects.toThrow('no host session')
    await expect(auth.api.delete('/api/v1/example')).rejects.toThrow('no host session')
  })

  it('returns the auth bridge the host provides', () => {
    const auth = { user: null, isLoading: false, isAuthenticated: false }
    useContext.mockReturnValue({ auth })

    expect(usePluginAuth()).toBe(auth)
  })
})

describe('isPluginApiError', () => {
  it('recognises the host API error shape only', () => {
    const apiError = Object.assign(new Error('Not found'), { name: 'ApiError', statusCode: 404, error: 'NotFound' })

    expect(isPluginApiError(apiError)).toBe(true)
    expect(isPluginApiError(new Error('usePluginAuth: no host session'))).toBe(false)
    expect(isPluginApiError({ name: 'ApiError', statusCode: 404 })).toBe(false)
  })
})
