/**
 * Import a module that may not be installed.
 *
 * Only the absence of that exact module resolves to null. A module that exists
 * but fails to load (syntax error, missing dependency, failed initialization)
 * throws, so that a broken extension is never mistaken for an absent one.
 *
 * @param load - Function performing the dynamic import
 * @param modulePath - Path of the module without extension, e.g. 'services/foo'
 */
export async function importOptional<T>(
  load: () => Promise<T>,
  modulePath: string
): Promise<T | null> {
  try {
    return await load()
  } catch (error) {
    if (isModuleMissing(error, modulePath)) {
      return null
    }
    throw error
  }
}

function isModuleMissing(error: unknown, modulePath: string): boolean {
  if (!(error instanceof Error) || !('code' in error) || error.code !== 'ERR_MODULE_NOT_FOUND') {
    return false
  }

  // "Cannot find module '<missing>' imported from <importer>": the importer must
  // not be matched, it names the optional module when one of its imports is missing.
  const [missing] = error.message.split(' imported from ')
  return missing.endsWith(`/${modulePath}.js'`) || missing.endsWith(`/${modulePath}.ts'`)
}
