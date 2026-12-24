import { rm } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { finished } from 'node:stream'
import logger from '@adonisjs/core/services/logger'

/**
 * Remove files once the response is sent, or the client is gone: the response may be reading
 * them until then. A file that was moved or removed in the meantime is ignored.
 */
export function removeAfterResponse(response: ServerResponse, paths: string[]): void {
  finished(response, () => {
    for (const path of paths) {
      void removeFile(path)
    }
  })
}

async function removeFile(path: string): Promise<void> {
  try {
    await rm(path, { force: true })
  } catch (error) {
    logger.error({ err: error, path }, 'Failed to remove the temporary file of an upload')
  }
}
