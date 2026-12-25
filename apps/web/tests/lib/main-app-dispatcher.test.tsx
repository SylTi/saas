import { isValidElement } from "react";
import { describe, expect, it, vi } from "vitest";
import MainAppDispatcherPage from "@/app/app/[[...path]]/page";

const { verifySession, loadPlugin, redirect } = vi.hoisted(() => ({
  verifySession: vi.fn(),
  loadPlugin: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({
  redirect,
  notFound: () => {
    throw new Error("notFound");
  },
}));

vi.mock("@/lib/server/auth", () => ({ verifySession }));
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
    verifySession.mockResolvedValueOnce({ status: "authenticated", user: { id: 8, currentTenantId: 12 } });
    verifySession.mockResolvedValueOnce({ status: "authenticated", user: { id: 8, currentTenantId: 42 } });
    const first = await MainAppDispatcherPage({ params: Promise.resolve({ path: ["library"] }) });
    const second = await MainAppDispatcherPage({ params: Promise.resolve({ path: ["library"] }) });

    expect(isValidElement(first)).toBe(true);
    expect(isValidElement(second)).toBe(true);
    if (!isValidElement(first) || !isValidElement(second)) return;
    expect(first.key).not.toBe(second.key);
  });

  it("sends a signed-out visitor to login but not a user whose session could not be checked", async () => {
    const params = Promise.resolve({ path: ["library"] });

    verifySession.mockResolvedValueOnce({ status: "unauthenticated" });
    await expect(MainAppDispatcherPage({ params })).rejects.toThrow(
      "redirect:/login?callbackUrl=%2Fapp%2Flibrary"
    );

    redirect.mockClear();
    verifySession.mockResolvedValueOnce({ status: "unavailable" });
    await expect(MainAppDispatcherPage({ params })).rejects.toThrow("Session verification is unavailable");
    expect(redirect).not.toHaveBeenCalled();
  });
});
