import { ESC_REPLAY_WEBSITE_ID } from './esc-replay-policy';
import prisma from './prisma';

export function isFinanceAdmin(auth: any) {
  return Boolean(
    auth?.authType === 'session' &&
      auth.user?.isAdmin &&
      auth.user.id &&
      !auth.shareToken &&
      !auth.apiKey &&
      !auth.passwordChangeRequired &&
      !auth.twoFactorSetupPending,
  );
}

// A merchant statement belongs to this store's owner. A team membership or a
// second administrator creating a website with the same domain isn't enough.
export async function ownsMerchant(userId: string) {
  const { client } = prisma;
  const db = '$primary' in client ? client.$primary() : client;
  return Boolean(
    await db.website.findFirst({
      where: { id: ESC_REPLAY_WEBSITE_ID, userId, deletedAt: null },
      select: { id: true },
    }),
  );
}

export function hasMerchantSite(sites: { id: string }[]) {
  return sites.some(s => s.id === ESC_REPLAY_WEBSITE_ID);
}
