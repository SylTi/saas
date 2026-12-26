import React, { useEffect, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { Providers } from "@/components/providers";

const { design, Passthrough } = vi.hoisted(() => ({
  Passthrough: ({ children }: { children: ReactNode }) => children,
  design: {
    designId: "test-design",
    displayName: "Test Design",
    appTokens: () => ({ cssVars: {} }),
    navBaseline: () => ({ main: [], admin: [], userMenu: [] }),
    AppProviders: ({ children }: { children: ReactNode }) => (
      <div data-testid="plugin-app-providers">{children}</div>
    ),
    AppShell: ({ children }: { children: ReactNode }) => (
      <div data-testid="plugin-shell">{children}</div>
    ),
    headerOverride: {
      Header: () => <header data-testid="plugin-header" />,
    },
  },
}));

vi.mock("@saas/config/main-app/client", () => ({
  getMainAppClientDesign: () => design,
}));

vi.mock("@/contexts/auth-context", () => ({
  AuthProvider: Passthrough,
  useAuth: () => ({ user: null, hasUserInfoCookie: false, userRole: null }),
}));

vi.mock("@/contexts/navigation-context", async () => ({
  NavigationContext: (await import("react")).createContext(null),
  NavigationProvider: Passthrough,
  useNavigation: () => ({
    nav: { main: [], admin: [], userMenu: [] },
    navContext: {},
    isLoading: false,
    refreshNav: () => {},
  }),
}));

vi.mock("@/components/session-error-notice", () => ({
  SessionErrorNotice: () => null,
}));

let mountCount = 0;

function MountCounter(): React.ReactElement {
  useEffect(() => {
    mountCount++;
  }, []);
  return <p>page content</p>;
}

function renderProviders(serverSafeMode = false) {
  return (
    <Providers siteTitle="Test" homePath="/dashboard" serverSafeMode={serverSafeMode}>
      <MountCounter />
    </Providers>
  );
}

describe("Providers main-app client design", () => {
  beforeEach(() => {
    mountCount = 0;
  });

  it("mounts page content once when the design has AppProviders", async () => {
    render(renderProviders());
    await act(async () => {});

    expect(screen.getByTestId("plugin-app-providers")).toBeInTheDocument();
    expect(mountCount).toBe(1);
  });

  it("uses the design in the first render", () => {
    const html = renderToString(renderProviders());

    expect(html).toContain('data-testid="plugin-app-providers"');
    expect(html).toContain('data-testid="plugin-header"');
    expect(html).toContain('data-testid="plugin-shell"');
  });

  it("renders without the design in safe mode", async () => {
    render(renderProviders(true));
    await act(async () => {});

    expect(screen.getByText("page content")).toBeInTheDocument();
    expect(screen.queryByTestId("plugin-app-providers")).not.toBeInTheDocument();
    expect(screen.queryByTestId("plugin-header")).not.toBeInTheDocument();
    expect(screen.queryByTestId("plugin-shell")).not.toBeInTheDocument();
    expect(mountCount).toBe(1);
  });
});
