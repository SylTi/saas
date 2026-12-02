import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { TenantSwitcher } from "@/components/tenant-switcher";

const { list, switchTenant } = vi.hoisted(() => ({
  list: vi.fn(),
  switchTenant: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { id: 1, currentTenantId: 7 }, refreshUser: vi.fn() }),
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
});
