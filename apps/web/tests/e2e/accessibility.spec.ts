import { test, expect, type Page } from '@playwright/test';

/**
 * CLT-R-008 — automated accessibility evidence for Gate 5.
 *
 * The fifth device pass (reports/GATE5-DEVICE-RUN.md) recorded that outside M2
 * `verify-gates.ts` scored Gate 5 as "`pnpm test:e2e` exited 0", which measured
 * no contrast and never emulated an accessibility preference. These cases close
 * the automatable part only:
 *
 *   1. WCAG 2.1 AA contrast (4.5:1) for the design tokens in both themes, read
 *      from the stylesheet the app actually ships rather than from the hex
 *      comments in app.css;
 *   2. `prefers-reduced-motion: reduce` collapses transition and animation
 *      duration;
 *   3. `prefers-reduced-transparency: reduce` removes backdrop blur from glass
 *      surfaces.
 *
 * Haptics, WebView fallback, focus order on real hardware and physical-device
 * rendering are not provable by browser automation and stay on
 * GATE5_PHYSICAL_DEVICE_CHECKLIST.md. No database writes and no credentials are
 * needed: the probes measure resolved computed styles on the public login page.
 */

const AA_NORMAL_TEXT = 4.5;

interface TokenPair {
  label: string;
  fg: string;
  bg: string;
}

/**
 * Pairs the design system actually paints. `--c-*` channels are used as text on
 * the page background (ReceiptBreakdown, method pills), and `--muted`/`--accent`
 * appear on both `--bg` and `--surface` cards, so both grounds are measured.
 */
const TOKEN_PAIRS: TokenPair[] = [
  { label: 'ink on bg', fg: 'var(--ink)', bg: 'var(--bg)' },
  { label: 'ink on surface', fg: 'var(--ink)', bg: 'var(--surface)' },
  { label: 'muted on bg', fg: 'var(--muted)', bg: 'var(--bg)' },
  { label: 'muted on surface', fg: 'var(--muted)', bg: 'var(--surface)' },
  { label: 'accent on bg', fg: 'var(--accent)', bg: 'var(--bg)' },
  { label: 'accent on surface', fg: 'var(--accent)', bg: 'var(--surface)' },
  { label: 'commission on bg', fg: 'var(--c-commission)', bg: 'var(--bg)' },
  { label: 'vat on bg', fg: 'var(--c-vat)', bg: 'var(--bg)' },
  { label: 'bkash on bg', fg: 'var(--c-bkash)', bg: 'var(--bg)' },
  { label: 'visa on bg', fg: 'var(--c-visa)', bg: 'var(--bg)' },
  { label: 'mastercard on bg', fg: 'var(--c-mastercard)', bg: 'var(--bg)' },
];

const BUTTON_VARIANTS = ['commission', 'vat', 'bkash', 'visa', 'mastercard'] as const;
// One measurement per variant: the label colour the button paints on its own fill.
// (The frosted build measured two gradient stops, --c1/--c2, against both the glass
// and the surface; that reskin removed the stops and the `.btn-label` span, so those
// six probes per variant measured a combination no screen renders.)
// CLT-T-159: the primary `.btn-stamp` label colour is measured on its own fill too.
const EXPECTED_CONTRAST_COUNT = TOKEN_PAIRS.length + BUTTON_VARIANTS.length + 1;

interface ContrastRequest {
  theme: 'light' | 'dark';
  pairs: TokenPair[];
  variants?: readonly string[];
  /** CSS colour painted underneath the measured surfaces. Defaults to the page ground. */
  base?: string;
}

/**
 * Resolves any CSS colour (token or literal, including `oklab()` with alpha), composites
 * it the way the screen does, and returns WCAG contrast ratios for each pair.
 */
async function measureContrast(
  page: Page,
  request: ContrastRequest,
): Promise<Array<{ label: string; ratio: number }>> {
  return page.evaluate(
    ({ theme, pairs, variants, base }) => {
      const root = document.documentElement;
      const previous = root.getAttribute('data-theme');
      if (theme === 'dark') root.setAttribute('data-theme', 'dark');
      else root.removeAttribute('data-theme');

      const host = document.createElement('div');
      host.style.position = 'fixed';
      host.style.left = '-10000px';
      host.style.top = '0';
      document.body.appendChild(host);

      type Rgba = [number, number, number, number];

      const parseNumericToken = (token: string, scale255 = false): number => {
        const trimmed = token.trim();
        if (trimmed.endsWith('%')) {
          const pct = Number(trimmed.slice(0, -1));
          if (!Number.isFinite(pct)) throw new Error(`unparseable percentage token: ${token}`);
          return scale255 ? (pct / 100) * 255 : pct / 100;
        }
        const n = Number(trimmed);
        if (!Number.isFinite(n)) throw new Error(`unparseable numeric token: ${token}`);
        return n;
      };

      const linToSrgb255 = (linear: number): number => {
        const clamped = Math.min(1, Math.max(0, linear));
        const srgb =
          clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
        return srgb * 255;
      };

      const oklabToRgba = (L: number, a: number, b: number, alpha: number): Rgba => {
        const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
        const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
        const s_ = L - 0.0894841775 * a - 1.291485548 * b;
        const l = l_ * l_ * l_;
        const m = m_ * m_ * m_;
        const s = s_ * s_ * s_;
        const r = linToSrgb255(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
        const g = linToSrgb255(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
        const bl = linToSrgb255(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
        return [r, g, bl, alpha];
      };

      const parseRgba = (css: string): Rgba => {
        const rgbMatch = css.trim().match(/^rgba?\(([^)]+)\)$/i);
        if (rgbMatch) {
          const parts = rgbMatch[1].split(/[,/\s]+/).filter(Boolean);
          if (parts.length !== 3 && parts.length !== 4) {
            throw new Error(`unparseable rgb/rgba colour: ${css}`);
          }
          const r = parseNumericToken(parts[0], true);
          const g = parseNumericToken(parts[1], true);
          const b = parseNumericToken(parts[2], true);
          const a = parts.length === 4 ? parseNumericToken(parts[3], false) : 1;
          return [r, g, b, a];
        }

        const srgbMatch = css.trim().match(/^color\(\s*srgb\s+([^)]+)\)$/i);
        if (srgbMatch) {
          const parts = srgbMatch[1].split(/[/\s]+/).filter(Boolean);
          if (parts.length !== 3 && parts.length !== 4) {
            throw new Error(`unparseable color(srgb) colour: ${css}`);
          }
          const r = parseNumericToken(parts[0], false) * 255;
          const g = parseNumericToken(parts[1], false) * 255;
          const b = parseNumericToken(parts[2], false) * 255;
          const a = parts.length === 4 ? parseNumericToken(parts[3], false) : 1;
          return [r, g, b, a];
        }

        const oklabMatch = css.trim().match(/^oklab\(([^)]+)\)$/i);
        if (oklabMatch) {
          const parts = oklabMatch[1].split(/[/\s]+/).filter(Boolean);
          if (parts.length !== 3 && parts.length !== 4) {
            throw new Error(`unparseable oklab colour: ${css}`);
          }
          const L = parseNumericToken(parts[0], false);
          const a = parseNumericToken(parts[1], false);
          const b = parseNumericToken(parts[2], false);
          const alpha = parts.length === 4 ? parseNumericToken(parts[3], false) : 1;
          return oklabToRgba(L, a, b, alpha);
        }

        throw new Error(`unparseable colour: ${css}`);
      };

      const compositeOver = (
        [fr, fg, fb, fa]: Rgba,
        [br, bg, bb]: [number, number, number],
      ): [number, number, number] => [
        fr * fa + br * (1 - fa),
        fg * fa + bg * (1 - fa),
        fb * fa + bb * (1 - fa),
      ];

      const luminance = ([r, g, b]: [number, number, number]): number => {
        const channel = (value: number): number => {
          const s = value / 255;
          return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };

      const contrastRatio = (
        fg: [number, number, number],
        bg: [number, number, number],
      ): number => {
        const fgLum = luminance(fg);
        const bgLum = luminance(bg);
        const ratio = (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05);
        return Math.round(ratio * 100) / 100;
      };

      const resolveOn = (
        parent: HTMLElement,
        value: string,
        property: 'color' | 'background-color',
      ): string => {
        const el = document.createElement('span');
        el.style.setProperty(property, value);
        el.textContent = 'probe';
        parent.appendChild(el);
        const computed = getComputedStyle(el).getPropertyValue(property);
        el.remove();
        return computed;
      };

      const baseBg = compositeOver(
        parseRgba(resolveOn(host, base, 'background-color')),
        [255, 255, 255],
      );
      const results = pairs.map((pair) => {
        const bg = compositeOver(parseRgba(resolveOn(host, pair.bg, 'background-color')), baseBg);
        const fg = compositeOver(parseRgba(resolveOn(host, pair.fg, 'color')), bg);
        return { label: pair.label, ratio: contrastRatio(fg, bg) };
      });

      for (const variant of variants) {
        const btn = document.createElement('button');
        btn.className = `glass btn-glass btn--${variant}`;
        btn.textContent = 'probe';
        host.appendChild(btn);

        const styles = getComputedStyle(btn);
        const fill = compositeOver(parseRgba(styles.backgroundColor), baseBg);
        const label = compositeOver(parseRgba(styles.color), fill);
        results.push({
          label: `.btn--${variant} label on its fill`,
          ratio: contrastRatio(label, fill),
        });

        btn.remove();
      }

      // CLT-T-159: the one primary action (`.btn-stamp`) keeps its white label on the
      // jet-red plate in both themes, with the top-edge sheen painted as background-image
      // (the fill colour underneath is what text contrast is measured against).
      const primary = document.createElement('button');
      primary.className = 'glass btn-glass btn-stamp';
      primary.innerHTML = '<span class="btn-label">probe</span>';
      host.appendChild(primary);
      {
        const styles = getComputedStyle(primary);
        const fill = compositeOver(parseRgba(styles.backgroundColor), baseBg);
        const labelEl = primary.querySelector('span')!;
        const label = compositeOver(parseRgba(getComputedStyle(labelEl).color), fill);
        results.push({
          label: '.btn-stamp label on its fill',
          ratio: contrastRatio(label, fill),
        });
      }
      primary.remove();

      host.remove();
      if (previous === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', previous);

      return results;
    },
    {
      theme: request.theme,
      pairs: request.pairs,
      variants: request.variants ? [...request.variants] : [...BUTTON_VARIANTS],
      base: request.base ?? 'var(--bg)',
    },
  );
}

/** The design-token half of the audit: every pair the shipped stylesheet paints. */
function measureTokenContrast(
  page: Page,
  theme: 'light' | 'dark',
): Promise<Array<{ label: string; ratio: number }>> {
  return measureContrast(page, { theme, pairs: TOKEN_PAIRS });
}

/** Reads the durations the browser computes for a glass button and an animated box. */
async function measureMotion(page: Page): Promise<{
  reducedMotionMatches: boolean;
  transitionSeconds: number;
  animationSeconds: number;
}> {
  return page.evaluate(() => {
    const seconds = (value: string): number => {
      const first = value.split(',')[0].trim();
      return first.endsWith('ms') ? parseFloat(first) / 1000 : parseFloat(first);
    };

    const host = document.createElement('div');
    host.style.position = 'fixed';
    host.style.left = '-10000px';
    document.body.appendChild(host);

    const button = document.createElement('button');
    button.className = 'btn-glass';
    button.textContent = 'probe';
    host.appendChild(button);

    const animated = document.createElement('div');
    animated.style.animation = 'clt-a11y-probe 2s linear infinite';
    host.appendChild(animated);

    const result = {
      reducedMotionMatches: matchMedia('(prefers-reduced-motion: reduce)').matches,
      transitionSeconds: seconds(getComputedStyle(button).transitionDuration),
      animationSeconds: seconds(getComputedStyle(animated).animationDuration),
    };

    host.remove();
    return result;
  });
}

test.describe('Gate 5 automated accessibility evidence (CLT-R-008)', () => {
  // A cold dev-server start serves the SPA shell before the module graph and
  // stylesheet land; measuring then reads an empty body and no token values.
  test.setTimeout(60_000);

  test.beforeEach(async ({ page }) => {
    // Public route: no credentials, no database writes.
    await page.goto('/login', { waitUntil: 'load' });
    await expect(page.locator('#login-email')).toBeVisible({ timeout: 30_000 });
    // Do not measure a page whose stylesheet has not applied yet.
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
          ),
        { timeout: 15_000 },
      )
      .not.toBe('');
  });

  test('light theme design tokens meet WCAG AA (4.5:1) for normal text', async ({ page }) => {
    const results = await measureTokenContrast(page, 'light');
    expect(results.length).toBe(EXPECTED_CONTRAST_COUNT);
    for (const { label, ratio } of results) {
      expect(
        ratio,
        `light: ${label} is ${ratio}:1, below the 4.5:1 AA minimum`,
      ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
    }
  });

  test('dark theme design tokens meet WCAG AA (4.5:1) for normal text', async ({ page }) => {
    const results = await measureTokenContrast(page, 'dark');
    expect(results.length).toBe(EXPECTED_CONTRAST_COUNT);
    for (const { label, ratio } of results) {
      expect(
        ratio,
        `dark: ${label} is ${ratio}:1, below the 4.5:1 AA minimum`,
      ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
    }
  });

  test('default motion is present, so the reduced-motion case cannot pass vacuously', async ({
    page,
  }) => {
    const motion = await measureMotion(page);
    expect(motion.reducedMotionMatches).toBe(false);
    expect(
      motion.transitionSeconds,
      'the glass button should animate at 120ms unless reduced motion is requested',
    ).toBeGreaterThan(0.05);
    expect(
      motion.animationSeconds,
      'the baseline 2s CSS animation probe should remain > 1s unless reduced motion is active',
    ).toBeGreaterThan(1);
  });

  test('prefers-reduced-motion: reduce collapses transition and animation duration', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const motion = await measureMotion(page);

    expect(motion.reducedMotionMatches).toBe(true);
    expect(
      motion.transitionSeconds,
      `transition-duration stayed at ${motion.transitionSeconds}s under reduced motion`,
    ).toBeLessThanOrEqual(0.02);
    expect(
      motion.animationSeconds,
      `animation-duration stayed at ${motion.animationSeconds}s under reduced motion`,
    ).toBeLessThanOrEqual(0.02);
  });

  // The rule this case used to demand — a prefers-reduced-transparency block that
  // disables `backdrop-filter` on `.glass` — cannot exist in a correct build of this
  // design. The Jet-Age Coupon Wallet reskin (a8caa5d) removed backdrop blur from
  // every glass surface: `.glass` is solid coupon stock and `.glass-subtle` is the
  // only translucent one (a 62% color-mix of `--surface`). A blur-disabling rule for
  // `.glass` would be dead CSS that never matches a filtered element, so the old
  // assertion failed on the shipped stylesheet while the app honoured the preference
  // correctly. This case now asserts the contract the app actually owes: the media
  // block reaches the browser and neutralises the transparency of the surface that
  // has any.
  test('the shipped stylesheet neutralises glass transparency under reduced transparency', async ({
    page,
  }) => {
    const matched = await page.evaluate(() => {
      const hits: string[] = [];

      const walk = (rules: CSSRuleList): void => {
        for (const rule of Array.from(rules)) {
          const anyRule = rule as CSSRule & {
            conditionText?: string;
            cssText?: string;
            cssRules?: CSSRuleList;
          };
          if (
            typeof anyRule.conditionText === 'string' &&
            /prefers-reduced-transparency/i.test(anyRule.conditionText)
          ) {
            hits.push(anyRule.cssText);
          }
          if (anyRule.cssRules) walk(anyRule.cssRules);
        }
      };

      for (const sheet of Array.from(document.styleSheets)) {
        try {
          walk(sheet.cssRules);
        } catch {
          // A cross-origin sheet cannot be inspected; none are expected here.
        }
      }

      return hits;
    });

    expect(
      matched.length,
      'no @media (prefers-reduced-transparency: reduce) rule reached the browser',
    ).toBeGreaterThan(0);
    const glassRule = matched.find(
      (text) => /\.glass-subtle/.test(text) && /background/i.test(text),
    );
    expect(
      glassRule,
      'the reduced-transparency rule does not repaint .glass-subtle with a solid background',
    ).toBeTruthy();
    // `!important` is what lets the rule beat the utility classes that set the
    // translucent background in the first place.
    expect(glassRule!, 'the reduced-transparency background must be declared !important').toMatch(
      /!important/,
    );

    // The static rule is not enough: prove the preference reaches the rendered
    // surface, i.e. the translucent card resolves to the opaque surface colour.
    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
    });
    expect(
      await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches),
      'Chromium automation must expose prefers-reduced-transparency media feature emulation',
    ).toBe(true);

    const resolved = await page.evaluate(() => {
      const host = document.createElement('div');
      host.style.position = 'fixed';
      host.style.left = '-10000px';
      document.body.appendChild(host);

      const subtle = document.createElement('div');
      subtle.className = 'glass-subtle';
      host.appendChild(subtle);

      const solid = document.createElement('div');
      solid.style.background = 'var(--surface)';
      host.appendChild(solid);

      const result = {
        subtle: getComputedStyle(subtle).backgroundColor,
        solid: getComputedStyle(solid).backgroundColor,
      };
      host.remove();
      return result;
    });

    expect(
      resolved.subtle,
      `the translucent surface stayed at ${resolved.subtle} under reduced transparency`,
    ).toBe(resolved.solid);
  });

  test('prefers-reduced-transparency: reduce removes backdrop blur where the engine supports it', async ({
    page,
  }) => {
    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
    });

    const supported = await page.evaluate(
      () => matchMedia('(prefers-reduced-transparency: reduce)').matches,
    );
    expect(
      supported,
      'Chromium automation must expose prefers-reduced-transparency media feature emulation',
    ).toBe(true);

    const glass = await page.evaluate(() => {
      const host = document.createElement('div');
      host.style.position = 'fixed';
      host.style.left = '-10000px';
      document.body.appendChild(host);

      const el = document.createElement('div');
      el.className = 'glass';
      el.textContent = 'probe';
      host.appendChild(el);

      const styles = getComputedStyle(el);
      const result = {
        backdropFilter: styles.backdropFilter || styles.getPropertyValue('-webkit-backdrop-filter'),
        backgroundColor: styles.backgroundColor,
      };

      host.remove();
      return result;
    });

    expect(
      ['none', ''].includes(glass.backdropFilter),
      `backdrop-filter was "${glass.backdropFilter}" with reduced transparency requested`,
    ).toBe(true);
  });
});

/**
 * CLT-T-100 — the "Try the live demo" link the production login now paints above the
 * form. The Gate 5 cases above measure design tokens and synthetic buttons; none of
 * them reads a control the login page actually renders, so this link could have
 * shipped with low-contrast text, a 20px tap target or a broken tab order and the
 * suite would still pass. These cases close that gap at phone width.
 *
 * They run only when the build under test carries `PUBLIC_DEMO_URL`; without it the
 * link does not exist, so the block is skipped rather than asserting on nothing.
 */
const PHONE_WIDTH = { width: 390, height: 844 } as const;

const DEMO_URL = (() => {
  const raw = process.env.PUBLIC_DEMO_URL?.trim();
  return raw && /^https:\/\//i.test(raw) ? raw : null;
})();

interface DemoLinkProbe {
  width: number;
  height: number;
  background: string;
  colours: Array<{ label: string; colour: string; fontSize: string }>;
}

/** Reads the link's painted fill and each text span's resolved colour for one theme. */
async function probeDemoLink(page: Page, theme: 'light' | 'dark'): Promise<DemoLinkProbe> {
  return page.evaluate((theme) => {
    const root = document.documentElement;
    const previous = root.getAttribute('data-theme');
    if (theme === 'dark') root.setAttribute('data-theme', 'dark');
    else root.removeAttribute('data-theme');

    const el = document.querySelector<HTMLElement>('[data-testid="demo-link"]');
    if (!el) throw new Error('the demo link is not rendered');

    // The anchor paints with `transition-colors` (150ms). Reading a colour mid-flight
    // compares the previous theme's ink against the new theme's fill, so hold the
    // transition still for the measurement and put it back afterwards.
    const declaredTransition = el.style.transition;
    el.style.transition = 'none';
    const rect = el.getBoundingClientRect();
    const result = {
      width: rect.width,
      height: rect.height,
      background: getComputedStyle(el).backgroundColor,
      colours: [...el.querySelectorAll<HTMLElement>('span')]
        .filter((span) => (span.textContent ?? '').trim().length > 0)
        .map((span, index) => ({
          label: `demo link text ${index + 1}`,
          colour: getComputedStyle(span).color,
          fontSize: getComputedStyle(span).fontSize,
        })),
    };

    if (previous === null) root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', previous);
    el.style.transition = declaredTransition;
    return result;
  }, theme);
}

test.describe('CLT-T-100 demo link on the login page', () => {
  test.setTimeout(60_000);
  test.skip(!DEMO_URL, 'PUBLIC_DEMO_URL is not set for the build under test');

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ ...PHONE_WIDTH });
    await page.goto('/login', { waitUntil: 'load' });
    await expect(page.getByTestId('demo-link')).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
          ),
        { timeout: 15_000 },
      )
      .not.toBe('');
  });

  test('is a 44px target at phone width and points at the configured demo', async ({ page }) => {
    const link = page.getByTestId('demo-link');
    await expect(link).toHaveAttribute('href', new URL(DEMO_URL!).toString());
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);

    for (const theme of ['light', 'dark'] as const) {
      const probe = await probeDemoLink(page, theme);
      expect(probe.width, `${theme}: demo link width`).toBeGreaterThanOrEqual(44);
      expect(probe.height, `${theme}: demo link height`).toBeGreaterThanOrEqual(44);
    }
  });

  test('its text keeps 4.5:1 contrast in both themes', async ({ page }) => {
    for (const theme of ['light', 'dark'] as const) {
      const probe = await probeDemoLink(page, theme);
      expect(probe.colours.length, `${theme}: the link paints a title and a hint span`).toBe(2);
      const results = await measureContrast(page, {
        theme,
        base: 'var(--surface)',
        variants: [],
        pairs: probe.colours.map((text) => ({
          label: `${theme}: ${text.label} at ${text.fontSize}`,
          fg: text.colour,
          bg: probe.background,
        })),
      });
      for (const { label, ratio } of results) {
        expect(ratio, `${label} is ${ratio}:1, below the 4.5:1 AA minimum`).toBeGreaterThanOrEqual(
          AA_NORMAL_TEXT,
        );
      }
    }
  });

  test('is the first keyboard stop and shows a visible focus indicator', async ({ page }) => {
    const link = page.getByTestId('demo-link');
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();

    const focus = await link.evaluate((el) => {
      const styles = getComputedStyle(el);
      return {
        boxShadow: styles.boxShadow,
        outlineStyle: styles.outlineStyle,
        outlineWidth: styles.outlineWidth,
      };
    });
    const ring = focus.boxShadow !== '' && focus.boxShadow !== 'none';
    const outline = focus.outlineStyle !== 'none' && parseFloat(focus.outlineWidth) > 0;
    expect(ring || outline, `no visible focus indicator: ${JSON.stringify(focus)}`).toBe(true);

    await page.keyboard.press('Tab');
    await expect(page.locator('#login-email')).toBeFocused();
  });
});
