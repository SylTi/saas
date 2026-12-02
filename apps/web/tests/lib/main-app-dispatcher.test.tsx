import { isValidElement } from "react";
import { describe, expect, it, vi } from "vitest";
import MainAppDispatcherPage from "@/app/app/[[...path]]/page";

const { verifyUserFromApi, loadPlugin } = vi.hoisted(() => ({
  verifyUserFromApi: vi.fn(),
  loadPlugin: vi.fn(),
}));

vi.mock("@/lib/server/auth", () => ({ verifyUserFromApi }));
vi.mock("@/lib/i18n/server", () => ({
  getServerI18n: async () => ({ t: (key: string) => key }),
}));
vi.mock("@saas/config/plugins/client", () => ({
  getMainAppPluginId: () => "main-app",
  loadClientPluginManifest: async () => ({ pluginId: "main-app" }),
  hasClientEntrypoint: () => true,
  clientPluginLoaders: { "main-app": loadPlugin },
}));

describe("Main-app dispatcher", () => {
  it.each([
    { default: () => <div /> },
    { matchPage: () => ({ component: () => <div />, params: {} }) },
  ])("separates plugin state by verified workspace", async (plugin) => {
    loadPlugin.mockResolvedValue(plugin);
    verifyUserFromApi.mockResolvedValueOnce({ id: 8, currentTenantId: 12 });
    verifyUserFromApi.mockResolvedValueOnce({ id: 8, currentTenantId: 42 });
    const first = await MainAppDispatcherPage({ params: Promise.resolve({ path: ["library"] }) });
    const second = await MainAppDispatcherPage({ params: Promise.resolve({ path: ["library"] }) });

    expect(isValidElement(first)).toBe(true);
    expect(isValidElement(second)).toBe(true);
    if (!isValidElement(first) || !isValidElement(second)) return;
    expect(first.key).not.toBe(second.key);
  });
});
