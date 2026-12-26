import React, { useEffect } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { ShellWrapper } from "@/components/shells/shell-wrapper";
import { I18nProvider } from "@/contexts/i18n-context";

const mockUsePathname = vi.fn();
const mockUseDesign = vi.fn();
const mockUseNavigation = vi.fn();

vi.mock("next/navigation", () => ({ usePathname: () => mockUsePathname() }));

vi.mock("@/contexts/design-context", () => ({
  useDesign: () => mockUseDesign(),
}));

vi.mock("@/contexts/navigation-context", () => ({
  useNavigation: () => mockUseNavigation(),
}));

const nav = { main: [], admin: [], userMenu: [] };
const navContext = {
  userRole: null,
  entitlements: new Set<string>(),
  tenantId: null,
  tierLevel: 0,
  hasMultipleTenants: false,
};

function DesignShell({ children }: { children: React.ReactNode }): React.ReactElement {
  return <div data-testid="design-shell">{children}</div>;
}

const design = {
  adminOverride: { shell: { Shell: DesignShell } },
  authOverride: { shell: { Shell: DesignShell } },
};

let mounts = 0;

function MountCounter(): React.ReactElement {
  useEffect(() => {
    mounts += 1;
  }, []);
  return <div>Page</div>;
}

function renderShell(isLoading: boolean): React.ReactElement {
  mockUseNavigation.mockReturnValue({ nav, navContext, isLoading });
  return (
    <I18nProvider initialLocale="en">
      <ShellWrapper>
        <MountCounter />
      </ShellWrapper>
    </I18nProvider>
  );
}

describe("ShellWrapper", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mounts = 0;
  });

  it.each([
    ["auth", "/login"],
    ["admin", "/admin/dashboard"],
  ])(
    "keeps the %s design shell and the page mounted while navigation reloads",
    (_area, pathname) => {
      mockUsePathname.mockReturnValue(pathname);
      mockUseDesign.mockReturnValue({ design, isSafeMode: false });

      const { rerender } = render(renderShell(true));
      for (const isLoading of [false, true, false]) {
        rerender(renderShell(isLoading));
        expect(mounts).toBe(1);
        expect(screen.getByTestId("design-shell")).toBeInTheDocument();
      }

      expect(screen.getByText("Page")).toBeInTheDocument();
    }
  );

  it("uses the default shell in safe mode", () => {
    mockUsePathname.mockReturnValue("/login");
    mockUseDesign.mockReturnValue({ design, isSafeMode: true });

    render(renderShell(false));

    expect(screen.queryByTestId("design-shell")).not.toBeInTheDocument();
    expect(screen.getByText("Page")).toBeInTheDocument();
  });
});
