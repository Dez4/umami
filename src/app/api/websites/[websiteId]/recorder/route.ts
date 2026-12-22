import { corsPreflight, getApiCorsHeaders, withCorsHeaders } from '@/lib/cors';
import {
  getEffectiveRecorderConfig,
  getPrivateReplayPolicy,
  isReplayOptedOut,
} from '@/lib/esc-replay-policy';
import { parseRequest } from '@/lib/request';
import { getWebsite } from '@/queries/prisma';

export function OPTIONS() {
  return corsPreflight();
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ websiteId: string }> },
) {
  const { error } = await parseRequest(request, null, { skipAuth: true });

  if (error) {
    return withCorsHeaders(error());
  }

  const { websiteId } = await params;
  const privatePolicy = getPrivateReplayPolicy(websiteId);
  const website = await getWebsite(websiteId);

  const headers = {
    ...getApiCorsHeaders(),
    'Cache-Control': privatePolicy ? 'no-store' : 'public, max-age=60, stale-while-revalidate=300',
  };

  if (!website?.recorderEnabled || (privatePolicy && isReplayOptedOut(request))) {
    return Response.json({ enabled: false }, { headers });
  }

  const config = getEffectiveRecorderConfig(websiteId, website.replayConfig);

  return Response.json(
    {
      enabled: privatePolicy
        ? config.replayEnabled === true || config.heatmapEnabled === true
        : true,
      replayEnabled: config.replayEnabled === true,
      heatmapEnabled: config.heatmapEnabled === true,
      sampleRate: config.sampleRate ?? 0.15,
      heatmapSampleRate: config.heatmapSampleRate ?? 0.15,
      maskLevel: config.maskLevel ?? 'moderate',
      maxDuration: config.maxDuration ?? 300000,
      blockSelector: config.blockSelector ?? '',
    },
    { headers },
  );
}
