"use client"

import { useCallback, useEffect, useRef, useState } from "react"

interface LoadState<T> {
  data: T | null
  error: unknown
}

interface LoadResult<T> extends LoadState<T> {
  /** True until the first answer. Later loads keep the current data on screen. */
  isLoading: boolean
  reload: () => Promise<void>
}

/**
 * Load the data of a page and keep only the answer to the latest request.
 *
 * Data is loaded again each time `key` changes; a null key loads nothing. Data of the
 * previous key stays until the answer arrives, so give a component that must not show it
 * a React `key`.
 */
export function useLoad<T>(key: unknown, load: () => Promise<T>): LoadResult<T> {
  const [state, setState] = useState<LoadState<T>>({ data: null, error: null })
  const latestLoad = useRef(load)
  const latestRequest = useRef(0)

  useEffect(() => {
    latestLoad.current = load
  })

  const reload = useCallback(async (): Promise<void> => {
    const request = ++latestRequest.current
    let next: LoadState<T>
    try {
      next = { data: await latestLoad.current(), error: null }
    } catch (error) {
      next = { data: null, error }
    }
    if (request === latestRequest.current) {
      setState(next)
    }
  }, [])

  useEffect(() => {
    if (key !== null) {
      void reload()
    }
  }, [key, reload])

  return {
    ...state,
    isLoading: key !== null && state.data === null && state.error === null,
    reload,
  }
}
