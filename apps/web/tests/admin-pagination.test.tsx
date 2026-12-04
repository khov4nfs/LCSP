import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { AdminPagination } from "../src/features/admin/components/molecules/admin-pagination.tsx";

test("single-page tables render no pagination while multi-page tables retain navigation", () => {
  assert.equal(renderToString(<AdminPagination page={1} totalPages={1} onPageChange={()=>{}} />), "");
  assert.equal((renderToString(<AdminPagination page={1} totalPages={3} onPageChange={()=>{}} />).match(/<button/g)??[]).length, 2);
});
