import assert from "node:assert/strict";
import test from "node:test";
import { resolveAdminBreadcrumb } from "../src/features/admin/config/admin-sidebar.config";

test("rule-set routes trail back through Legal Source Versions", () => {
  const onList = resolveAdminBreadcrumb("/admin/compliance-rule-sets");
  assert.deepEqual(
    onList.map((crumb) => crumb.href),
    ["/admin/legal-source-versions", null],
  );
  const nested = resolveAdminBreadcrumb("/admin/compliance-rule-sets/abc/groups");
  assert.deepEqual(
    nested.map((crumb) => crumb.href),
    ["/admin/legal-source-versions", "/admin/compliance-rule-sets"],
  );
});

test("the section crumb is plain text on its own route and a link on nested routes", () => {
  assert.equal(resolveAdminBreadcrumb("/admin/legal-source-versions")[0].href, null);
  assert.equal(
    resolveAdminBreadcrumb("/admin/legal-source-versions/")[0].href,
    null,
  );
  assert.equal(
    resolveAdminBreadcrumb("/admin/legal-source-versions/v1")[0].href,
    "/admin/legal-source-versions",
  );
  assert.equal(resolveAdminBreadcrumb("/admin/overview")[0].href, null);
  assert.deepEqual(resolveAdminBreadcrumb("/admin/unknown"), []);
  assert.deepEqual(resolveAdminBreadcrumb(null), []);
});
