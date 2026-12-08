import assert from "node:assert/strict";

// Measure resolved theme colors in the production component, not guessed palette contrast.
export async function checkVisibleTextContrast(page, selector = "body") {
  const result = await page.locator(selector).evaluate((root) => {
    const ctx = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });
    const color = (value) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].map((v, i) =>
        i === 3 ? v / 255 : v,
      );
    };
    const over = (a, b) =>
      a.map((v, i) => (i === 3 ? 1 : v * a[3] + b[i] * (1 - a[3])));
    const luminance = (rgb) =>
      rgb
        .slice(0, 3)
        .map((v) => v / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const failures = [],
      ratios = [],
      walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode,
        el = node.parentElement;
      if (
        !el ||
        !node.textContent.trim() ||
        el.closest('script,style,[disabled],[aria-hidden="true"]')
      )
        continue;
      const rect = el.getBoundingClientRect(),
        css = getComputedStyle(el);
      if (
        rect.width < 2 ||
        rect.height < 2 ||
        !el.getClientRects().length ||
        css.visibility === "hidden"
      )
        continue;
      let ancestors = [],
        parent = el;
      while (parent) {
        ancestors.unshift(parent);
        parent = parent.parentElement;
      }
      let bg = [255, 255, 255, 1];
      for (const p of ancestors)
        bg = over(color(getComputedStyle(p).backgroundColor), bg);
      const fg = over(color(css.color), bg),
        a = luminance(fg),
        b = luminance(bg),
        ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const size = parseFloat(css.fontSize),
        large =
          size >= 24 || (size >= 18.66 && parseInt(css.fontWeight) >= 700);
      ratios.push(ratio);
      if (ratio < (large ? 3 : 4.5))
        failures.push({ text: node.textContent.trim().slice(0, 40), ratio });
    }
    return { failures, samples: ratios.length, minimum: Math.min(...ratios) };
  });
  assert.ok(
    result.samples > 0,
    "Contrast audit must inspect actual visible text",
  );
  assert.deepEqual(
    result.failures,
    [],
    "Displayed text must meet measured AA contrast",
  );
  return result;
}

export async function settleTheme(page) {
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    );
  });
}
