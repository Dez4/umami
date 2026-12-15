import { z } from 'zod';
import { plansSchema } from '@/lib/operations';
import prisma from '@/lib/prisma';
import { parseRequest } from '@/lib/request';
import { forbidden, json, notFound, serviceUnavailable } from '@/lib/response';

const schema = z.object({
  revision: z.int().nonnegative(),
  goal: z.string().trim().max(300).default(''),
  plans: plansSchema,
});

function conflict() {
  return Response.json(
    { error: { message: 'Operations plan changed', code: 'revision-conflict', status: 409 } },
    { status: 409 },
  );
}

async function operations(request: Request, save: boolean) {
  if (process.env.CLOUD_MODE) {
    return notFound();
  }

  const { auth, body, error } = await parseRequest(request, save ? schema : undefined);
  if (error) {
    return error();
  }

  if (
    auth?.authType !== 'session' ||
    !auth.user?.isAdmin ||
    !auth.user.id ||
    auth.shareToken ||
    auth.apiKey ||
    auth.passwordChangeRequired ||
    auth.twoFactorSetupPending
  ) {
    return forbidden();
  }

  const key = `operations:${auth.user.id}`;
  // A reload after a conflict must see the latest revision, even with a read replica.
  const { client } = prisma;
  const db = '$primary' in client ? client.$primary() : client;
  const row = await db.appSetting.findUnique({ where: { key } });
  const current = row ? schema.parse(JSON.parse(row.value)) : { revision: 0, goal: '', plans: [] };

  if (!save) {
    return json(current);
  }
  if (current.revision !== body.revision) {
    return conflict();
  }

  const next = { revision: current.revision + 1, goal: body.goal, plans: body.plans };
  const value = JSON.stringify(next);
  if (row) {
    // Compare the exact bytes read above so a concurrent save cannot be overwritten.
    const result = await db.appSetting.updateMany({
      where: { key, value: row.value },
      data: { value },
    });
    if (!result.count) {
      return conflict();
    }
  } else {
    try {
      await db.appSetting.create({ data: { key, value } });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        return conflict();
      }
      throw error;
    }
  }

  return json(next);
}

async function handle(request: Request, save: boolean) {
  const response = await operations(request, save).catch(() => serviceUnavailable());
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export async function GET(request: Request) {
  return handle(request, false);
}

export async function POST(request: Request) {
  return handle(request, true);
}
