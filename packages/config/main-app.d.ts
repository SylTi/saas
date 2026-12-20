/**
 * Main App Design Loader (Server)
 *
 * Resolves the configured main-app plugin design at runtime.
 * This avoids hardcoding a specific package such as @plugins/main-app.
 */
import { type AppDesign } from '@saas/plugins-core';
export declare function loadMainAppDesign(): Promise<AppDesign>;
export declare function resetMainAppDesignCacheForTests(): void;
//# sourceMappingURL=main-app.d.ts.map