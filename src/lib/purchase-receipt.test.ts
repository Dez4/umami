import { describe, expect, test } from 'vitest';
import { isServerCheckoutUserAgent, SERVER_CHECKOUT_UA } from './purchase-receipt';

const suffix = ' (variant; SupabaseEdgeRuntime/1.76.0; ref=dodwqfzdvpbftzqsycft)';

describe('server checkout User-Agent allowlist', () => {
  test.each([
    SERVER_CHECKOUT_UA,
    `${SERVER_CHECKOUT_UA}${suffix}`,
    `${SERVER_CHECKOUT_UA}${suffix.replace('1.76.0', '1.74.0')}`,
    `${SERVER_CHECKOUT_UA}${suffix.replace('1.76.0', '2.0.1')}`,
  ])('accepts the dedicated UA with only an official production suffix: %s', userAgent => {
    expect(isServerCheckoutUserAgent(userAgent)).toBe(true);
  });

  test.each([
    null,
    undefined,
    '',
    'Mozilla/5.0',
    'Googlebot ServerCheckout/1.0',
    `Deno/2.1.4${suffix}`,
    `${SERVER_CHECKOUT_UA}${suffix.replace('dodwqfzdvpbftzqsycft', 'abcdefghijklmnopqrst')}`,
    `${SERVER_CHECKOUT_UA}${suffix.replace('; ref=dodwqfzdvpbftzqsycft', '')}`,
    `${SERVER_CHECKOUT_UA}${suffix.replace('variant', 'bot')}`,
    `${SERVER_CHECKOUT_UA}${suffix.replace('1.76.0', '1x76x0')}`,
    `${SERVER_CHECKOUT_UA}${suffix.replace('1.76.0', '1.76')}`,
    `${SERVER_CHECKOUT_UA}${suffix.replace('1.76.0', '1.76.0-custom')}`,
    `Googlebot ${SERVER_CHECKOUT_UA}${suffix}`,
    `${SERVER_CHECKOUT_UA}${suffix} Googlebot`,
    `${SERVER_CHECKOUT_UA}${suffix}${suffix}`,
    `${SERVER_CHECKOUT_UA}${suffix.replace('dodwqfzdvpbftzqsycft', 'abcdefghijklmnopqrst')}${suffix}`,
    `${SERVER_CHECKOUT_UA}${suffix} `,
    `${SERVER_CHECKOUT_UA}${suffix}\n`,
    `${SERVER_CHECKOUT_UA} ${suffix}`,
  ])('rejects malformed, unanchored or other-project UAs: %s', userAgent => {
    expect(isServerCheckoutUserAgent(userAgent)).toBe(false);
  });
});
