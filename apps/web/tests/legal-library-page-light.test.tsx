import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The DOM globals must exist before the UI primitives (base-ui select) are loaded.
import { installFetch, render, settle } from "./support/dom.ts";
import { LegalLibraryPage } from "../src/features/legal-library/components/organisms/legal-library-page.tsx";
import { setAppLocale } from "../src/lib/locale.ts";

/** Figma `25 Workspace · Legal Library`: version banner, search plus a second filter, document cards with a one-line meta, and a count footer. */
const doc = (id: string, title: string, status: string, chunks: number) => ({
  id,
  documentId: `DOC-${id}`,
  title,
  sourceUrl: "https://example.test/source",
  sourceEffectStatus: status,
  effectiveDate: "2024-12-25",
  chunkCount: chunks,
  mediaType: null,
  hasOriginal: true,
});
const library = {
  versionId: "v1",
  version: "2024.Q4-VN",
  // The active version label identifies the library in strict API payloads.
  activatedAt: "2024-12-25T00:00:00.000Z",
  documents: [
    doc("a", "Nghị định 147/2024/NĐ-CP", "EFFECTIVE", 154),
    doc("b", "Nghị định 13/2023/NĐ-CP", "EFFECTIVE", 2),
    doc("c", "Example Records Guide", "SUPERSEDED", 3),
  ],
};

let stub: ReturnType<typeof installFetch> | null = null;

async function mount() {
  stub = installFetch({ "GET /api/legal-library": library });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <LegalLibraryPage />
    </QueryClientProvider>,
  );
  await settle();
  return view;
}

const typeInto = (input: HTMLInputElement, value: string) =>
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => setAppLocale("en"));
afterEach(() => {
  stub?.restore();
  stub = null;
  setAppLocale("en");
});

describe("Figma 25 Legal library", () => {
  it("shows the active version banner, the controls, one card per document and the count footer", async () => {
    const root = await mount();
    const banner = root.querySelector('[data-slot="legal-source-banner"]');
    assert.ok(banner, "version banner");
    assert.match(banner.textContent ?? "", /Active legal source version/);
    assert.match(banner.textContent ?? "", /2024\.Q4-VN/);
    // The single legal library is identified by its version alone; no source name is shown.
    assert.doesNotMatch(banner.textContent ?? "", /National Legal Database/);
    assert.ok(root.querySelector('input[type="search"]'), "search");
    assert.ok(
      root.querySelector('[aria-label="Filter by source effect status"]'),
      "status filter",
    );
    const cards = root.querySelectorAll("article");
    assert.equal(cards.length, 3);
    // Date and provision count are one meta line, as in the Figma card.
    assert.match(cards[0].textContent ?? "", /2024-12-25 · 154 provisions/);
    assert.match(root.textContent ?? "", /Showing 3 of 3 documents/);
  });

  it("narrows the list by title or document number and keeps the total in the footer", async () => {
    const root = await mount();
    const search = root.querySelector(
      'input[type="search"]',
    ) as HTMLInputElement;
    typeInto(search, "records");
    assert.equal(root.querySelectorAll("article").length, 1);
    assert.match(root.textContent ?? "", /Showing 1 of 3 documents/);
    typeInto(search, "DOC-b");
    assert.equal(root.querySelectorAll("article").length, 1);
    assert.match(root.textContent ?? "", /Nghị định 13\/2023\/NĐ-CP/);
    typeInto(search, "no such document");
    assert.equal(root.querySelectorAll("article").length, 0);
    assert.match(root.textContent ?? "", /No documents match your search\./);
  });
});
