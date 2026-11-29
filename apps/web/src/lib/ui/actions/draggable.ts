export interface DragOptions {
  storageKey?: string;
  positionMode?: 'free' | 'bottom' | 'left' | 'right';
  onSnap?: (position: { x: number; y: number; isLowerHalf: boolean; source?: string }) => void;
  /**
   * Height of a band the shell reserves at the bottom of the viewport (the mobile action
   * dock). The pill is confined to that band, so it can only move along empty chrome and
   * never sits on top of page content. Omit for a freely floating pill.
   */
  reservedBottom?: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const INTERACTIVE_SELECTOR =
  'a, button, input, select, textarea, [role="button"], [contenteditable="true"]';

/** Minimum gap between a freely floating pill and the viewport edge. */
const EDGE_PAD = 12;
/** Gap between the pill and the bottom of the reserved dock band. */
const DOCK_PAD = 10;
/** Breathing room between the pill's top edge and the top of the reserved band. */
const DOCK_SLACK = 6;

/** True when a pointer press landed on a control that owns its own activation. */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_SELECTOR) !== null;
}

export function isOverlapping(r1: Rect, r2: Rect): boolean {
  return !(r1.right < r2.left || r1.left > r2.right || r1.bottom < r2.top || r1.top > r2.bottom);
}

export function snapToEdge(
  x: number,
  y: number,
  menuDim: { width: number; height: number },
  viewport: { width: number; height: number },
): { x: number; y: number } {
  const snapX =
    x + menuDim.width / 2 < viewport.width / 2 ? 24 : viewport.width - menuDim.width - 24;

  const clampY = Math.max(12, Math.min(viewport.height - menuDim.height - 24, y));
  return { x: snapX, y: clampY };
}

export function getPinnedPosition(
  mode: 'bottom' | 'left' | 'right',
  menuDim: { width: number; height: number },
  viewport: { width: number; height: number },
): { x: number; y: number } {
  const y = Math.max(12, viewport.height - menuDim.height - 24);
  if (mode === 'bottom') {
    return { x: Math.max(12, (viewport.width - menuDim.width) / 2), y };
  }
  if (mode === 'left') {
    return { x: 24, y };
  }
  return { x: Math.max(12, viewport.width - menuDim.width - 24), y };
}

/**
 * Vertical range the pill may occupy. With a reserved band (`reservedBottom`) the pill stays
 * inside it — the shell ends `main` above the band, so the pill has no content underneath it
 * no matter where the page is scrolled. Without a band the pill only has to stay on screen.
 */
export function getVerticalBounds(
  menuHeight: number,
  viewportHeight: number,
  reservedBottom = 0,
): { min: number; max: number } {
  if (reservedBottom > 0) {
    const min = Math.max(EDGE_PAD, viewportHeight - reservedBottom + DOCK_SLACK);
    return { min, max: Math.max(min, viewportHeight - menuHeight - DOCK_PAD) };
  }
  return { min: EDGE_PAD, max: viewportHeight - menuHeight - EDGE_PAD };
}

/** Pulls a vertical position into {@link getVerticalBounds}. */
export function clampToVerticalBounds(
  y: number,
  menuHeight: number,
  viewportHeight: number,
  reservedBottom = 0,
): number {
  const { min, max } = getVerticalBounds(menuHeight, viewportHeight, reservedBottom);
  return Math.min(max, Math.max(min, y));
}

export function calculateAvoidance(
  currentPos: { x: number; y: number },
  menuDim: { width: number; height: number },
  forbiddenRects: Rect[],
  viewport: { width: number; height: number },
): { x: number; y: number } {
  const menuRect: Rect = {
    left: currentPos.x,
    top: currentPos.y,
    right: currentPos.x + menuDim.width,
    bottom: currentPos.y + menuDim.height,
  };

  const collidingRect = forbiddenRects.find((rect) => isOverlapping(menuRect, rect));
  if (!collidingRect) {
    return currentPos;
  }

  // Check right margin dodge
  const rightDodgeX = viewport.width - menuDim.width - 24;
  const rightRect: Rect = {
    left: rightDodgeX,
    top: currentPos.y,
    right: rightDodgeX + menuDim.width,
    bottom: currentPos.y + menuDim.height,
  };
  if (!forbiddenRects.some((r) => isOverlapping(rightRect, r))) {
    return { x: rightDodgeX, y: currentPos.y };
  }

  // Check left margin dodge
  const leftDodgeX = 24;
  const leftRect: Rect = {
    left: leftDodgeX,
    top: currentPos.y,
    right: leftDodgeX + menuDim.width,
    bottom: currentPos.y + menuDim.height,
  };
  if (!forbiddenRects.some((r) => isOverlapping(leftRect, r))) {
    return { x: leftDodgeX, y: currentPos.y };
  }

  // Horizontal dodge unavailable (e.g. full-width button); dodge vertically above colliding button
  const safeY = Math.max(12, collidingRect.top - menuDim.height - 12);
  return { x: currentPos.x, y: safeY };
}

export function draggable(node: HTMLElement, initialOptions: DragOptions = {}) {
  let options = initialOptions;
  let isDragging = false;
  let hasMovedPastThreshold = false;
  let originClientX = 0;
  let originClientY = 0;
  let startX = 0;
  let startY = 0;
  let currentX = 0;
  let currentY = 0;
  let lastTapTime = 0;
  // CLT-T-050: a valid drag origin only exists after a pointerdown on the
  // node's own surface; without this flag a stale origin from an earlier drag
  // turns a press-and-move on a child into a captured drag.
  let hasOrigin = false;
  let hasUserPosition = false;
  // CLT-R-013: Android's touch-target adjustment retargets a press on the
  // pill's narrow neutral strips to the nearest link or button, so requiring a
  // non-interactive origin made the menu undraggable by finger (the drag guard
  // correctly refused the retargeted press). The origin no longer decides:
  // movement past the threshold is a drag even when the press began on a
  // control, and the one click belonging to that release is swallowed so the
  // control does not also activate. A press without movement stays a tap and is
  // left completely untouched — that is what keeps New Entry and the toggle
  // working (CLT-T-050).
  let pressStartedOnControl = false;
  let suppressClick = false;
  // CLT-R-021: 6px sat inside the jitter of a finger resting on the pill — a
  // stationary press on the ☰ button delivered a few pointermove samples of
  // 7–10px and the release was swallowed as a drag, so the panel needed two or
  // three presses to open. 14px is still well below a deliberate flick (the
  // smallest real drag in the E2E run spans >200px), but above hand tremor.
  const DRAG_THRESHOLD = 14;

  // Page-level primary actions the pill must not cover. Any visible `button[id^="btn-"]`
  // counts (Save, Supersede, Reconcile Statement, …), excluding the menu's own controls.
  function getForbiddenRects(): Rect[] {
    if (typeof document === 'undefined') return [];
    return [...document.querySelectorAll<HTMLElement>('#btn-save, #btn-submit, button[id^="btn-"]')]
      .filter((el) => !node.contains(el))
      .map((el) => el.getBoundingClientRect())
      .filter((b) => b.width > 0 && b.height > 0)
      .map((b) => ({ left: b.left, top: b.top, right: b.right, bottom: b.bottom }));
  }

  // The dock band is real layout space, so the pill docks inside it at rest and drag is
  // clamped to the same band. See lib/ui/mobile-dock.ts for the band's height.
  function reservedBottom(): number {
    return options.reservedBottom ?? 0;
  }

  function clampY(y: number, menuHeight: number): number {
    return clampToVerticalBounds(y, menuHeight, window.innerHeight, reservedBottom());
  }

  function getDockedCoords(): { x: number; y: number } {
    const dimWidth = node.offsetWidth || 140;
    const dimHeight = node.offsetHeight || 48;
    const defaultX = window.innerWidth - dimWidth - 24;
    const bottomPad = reservedBottom() > 0 ? DOCK_PAD : 24;
    const defaultY = window.innerHeight - dimHeight - bottomPad;
    return { x: Math.max(12, defaultX), y: Math.max(12, defaultY) };
  }

  function loadInitialPosition(): { x: number; y: number } {
    const menuDim = { width: node.offsetWidth || 140, height: node.offsetHeight || 48 };
    const viewport = { width: window.innerWidth, height: window.innerHeight };

    if (options.positionMode && options.positionMode !== 'free') {
      return getPinnedPosition(options.positionMode, menuDim, viewport);
    }

    if (options.storageKey && typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(options.storageKey);
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
            return {
              x: Math.max(12, Math.min(viewport.width - menuDim.width - 12, parsed.x)),
              // A position stored by an older build (or a previously free-floating pill)
              // may sit over content; the band wins.
              y: clampY(parsed.y, menuDim.height),
            };
          }
        } catch {}
      }
    }
    return getDockedCoords();
  }

  const initial = loadInitialPosition();
  currentX = initial.x;
  currentY = initial.y;
  updatePosition(currentX, currentY);
  notifySnap();

  // CLT-T-050: the first pass can run before the pill has its final size — the
  // label text and font decide it — so the dock was computed from the 140x48
  // fallbacks and settled partly off-screen, which put the region, not its
  // controls, under the user's finger. Re-measure once layout is real, and
  // again whenever the pill's size changes, unless the user placed it.
  const hasStoredPosition = (() => {
    try {
      return Boolean(
        options.storageKey &&
        typeof localStorage !== 'undefined' &&
        localStorage.getItem(options.storageKey),
      );
    } catch {
      return false;
    }
  })();

  // CLT-R-018: above the md breakpoint the pill is display:none, so it measures
  // 0x0. Clamping with the 0x0 (or fallback) size then wrote a bogus position
  // that survived the rotation back to portrait — a landscape trip moved the
  // menu from y=618 to y=323 while storage still said 618. Do nothing until the
  // pill has a real box again; the ResizeObserver settles it when it reappears.
  function isMeasurable(): boolean {
    return node.offsetWidth > 0 && node.offsetHeight > 0;
  }

  // CLT-R-021: on Android the soft keyboard shrinks window.innerHeight through
  // adjustResize. Docking to that shrunken height lifted the pill by ~670px on
  // the Redmi 9, and the re-dock when the keyboard closed put it back — measured
  // as a 1332 -> 2001 jump about 2.4s after BACK dismissed the keyboard, i.e.
  // after the accessibility tree (and therefore Maestro's tap coordinates) had
  // already been read. Taps aimed at the old box then landed on the page and the
  // navigation panel never opened. A keyboard inset is transient chrome, not a
  // viewport the pill has to be docked inside, so it is ignored: the pill sits
  // behind the keyboard while typing and is exactly where the user left it once
  // the keyboard closes.
  let lastLayoutHeight = typeof window === 'undefined' ? 0 : window.innerHeight;

  function isTextEntryFocused(): boolean {
    if (typeof document === 'undefined') return false;
    const el = document.activeElement;
    if (!el) return false;
    if (el instanceof HTMLTextAreaElement) return true;
    if (el instanceof HTMLInputElement) {
      return ![
        'button',
        'checkbox',
        'radio',
        'submit',
        'reset',
        'range',
        'color',
        'file',
        'image',
        'date',
      ].includes(el.type);
    }
    return false;
  }

  function isKeyboardInset(): boolean {
    return isTextEntryFocused() && window.innerHeight < lastLayoutHeight - 100;
  }

  function settleDock() {
    if (isDragging) return;
    // CLT-R-021: never move the pill while a press is in flight. The press is
    // already hit-tested against the old box; moving the node between
    // pointerdown and pointerup turns the release into a miss and the control's
    // click never fires.
    if (hasOrigin) return;
    if (!isMeasurable()) return;
    if (options.positionMode && options.positionMode !== 'free') return;
    // A soft-keyboard inset is not a layout change worth following (CLT-R-021).
    if (isKeyboardInset()) return;

    const menuDim = { width: node.offsetWidth || 140, height: node.offsetHeight || 48 };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const previousX = currentX;
    const previousY = currentY;

    if (hasUserPosition || hasStoredPosition) {
      // Keep the user's placement, but never leave it off-screen or outside the dock band.
      currentX = Math.max(12, Math.min(viewport.width - menuDim.width - 12, currentX));
      currentY = clampY(currentY, menuDim.height);
    } else {
      const docked = getDockedCoords();
      currentX = docked.x;
      currentY = docked.y;
    }

    // The docked position sits in the bottom-right corner, which is exactly where
    // page-level primary actions live (#btn-save and friends). Dodge at rest too,
    // not only after a drag, or the pill swallows taps on the button underneath it.
    const safe = calculateAvoidance(
      { x: currentX, y: currentY },
      menuDim,
      getForbiddenRects(),
      viewport,
    );
    currentX = Math.max(12, Math.min(viewport.width - menuDim.width - 12, safe.x));
    currentY = clampY(safe.y, menuDim.height);

    if (Math.abs(previousX - currentX) < 1 && Math.abs(previousY - currentY) < 1) return;

    updatePosition(currentX, currentY);
    notifySnap();
  }

  const settleFrame =
    typeof requestAnimationFrame === 'function' ? requestAnimationFrame(settleDock) : null;
  const dockObserver =
    typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => settleDock()) : null;
  dockObserver?.observe(node);

  // Pages render their action buttons asynchronously (data loads after mount), so the
  // pill must re-check for a colliding action when the DOM changes, not only on resize.
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleSettle = () => {
    if (settleTimer !== null) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = null;
      settleDock();
    }, 150);
  };
  const bodyObserver =
    typeof MutationObserver !== 'undefined' ? new MutationObserver(() => scheduleSettle()) : null;
  if (bodyObserver && typeof document !== 'undefined') {
    bodyObserver.observe(document.body, { childList: true, subtree: true });
  }

  function updatePosition(x: number, y: number) {
    node.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }

  function notifySnap(source?: string) {
    const isLowerHalf = currentY > window.innerHeight / 2;
    // source: 'drag' marks an active pointer-drag release (Plan 019 §10.4:
    // haptics fire only there); initialization and keyboard nudges pass none
    options.onSnap?.({ x: currentX, y: currentY, isLowerHalf, source });
  }

  function resetToDocked() {
    const docked = getDockedCoords();
    currentX = docked.x;
    currentY = docked.y;
    hasUserPosition = false;
    node.style.transition = 'transform 300ms cubic-bezier(0.2, 0.8, 0.2, 1)';
    updatePosition(currentX, currentY);

    if (options.storageKey && typeof localStorage !== 'undefined') {
      localStorage.setItem(options.storageKey, JSON.stringify({ x: currentX, y: currentY }));
    }
    notifySnap();
  }

  function onPointerDown(e: PointerEvent) {
    if (e.button !== 0) return;

    // A new press starts a new interaction: any suppression owed to a previous
    // drag release is spent.
    suppressClick = false;

    const onControl = isInteractiveTarget(e.target);
    pressStartedOnControl = onControl;

    // Double-tap reset is a gesture on the pill's own surface. On a control it
    // would fight the control's activation (double-tapping New Entry must not
    // also re-dock the menu).
    if (!onControl) {
      const now = Date.now();
      if (now - lastTapTime < 300) {
        resetToDocked();
        lastTapTime = 0;
        hasOrigin = false;
        return;
      }
      lastTapTime = now;
    }

    if (options.positionMode && options.positionMode !== 'free') return;

    hasMovedPastThreshold = false;
    hasOrigin = true;
    originClientX = e.clientX;
    originClientY = e.clientY;
    startX = e.clientX - currentX;
    startY = e.clientY - currentY;

    // CLT-T-050: never capture a press that may still turn out to be a tap on a
    // control — capture retargets the click to the region and the control's
    // navigation/onclick never fires. The capture is taken below, on the first
    // move instead.
    if (onControl) return;

    // Capture from the press itself. Waiting for the first move loses a fast
    // drag: the pointer leaves the pill before any move event lands on it, so
    // the drag never starts (touch input hides this behind implicit capture).
    // Only presses on the neutral surface reach here, never a control's.
    try {
      node.setPointerCapture(e.pointerId);
    } catch {
      // Capture is best-effort; the drag still works while the pointer stays on the node.
    }
  }

  // Swallow exactly the click that follows a drag which started on a control.
  // Capture phase, so it runs before the anchor's navigation and before any
  // child onclick handler.
  function onClickCapture(e: MouseEvent) {
    if (!suppressClick) return;
    suppressClick = false;
    e.preventDefault();
    e.stopPropagation();
  }

  function onPointerMove(e: PointerEvent) {
    if (!hasOrigin) return;
    if (
      !hasMovedPastThreshold &&
      Math.hypot(e.clientX - originClientX, e.clientY - originClientY) > DRAG_THRESHOLD
    ) {
      hasMovedPastThreshold = true;
      isDragging = true;
      node.style.transition = 'none';

      if (pressStartedOnControl) {
        // The gesture turned out to be a drag, not an activation.
        suppressClick = true;
        try {
          node.setPointerCapture(e.pointerId);
        } catch {
          // best-effort, as above
        }
      }
    }

    if (!isDragging) return;
    currentX = e.clientX - startX;
    // Clamped live, not just on release: the pill must never be lifted over content, not
    // even for the length of a drag.
    currentY = clampY(e.clientY - startY, node.offsetHeight || 48);
    updatePosition(currentX, currentY);
  }

  function onPointerUp(e: PointerEvent) {
    hasOrigin = false;
    if (!isDragging) {
      hasMovedPastThreshold = false;
      // CLT-R-021: a press that never crossed the threshold is a tap, and a tap
      // must reach its control. Clear any suppression before the click that
      // follows this release, or a sub-threshold wobble on the ☰ button or the
      // New Entry link spends itself as a swallowed click.
      suppressClick = false;
      return;
    }
    isDragging = false;
    hasMovedPastThreshold = false;
    hasUserPosition = true;

    if (node.hasPointerCapture(e.pointerId)) {
      node.releasePointerCapture(e.pointerId);
    }

    const forbiddenRects = getForbiddenRects();

    const menuDim = { width: node.offsetWidth, height: node.offsetHeight };
    const viewport = { width: window.innerWidth, height: window.innerHeight };

    const snapped = snapToEdge(currentX, currentY, menuDim, viewport);
    const safePos = calculateAvoidance(snapped, menuDim, forbiddenRects, viewport);

    currentX = Math.max(12, Math.min(viewport.width - menuDim.width - 12, safePos.x));
    currentY = clampY(safePos.y, menuDim.height);

    node.style.transition = 'transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)';
    updatePosition(currentX, currentY);

    if (options.storageKey && typeof localStorage !== 'undefined') {
      localStorage.setItem(options.storageKey, JSON.stringify({ x: currentX, y: currentY }));
    }
    notifySnap('drag');
  }

  function onKeyDown(e: KeyboardEvent) {
    if (options.positionMode && options.positionMode !== 'free') return;
    const step = 20;
    let moved = false;

    if (e.key === 'ArrowUp') {
      currentY = clampY(currentY - step, node.offsetHeight);
      moved = true;
    } else if (e.key === 'ArrowDown') {
      currentY = clampY(currentY + step, node.offsetHeight);
      moved = true;
    } else if (e.key === 'ArrowLeft') {
      currentX = Math.max(12, currentX - step);
      moved = true;
    } else if (e.key === 'ArrowRight') {
      currentX = Math.min(window.innerWidth - node.offsetWidth - 12, currentX + step);
      moved = true;
    }

    if (moved) {
      e.preventDefault();
      hasUserPosition = true;
      node.style.transition = 'transform 100ms ease';
      updatePosition(currentX, currentY);
      if (options.storageKey && typeof localStorage !== 'undefined') {
        localStorage.setItem(options.storageKey, JSON.stringify({ x: currentX, y: currentY }));
      }
      notifySnap();
    }
  }

  function onResize() {
    if (!isMeasurable()) return;
    if (isKeyboardInset()) return;
    lastLayoutHeight = window.innerHeight;
    const menuDim = { width: node.offsetWidth || 140, height: node.offsetHeight || 48 };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    if (options.positionMode && options.positionMode !== 'free') {
      const pinned = getPinnedPosition(options.positionMode, menuDim, viewport);
      currentX = pinned.x;
      currentY = pinned.y;
    } else {
      currentX = Math.max(12, Math.min(viewport.width - menuDim.width - 12, currentX));
      currentY = clampY(currentY, menuDim.height);
    }
    updatePosition(currentX, currentY);
    notifySnap();
  }

  node.addEventListener('pointerdown', onPointerDown);
  node.addEventListener('pointermove', onPointerMove);
  node.addEventListener('pointerup', onPointerUp);
  node.addEventListener('pointercancel', onPointerUp);
  node.addEventListener('click', onClickCapture, true);
  node.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onResize);

  return {
    update(newOptions: DragOptions) {
      options = newOptions;
      if (options.positionMode && options.positionMode !== 'free') {
        const menuDim = { width: node.offsetWidth || 140, height: node.offsetHeight || 48 };
        const viewport = { width: window.innerWidth, height: window.innerHeight };
        const pinned = getPinnedPosition(options.positionMode, menuDim, viewport);
        currentX = pinned.x;
        currentY = pinned.y;
        node.style.transition = 'transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)';
        updatePosition(currentX, currentY);
        notifySnap();
      }
    },
    destroy() {
      if (settleFrame !== null) cancelAnimationFrame(settleFrame);
      if (settleTimer !== null) clearTimeout(settleTimer);
      dockObserver?.disconnect();
      bodyObserver?.disconnect();
      node.removeEventListener('pointerdown', onPointerDown);
      node.removeEventListener('pointermove', onPointerMove);
      node.removeEventListener('pointerup', onPointerUp);
      node.removeEventListener('pointercancel', onPointerUp);
      node.removeEventListener('click', onClickCapture, true);
      node.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    },
  };
}
