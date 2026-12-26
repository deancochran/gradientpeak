// @vitest-environment jsdom

import { Toaster } from "@repo/ui/components/sonner";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { UserNav } from "./user-nav";

const { signOut } = vi.hoisted(() => ({
  signOut: vi.fn<() => Promise<void>>(),
}));
vi.mock("../../lib/auth/server-actions", () => ({
  signOutAction: Object.assign(signOut, { url: "/test/sign-out" }),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: <T,>(action: T) => action,
}));
vi.mock("../providers/auth-provider", () => ({
  useAuth: () => ({ user: { id: "synthetic-user", email: "synthetic@example.invalid" } }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params: _params,
    search: _search,
    ...props
  }: ComponentProps<"a"> & { to: string; params?: unknown; search?: unknown }) => (
    <a href={to} {...props} />
  ),
}));

afterEach(() => {
  cleanup();
  signOut.mockReset();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "matchMedia");
});

it("cancels native submission, prevents repeat activation, and retains the native fallback", async () => {
  let finish!: () => void;
  signOut.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  render(<UserNav />);
  fireEvent.keyDown(screen.getByRole("button", { name: "Open user menu" }), { key: "Enter" });
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Log out" });
  const form = button.form;
  if (!form) throw new Error("Expected logout form");
  expect(form.getAttribute("action")).toBe("/test/sign-out");
  expect(form.getAttribute("method")).toBe("post");
  const event = new Event("submit", { bubbles: true, cancelable: true });
  fireEvent(form, event);
  const canceled = event.defaultPrevented;
  expect(signOut).toHaveBeenCalledTimes(1);
  const pending = screen.getByRole<HTMLButtonElement>("button", { name: "Logging out..." });
  expect(pending.disabled).toBe(true);
  fireEvent.click(pending);
  expect(signOut).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Log out" }).disabled).toBe(false);
  expect(canceled).toBe(true);
});

it("announces a failed sign-out with actionable retry guidance and permits retry", async () => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  signOut.mockRejectedValueOnce(new Error("Synthetic transport interruption"));
  signOut.mockResolvedValueOnce();
  render(
    <>
      <UserNav />
      <Toaster />
    </>,
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "Open user menu" }), { key: "Enter" });
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Log out" });
  const form = button.form;
  if (!form) throw new Error("Expected logout form");
  await act(async () => {
    fireEvent.submit(form);
  });
  expect(button.disabled).toBe(false);
  expect(signOut).toHaveBeenCalledTimes(1);
  const announcement = await screen.findByText(
    "Unable to confirm logout. Open the user menu and try Log out again.",
  );
  expect(announcement.closest("[aria-live]")?.getAttribute("aria-live")).toBe("polite");
  await act(async () => {
    fireEvent.submit(form);
  });
  expect(signOut).toHaveBeenCalledTimes(2);
});
