import { timingSafeEqual } from 'node:crypto';
import { isRelationalOnly } from '@/lib/db';
import { getRecorderConfig } from '@/lib/recorder';

export const ESC_REPLAY_WEBSITE_ID = '6e28a7a1-7e48-47b7-975e-71cbfa884afb';
export const ESC_REPLAY_RETENTION_DAYS = 7;
export const ESC_REPLAY_PRIVACY_VERSION = 'esc-v1';
export const ESC_REPLAY_ORIGINS = [
  'https://easyseatingchart.com',
  'https://www.easyseatingchart.com',
];

export function isEscReplayWebsite(websiteId: string) {
  return websiteId === ESC_REPLAY_WEBSITE_ID;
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
  if (!isEscReplayWebsite(websiteId)) return config;

  // UI changes must never weaken the ESC privacy policy. Keep the explicit
  // website-level off switch and fail closed until cleanup is configured.
  return {
    replayEnabled: config.replayEnabled === true && isReplayRetentionConfigured(),
    heatmapEnabled: false,
    sampleRate: 0.2,
    heatmapSampleRate: 0,
    maskLevel: 'strict' as const,
    maxDuration: 300000,
    blockSelector: '[data-esc-replay-block]',
  };
}

export function replayRetentionCutoff(now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid cleanup time');
  return new Date(now.getTime() - ESC_REPLAY_RETENTION_DAYS * 86400000);
}
