import { timingSafeEqual } from 'node:crypto';
import { isRelationalOnly } from '@/lib/db';
import { getRecorderConfig } from '@/lib/recorder';

export const ESC_REPLAY_WEBSITE_ID = '6e28a7a1-7e48-47b7-975e-71cbfa884afb';
export const ITD_REPLAY_WEBSITE_ID = '61483c25-a1d6-49c9-93a3-c183d26a48e3';
export const ESC_REPLAY_RETENTION_DAYS = 7;

const privateReplayPolicies = new Map([
  [
    ESC_REPLAY_WEBSITE_ID,
    {
      origins: ['https://easyseatingchart.com', 'https://www.easyseatingchart.com'],
      privacyVersion: 'esc-v1',
      blockSelector: '[data-esc-replay-block]',
    },
  ],
  [
    ITD_REPLAY_WEBSITE_ID,
    {
      origins: ['https://imagetodrawing.com', 'https://www.imagetodrawing.com'],
      privacyVersion: 'itd-v1',
      blockSelector: '.rr-block',
    },
  ],
]);

export function getPrivateReplayPolicy(websiteId: string) {
  // PostgreSQL UUID comparisons are case-insensitive.
  return privateReplayPolicies.get(websiteId.toLowerCase());
}

export function isReplayOptedOut(request: Request) {
  return request.headers.get('dnt') === '1' || request.headers.get('sec-gpc') === '1';
}

export function isReplayRetentionConfigured() {
  return (process.env.CRON_SECRET?.length ?? 0) >= 32 && isRelationalOnly();
}

export function hasReplayCronAuthorization(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) return false;
  const actual = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function getEffectiveRecorderConfig(websiteId: string, value: unknown) {
  const config = getRecorderConfig(value);
  const policy = getPrivateReplayPolicy(websiteId);
  if (!policy) return config;

  // UI changes must never weaken the private replay policy. Keep the explicit
  // website-level off switch and fail closed until cleanup is configured.
  return {
    replayEnabled: config.replayEnabled === true && isReplayRetentionConfigured(),
    heatmapEnabled: false,
    sampleRate: 0.2,
    heatmapSampleRate: 0,
    maskLevel: 'strict' as const,
    maxDuration: 300000,
    blockSelector: policy.blockSelector,
  };
}

export function replayRetentionCutoff(now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid cleanup time');
  return new Date(now.getTime() - ESC_REPLAY_RETENTION_DAYS * 86400000);
}
