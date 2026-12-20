/**
 * Main App Design Loader (Server)
 *
 * Resolves the configured main-app plugin design at runtime.
 * This avoids hardcoding a specific package such as @plugins/main-app.
 */
import { isAppDesign } from '@saas/plugins-core';
import { getMainAppPluginId, importMainAppServer } from './plugins.config.js';
let cachedDesignPromise = null;
async function resolveMainAppDesign() {
    const module = await importMainAppServer();
    if (!isAppDesign(module.design)) {
        throw new Error(`Main-app plugin "${getMainAppPluginId()}" does not export a valid "design" object`);
    }
    return module.design;
}
export async function loadMainAppDesign() {
    if (!cachedDesignPromise) {
        cachedDesignPromise = resolveMainAppDesign();
    }
    return cachedDesignPromise;
}
export function resetMainAppDesignCacheForTests() {
    cachedDesignPromise = null;
}
