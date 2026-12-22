import { isRelationalOnly } from '@/lib/db';
import {
  ESC_REPLAY_WEBSITE_ID,
  ITD_REPLAY_WEBSITE_ID,
  replayRetentionCutoff,
} from '@/lib/esc-replay-policy';
import prisma from '@/lib/prisma';

export async function purgeExpiredEscReplays(now = new Date()) {
  if (!isRelationalOnly()) throw new Error('Private replay cleanup requires PostgreSQL');
  const cutoff = replayRetentionCutoff(now);

  // The batch API executes both statements sequentially in one transaction;
  // it is also supported by the optional read-replica client extension.
  const [chunks, bookmarks] = await prisma.client.$transaction([
    // createdAt is server-assigned: client clocks cannot extend retention.
    prisma.client.$executeRaw`
      DELETE FROM session_replay
      WHERE website_id IN (${ESC_REPLAY_WEBSITE_ID}::uuid, ${ITD_REPLAY_WEBSITE_ID}::uuid)
        AND (created_at <= ${cutoff} OR created_at IS NULL)
    `,
    // Bookmarks never exempt a recording from expiry. Remove old bookmarks and
    // ones whose last replay chunk was removed, including recently saved ones.
    prisma.client.$executeRaw`
      DELETE FROM session_replay_saved AS saved
      WHERE saved.website_id IN (${ESC_REPLAY_WEBSITE_ID}::uuid, ${ITD_REPLAY_WEBSITE_ID}::uuid)
        AND (saved.created_at <= ${cutoff} OR saved.created_at IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM session_replay AS replay
            WHERE replay.website_id = saved.website_id
              AND replay.visit_id = saved.visit_id
          ))
    `,
  ]);
  return { chunks: Number(chunks), bookmarks: Number(bookmarks), cutoff: cutoff.toISOString() };
}
