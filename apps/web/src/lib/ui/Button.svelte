<script lang="ts">
  /* eslint-disable svelte/valid-compile -- rest-props attribute forwarding is a plan P2.1 requirement; the
  custom_element_props_identifier note only arises when the file is compiled as a custom element, which this
  app never does (svelte-check single-compile gate stays clean). See DECISIONS.md CLT-D-010. */
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';

  interface Props extends HTMLButtonAttributes {
    variant?: 'default' | 'commission' | 'vat' | 'bkash' | 'visa' | 'mastercard';
    loading?: boolean;
    children?: Snippet;
  }

  let {
    variant = 'default',
    type = 'button',
    disabled = false,
    loading = false,
    class: className = '',
    children,
    ...restProps
  }: Props = $props();

  const variantClass = $derived(variant === 'default' ? '' : `btn--${variant}`);
</script>

<button
  {type}
  disabled={disabled || loading}
  aria-busy={loading ? 'true' : undefined}
  class="glass btn-glass {variantClass} whitespace-nowrap {className}"
  {...restProps}
>
  <!-- The spinner slot is always in flow (net-zero width) so showing the spinner
       never changes the button width. -->
  <span
    class="btn-spinner inline-block h-4 w-4 shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin -ml-6 mr-2 {loading
      ? ''
      : 'invisible'}"
    aria-hidden="true"
  ></span>
  {#if children}
    {@render children()}
  {/if}
</button>
