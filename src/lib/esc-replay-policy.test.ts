import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  ESC_REPLAY_WEBSITE_ID,
  getEffectiveRecorderConfig,
  hasReplayCronAuthorization,
  replayRetentionCutoff,
} from './esc-replay-policy';

afterEach(() => vi.unstubAllEnvs());
const secret = 'fictional-cron-secret-for-isolated-tests-only';
function configure() {
  vi.stubEnv('CRON_SECRET', secret);
  vi.stubEnv('DATABASE_URL', 'postgresql://fake:fake@localhost/test');
  vi.stubEnv('CLICKHOUSE_URL', '');
}

describe('ESC replay policy', () => {
  test('forces strict privacy while preserving an explicit off switch', () => {
    configure();
    const unsafe = {
      replayEnabled: true,
      heatmapEnabled: true,
      maskLevel: 'moderate',
      sampleRate: 1,
    };
    expect(getEffectiveRecorderConfig(ESC_REPLAY_WEBSITE_ID, unsafe)).toEqual({
      replayEnabled: true,
      heatmapEnabled: false,
      sampleRate: 0.2,
      heatmapSampleRate: 0,
      maskLevel: 'strict',
      maxDuration: 300000,
      blockSelector: '[data-esc-replay-block]',
    });
    expect(getEffectiveRecorderConfig(ESC_REPLAY_WEBSITE_ID, {}).replayEnabled).toBe(false);
  });
  test('does not alter other websites', () => {
    configure();
    const config = { replayEnabled: true, heatmapEnabled: true, maskLevel: 'moderate' };
    expect(getEffectiveRecorderConfig('another-site', config)).toEqual(config);
  });
  test('fails closed without cleanup secret or supported storage', () => {
    configure();
    vi.stubEnv('CRON_SECRET', '');
    expect(
      getEffectiveRecorderConfig(ESC_REPLAY_WEBSITE_ID, { replayEnabled: true }).replayEnabled,
    ).toBe(false);
    vi.stubEnv('CRON_SECRET', secret);
    vi.stubEnv('CLICKHOUSE_URL', 'http://fake');
    expect(
      getEffectiveRecorderConfig(ESC_REPLAY_WEBSITE_ID, { replayEnabled: true }).replayEnabled,
    ).toBe(false);
  });
  test('only accepts the exact configured Bearer secret; query strings do not authenticate', () => {
    configure();
    const request = (authorization?: string) =>
      new Request(`https://fake/api/cron?secret=${secret}`, {
        headers: authorization ? { authorization } : {},
      });
    expect(hasReplayCronAuthorization(request())).toBe(false);
    expect(hasReplayCronAuthorization(request('Bearer undefined'))).toBe(false);
    expect(hasReplayCronAuthorization(request(`Bearer ${secret}x`))).toBe(false);
    expect(hasReplayCronAuthorization(request(`Bearer ${secret}`))).toBe(true);
    vi.stubEnv('CRON_SECRET', '');
    expect(hasReplayCronAuthorization(request('Bearer '))).toBe(false);
  });
  test('uses seven complete days with exact UTC cutoff, not calendar dates or client time', () => {
    expect(replayRetentionCutoff(new Date('2026-12-22T04:17:00Z')).toISOString()).toBe(
      '2026-12-15T04:17:00.000Z',
    );
    expect(() => replayRetentionCutoff(new Date('invalid'))).toThrow();
  });
});
