import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { Providers } from "@/components/providers";

const { mockPathname, passthrough } = vi.hoisted(() => ({
  mockPathname: vi.fn(),
  passthrough: ({ children }: { children: React.ReactNode }): React.ReactElement => <>{children}</>,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@saas/config/main-app/client", () => ({
  loadMainAppClientDesign: () => Promise.resolve(null),
}));
vi.mock("@/contexts/auth-context", () => ({ AuthProvider: passthrough }));
vi.mock("@/contexts/design-context", () => ({ DesignProvider: passthrough }));
vi.mock("@/contexts/framework-context", () => ({
  FrameworkProvider: passthrough,
  FrameworkAuthSync: passthrough,
}));
vi.mock("@/contexts/navigation-context", () => ({
  NavigationProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="navigation">{children}</div>
  ),
}));
vi.mock("@/components/header", () => ({ Header: () => <header data-testid="header" /> }));
vi.mock("@/components/shells/shell-wrapper", () => ({
  ShellWrapper: ({ children }: { children: React.ReactNode }) => <div data-testid="shell">{children}</div>,
}));
vi.mock("@/components/document-title", () => ({ DocumentTitle: () => null }));
vi.mock("@/components/session-error-notice", () => ({ SessionErrorNotice: () => null }));

function renderAt(pathname: string): void {
  mockPathname.mockReturnValue(pathname);
  render(
    <Providers siteTitle="Example" homePath="/dashboard" initialLocale="en" fullPagePaths={["/app/*"]} headerlessPaths={["/login"]}>
      <main data-testid="page" />
    </Providers>
  );
}

describe("Providers page chrome", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders a full-page path without header, navigation or shell", () => {
    renderAt("/app/editor");

    expect(screen.getByTestId("page")).toBeInTheDocument();
    expect(screen.queryByTestId("header")).not.toBeInTheDocument();
    expect(screen.queryByTestId("navigation")).not.toBeInTheDocument();
    expect(screen.queryByTestId("shell")).not.toBeInTheDocument();
  });

  it("renders a headerless path inside the shell without header", () => {
    renderAt("/login");

    expect(screen.getByTestId("shell")).toContainElement(screen.getByTestId("page"));
    expect(screen.queryByTestId("header")).not.toBeInTheDocument();
  });

  it("renders other paths with header and shell", () => {
    renderAt("/dashboard");

    expect(screen.getByTestId("header")).toBeInTheDocument();
    expect(screen.getByTestId("shell")).toContainElement(screen.getByTestId("page"));
  });
});
