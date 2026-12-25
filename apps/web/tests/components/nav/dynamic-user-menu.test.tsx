import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DynamicUserMenu } from "@/components/nav/dynamic-user-menu";
import type { NavSectionWithIcons } from "@/lib/nav/types";
import { I18nProvider } from "@/contexts/i18n-context";

const mockPush = vi.fn();
const mockLogout = vi.fn();
const mockUseAuth = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => mockUseAuth(),
}));

const sections: NavSectionWithIcons[] = [
  {
    id: "core.account",
    label: "Account",
    order: 100,
    items: [
      {
        id: "app.theme.toggle",
        label: "Theme",
        href: "#",
        order: 10,
      },
      {
        id: "core.profile",
        label: "Profile",
        href: "/profile",
        order: 100,
      },
      {
        id: "core.logout",
        label: "Log out",
        href: "#",
        order: 9999,
      },
    ],
  },
];

describe("DynamicUserMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.cookie = "";
    document.documentElement.classList.remove("dark");
    document.documentElement.removeAttribute("data-theme");
    mockUseAuth.mockReturnValue({
      user: {
        id: 1,
        email: "user@example.com",
        fullName: "User Example",
        avatarUrl: null,
      },
      logout: mockLogout,
    });
  });

  it("renders the theme toggle as a menu item", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <DynamicUserMenu sections={sections} />
      </I18nProvider>
    );

    await user.click(screen.getByTestId("user-menu"));

    expect(screen.getByText("Theme")).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Theme Switch to dark mode" })
    ).toBeInTheDocument();
  });

  it("toggles dark mode and writes the theme cookie", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <DynamicUserMenu sections={sections} />
      </I18nProvider>
    );

    await user.click(screen.getByTestId("user-menu"));
    const themeItem = screen.getByRole("menuitem", { name: "Theme Switch to dark mode" });

    expect(document.documentElement.classList.contains("dark")).toBe(false);
    await user.click(themeItem);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.cookie).toContain("saas-theme=dark");
  });

  it("toggles the theme from the keyboard and stays open", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <DynamicUserMenu sections={sections} />
      </I18nProvider>
    );

    screen.getByTestId("user-menu").focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("menuitem", { name: "Theme Switch to dark mode" })).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(
      screen.getByRole("menuitem", { name: "Theme Switch to light mode" })
    ).toBeInTheDocument();
  });
});
