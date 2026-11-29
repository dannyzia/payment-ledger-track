/**
 * Height, in CSS pixels, of the mobile action dock at the bottom of the app shell.
 *
 * The floating pill is fixed to the viewport, so on its own it paints over whatever content
 * scrolls under it — on the entry form that put it on top of the VAT input, and on the admin
 * hub on top of a card. The shell therefore reserves this band as real layout space (`main`
 * ends above it, see `routes/(app)/+layout.svelte`) and the pill is clamped to the same band
 * (`reservedBottom` in `actions/draggable.ts`). Content can then never render underneath the
 * pill at any scroll position.
 *
 * The value must fit the pill plus its padding: 62px pill (44px control + 2x8px padding +
 * border) + 10px bottom pad + slack. Read it from here in both places; never repeat the
 * number in a component.
 */
export const MOBILE_DOCK_HEIGHT = 84;
