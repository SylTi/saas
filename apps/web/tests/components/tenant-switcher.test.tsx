import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TenantSwitcher } from "@/components/tenant-switcher";

const { auth, list, switchTenant } = vi.hoisted(() => ({
  auth: { user: { id: 1, currentTenantId: 7 }, refreshUser: vi.fn() },
  list: vi.fn(),
  switchTenant: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => auth,
}));
vi.mock("@/contexts/i18n-context", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));
vi.mock("@/lib/api", () => ({
  tenantsApi: { list, switch: switchTenant },
  ApiError: Error,
}));
vi.mock("@saas/ui/dropdown-menu", () => {
  const Container = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    DropdownMenu: Container,
    DropdownMenuContent: Container,
    DropdownMenuLabel: Container,
    DropdownMenuSeparator: Container,
    DropdownMenuTrigger: Container,
    DropdownMenuItem: ({ children, onClick }: { children: ReactNode; onClick: () => void }) =>
      <button onClick={onClick}>{children}</button>,
  };
});

describe("TenantSwitcher", () => {
  beforeEach(() => {
    list.mockReset();
    auth.user = { id: 1, currentTenantId: 7 };
  });

  it("distinguishes and switches workspaces that share a name", async () => {
    list.mockResolvedValue([
      { id: 7, name: "Shared", type: "team" },
      { id: 42, name: "Shared", type: "team" },
    ]);
    render(<TenantSwitcher />);
    const target = await screen.findByRole("button", { name: "Shared #42" });
    expect(screen.getByRole("button", { name: "Shared #7" })).toBeDefined();
    fireEvent.click(target);
    await waitFor(() => expect(switchTenant).toHaveBeenCalledWith(42));
  });

  it("lists a workspace as soon as it becomes the current one", async () => {
    const first = { id: 7, name: "First", type: "team" };
    list
      .mockResolvedValueOnce([first])
      .mockResolvedValueOnce([first, { id: 8, name: "Created", type: "team" }]);
    const { rerender } = render(<TenantSwitcher />);
    await screen.findByRole("button", { name: "First #7" });

    auth.user = { id: 1, currentTenantId: 8 };
    rerender(<TenantSwitcher />);
    expect(await screen.findByRole("button", { name: "Created #8" })).toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("offers a retry when the list cannot load", async () => {
    list
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce([{ id: 7, name: "First", type: "team" }]);
    render(<TenantSwitcher />);
    fireEvent.click(await screen.findByRole("button", { name: "tenantSwitcher.loadError" }));
    expect(await screen.findByRole("button", { name: "First #7" })).toBeInTheDocument();
    expect(screen.queryByText("tenantSwitcher.loadError")).not.toBeInTheDocument();
  });
});
