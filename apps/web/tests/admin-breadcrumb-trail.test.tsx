import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { click, render, settle } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { resolveAdminBreadcrumb } from "../src/features/admin/config/admin-sidebar.config.ts";

const { AdminBreadcrumb } =
  await import("../src/features/admin/components/molecules/admin-breadcrumb.tsx");
const { AdminBreadcrumbProvider, useAdminBreadcrumbTrail } =
  await import("../src/features/admin/hooks/use-admin-breadcrumb-trail.tsx");

function Level({
  order,
  label,
  onSelect,
}: {
  order: number;
  label: string;
  onSelect?: () => void;
}) {
  useAdminBreadcrumbTrail(order, [{ key: label, label, onSelect }]);
  return null;
}

function Harness({
  path,
  children,
}: {
  path: string;
  children?: React.ReactNode;
}) {
  return (
    <AdminBreadcrumbProvider>
      <AdminBreadcrumb crumbs={resolveAdminBreadcrumb(path)} />
      {children}
    </AdminBreadcrumbProvider>
  );
}

function trail(container: HTMLElement) {
  return Array.from(
    container.querySelectorAll("[data-slot='breadcrumb-list'] > li:not([role='presentation'])"),
  ).map((item) => item.textContent?.trim());
}

test("in-page levels extend the route trail in order, and only the last crumb is the current page", async () => {
  setAppLocale("en");
  const container = render(
    <Harness path="/admin/legal-source-versions/v1">
      {/* Deliberately registered deepest-first: ordering must not depend on mount order. */}
      <Level order={30} label="Rule A" />
      <Level order={10} label="Version v5" onSelect={() => undefined} />
    </Harness>,
  );
  await settle();
  const items = trail(container);
  assert.equal(items[0], "Admin");
  assert.deepEqual(items.slice(-2), ["Version v5", "Rule A"]);
  const current = container.querySelectorAll("[aria-current='page']");
  assert.equal(current.length, 1);
  assert.equal(current[0].textContent, "Rule A");
});

test("an in-page crumb that is no longer last navigates through its callback", async () => {
  setAppLocale("en");
  let selected = 0;
  const container = render(
    <Harness path="/admin/legal-source-versions/v1">
      <Level order={10} label="Build rules" onSelect={() => (selected += 1)} />
      <Level order={30} label="Rule A" />
    </Harness>,
  );
  await settle();
  const button = Array.from(container.querySelectorAll("button")).find(
    (node) => node.textContent === "Build rules",
  );
  assert.ok(button, "the intermediate in-page crumb must be clickable");
  click(button);
  assert.equal(selected, 1);
});

test("a level that closes drops its crumbs and the route crumb becomes current again", async () => {
  setAppLocale("en");
  function Toggle() {
    const [open, setOpen] = React.useState(true);
    return (
      <>
        <button type="button" data-testid="close" onClick={() => setOpen(false)} />
        {open ? <Level order={20} label="Rule A" /> : null}
      </>
    );
  }
  const container = render(
    <Harness path="/admin/compliance-rule-sets">
      <Toggle />
    </Harness>,
  );
  await settle();
  assert.equal(trail(container).at(-1), "Rule A");
  click(container.querySelector("[data-testid='close']"));
  await settle();
  const items = trail(container);
  assert.notEqual(items.at(-1), "Rule A");
  assert.equal(container.querySelectorAll("[aria-current='page']").length, 1);
});

test("static child routes appear in the route trail", () => {
  assert.deepEqual(
    resolveAdminBreadcrumb("/admin/usage/settings").map((crumb) => crumb.href),
    ["/admin/usage", null],
  );
  assert.deepEqual(
    resolveAdminBreadcrumb("/admin/tracking/capacity").map((crumb) => crumb.href),
    ["/admin/tracking", null],
  );
});

test("top-level section separator renders ChevronRightIcon and swaps to ChevronDownIcon with sibling admin pages on click", async () => {
  setAppLocale("en");
  const container = render(<Harness path="/admin/billing" />);
  await settle();
  const trigger = container.querySelector("[data-slot='dropdown-menu-trigger']");
  assert.ok(trigger, "section separator must render a DropdownMenuTrigger");
  assert.equal(
    container.querySelector("[aria-current='page']")?.textContent,
    "Billing & Revenue",
  );
  assert.ok(trigger.querySelector("svg.lucide-chevron-right"));
  assert.equal(trigger.querySelector("svg.lucide-chevron-down"), null);
  click(trigger);
  await settle();
  assert.ok(trigger.querySelector("svg.lucide-chevron-down"));
  assert.equal(trigger.querySelector("svg.lucide-chevron-right"), null);
  const links = Array.from(
    document.body.querySelectorAll("[data-slot='dropdown-menu-item']"),
  ).map((item) => item.getAttribute("href"));
  assert.ok(links.includes("/admin"));
  assert.ok(links.includes("/admin/users"));
  assert.ok(links.includes("/admin/billing"));
  assert.ok(links.includes("/admin/legal-source-versions"));
});

test("in-page crumb with siblings switches via DropdownMenu", async () => {
  setAppLocale("en");
  let switchedTo = "";
  function TabbedLevel() {
    useAdminBreadcrumbTrail(10, [
      {
        key: "tab",
        label: "Documents",
        siblings: [
          {
            key: "documents",
            label: "Documents",
            active: true,
            onSelect: () => {
              switchedTo = "documents";
            },
          },
          {
            key: "build",
            label: "Build rules",
            onSelect: () => {
              switchedTo = "build";
            },
          },
        ],
      },
    ]);
    return null;
  }
  const container = render(
    <Harness path="/admin/legal-source-versions/v1">
      <TabbedLevel />
    </Harness>,
  );
  await settle();
  const triggers = container.querySelectorAll("[data-slot='dropdown-menu-trigger']");
  const tabTrigger = triggers[triggers.length - 1];
  assert.ok(tabTrigger);
  click(tabTrigger);
  await settle();
  const buildItem = Array.from(
    document.body.querySelectorAll("[data-slot='dropdown-menu-item']"),
  ).find((item) => item.textContent?.trim() === "Build rules");
  assert.ok(buildItem, "sibling tab item must appear in dropdown menu");
  click(buildItem);
  assert.equal(switchedTo, "build");
});
