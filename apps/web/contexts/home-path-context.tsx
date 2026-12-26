'use client'

import { createContext, useContext } from 'react'
import { DEFAULT_HOME_PATH } from '@/lib/home-path'

const HomePathContext = createContext(DEFAULT_HOME_PATH)

/** Provides the signed-in home resolved on the server (see getHomePath) */
export const HomePathProvider = HomePathContext.Provider

/** Where to send a signed-in user: the main-app design's `homePath`, by default `/dashboard` */
export function useHomePath(): string {
  return useContext(HomePathContext)
}
