import { NextRequest, NextResponse } from 'next/server';
import prisma from '../db';
import { ApiResponse } from '../types';
import { withAuthContext, AuthResult } from './auth';
import { toUTC, formatForResponse } from './timezone';
import { checkWritePermission } from './writeProtection';
import { pickFields } from './pick-fields';
import { notifyActivityCreated, resetTimerNotificationState } from '@/src/lib/notifications/activityHook';

/**
 * Shared CRUD factory for point-in-time activity logs (single `time` field):
 * diaper, bath, note. Keeps auth, family scoping, baby validation, UTC
 * conversion, response formatting and notifications identical across routes.
 */

export interface PointLogRouteConfig<B extends object = any> {
  model: 'diaperLog' | 'bathLog' | 'note';
  label: string; // e.g. 'Diaper log' — used in error messages
  createFields: readonly string[];
  updateFields: readonly string[];
  notifyType?: string;
  notifyDetails?: (body: B, row: any) => Record<string, unknown> | undefined;
  resetTimerType?: string; // e.g. 'diaper' — resets timer notifications after logging
  getSpecial?: (searchParams: URLSearchParams, familyId: string) => Promise<NextResponse<ApiResponse<any>> | null>;
}

export function formatPointLog(row: any) {
  return {
    ...row,
    time: formatForResponse(row.time) || '',
    createdAt: formatForResponse(row.createdAt) || '',
    updatedAt: formatForResponse(row.updatedAt) || '',
    deletedAt: formatForResponse(row.deletedAt),
  };
}

export function createPointLogRoute<B extends object = any>(config: PointLogRouteConfig<B>) {
  const delegate = () => (prisma as any)[config.model];

  async function handleGet(req: NextRequest, authContext: AuthResult) {
    try {
      const { familyId } = authContext;
      if (!familyId) {
        return NextResponse.json<ApiResponse<null>>({ success: false, error: 'User is not associated with a family.' }, { status: 403 });
      }

      const { searchParams } = new URL(req.url);
      const id = searchParams.get('id');
      const babyId = searchParams.get('babyId');
      const startDate = searchParams.get('startDate');
      const endDate = searchParams.get('endDate');

      if (config.getSpecial) {
        const special = await config.getSpecial(searchParams, familyId);
        if (special) return special;
      }

      if (id) {
        const row = await delegate().findFirst({ where: { id, familyId } });
        if (!row) {
          return NextResponse.json<ApiResponse<any>>({ success: false, error: `${config.label} not found or access denied` }, { status: 404 });
        }
        return NextResponse.json<ApiResponse<any>>({ success: true, data: formatPointLog(row) });
      }

      const rows = await delegate().findMany({
        where: {
          familyId,
          ...(babyId && { babyId }),
          ...(startDate && endDate && { time: { gte: toUTC(startDate), lte: toUTC(endDate) } }),
        },
        orderBy: { time: 'desc' },
      });

      return NextResponse.json<ApiResponse<any>>({ success: true, data: rows.map(formatPointLog) });
    } catch (error) {
      console.error(`Error fetching ${config.label.toLowerCase()}s:`, error);
      return NextResponse.json<ApiResponse<any>>({ success: false, error: `Failed to fetch ${config.label.toLowerCase()}s` }, { status: 500 });
    }
  }

  async function handlePost(req: NextRequest, authContext: AuthResult) {
    const writeCheck = checkWritePermission(authContext);
    if (!writeCheck.allowed) {
      return writeCheck.response!;
    }

    try {
      const { familyId, caretakerId } = authContext;
      if (!familyId) {
        return NextResponse.json<ApiResponse<null>>({ success: false, error: 'User is not associated with a family.' }, { status: 403 });
      }

      const body: B = await req.json();

      const baby = await prisma.baby.findFirst({
        where: { id: (body as any).babyId, familyId },
      });

      if (!baby) {
        return NextResponse.json<ApiResponse<null>>({ success: false, error: 'Baby not found in this family.' }, { status: 404 });
      }

      const row = await delegate().create({
        data: {
          ...pickFields(body, config.createFields as any),
          time: toUTC((body as any).time),
          caretakerId,
          familyId,
        },
      });

      if (config.notifyType) {
        notifyActivityCreated(row.babyId, config.notifyType, { accountId: authContext.accountId, caretakerId: authContext.caretakerId }, config.notifyDetails?.(body, row)).catch(console.error);
      }
      if (config.resetTimerType) {
        resetTimerNotificationState(row.babyId, config.resetTimerType).catch(console.error);
      }

      return NextResponse.json<ApiResponse<any>>({ success: true, data: formatPointLog(row) });
    } catch (error) {
      console.error(`Error creating ${config.label.toLowerCase()}:`, error);
      return NextResponse.json<ApiResponse<any>>({ success: false, error: `Failed to create ${config.label.toLowerCase()}` }, { status: 500 });
    }
  }

  async function handlePut(req: NextRequest, authContext: AuthResult) {
    const writeCheck = checkWritePermission(authContext);
    if (!writeCheck.allowed) {
      return writeCheck.response!;
    }

    try {
      const { familyId } = authContext;
      if (!familyId) {
        return NextResponse.json<ApiResponse<null>>({ success: false, error: 'User is not associated with a family.' }, { status: 403 });
      }

      const { searchParams } = new URL(req.url);
      const id = searchParams.get('id');
      const body: Partial<B> = await req.json();

      if (!id) {
        return NextResponse.json<ApiResponse<any>>({ success: false, error: `${config.label} ID is required` }, { status: 400 });
      }

      const existing = await delegate().findFirst({ where: { id, familyId } });
      if (!existing) {
        return NextResponse.json<ApiResponse<any>>({ success: false, error: `${config.label} not found or access denied` }, { status: 404 });
      }

      // If the caller is reassigning the log to another baby, that baby must belong
      // to their family — never trust a client-sent babyId across families.
      const data: any = { ...pickFields(body, config.updateFields as any) };
      if ((body as any).babyId !== undefined && (body as any).babyId !== existing.babyId) {
        const targetBaby = await prisma.baby.findFirst({
          where: { id: (body as any).babyId, familyId },
        });
        if (!targetBaby) {
          return NextResponse.json<ApiResponse<null>>({ success: false, error: 'Baby not found in this family.' }, { status: 404 });
        }
        data.babyId = (body as any).babyId;
      }
      if ((body as any).time) {
        data.time = toUTC((body as any).time);
      }

      const row = await delegate().update({ where: { id }, data });

      return NextResponse.json<ApiResponse<any>>({ success: true, data: formatPointLog(row) });
    } catch (error) {
      console.error(`Error updating ${config.label.toLowerCase()}:`, error);
      return NextResponse.json<ApiResponse<any>>({ success: false, error: `Failed to update ${config.label.toLowerCase()}` }, { status: 500 });
    }
  }

  async function handleDelete(req: NextRequest, authContext: AuthResult) {
    const writeCheck = checkWritePermission(authContext);
    if (!writeCheck.allowed) {
      return writeCheck.response!;
    }

    try {
      const { familyId } = authContext;
      if (!familyId) {
        return NextResponse.json<ApiResponse<null>>({ success: false, error: 'User is not associated with a family.' }, { status: 403 });
      }

      const { searchParams } = new URL(req.url);
      const id = searchParams.get('id');

      if (!id) {
        return NextResponse.json<ApiResponse<void>>({ success: false, error: `${config.label} ID is required` }, { status: 400 });
      }

      const existing = await delegate().findFirst({ where: { id, familyId } });
      if (!existing) {
        return NextResponse.json<ApiResponse<void>>({ success: false, error: `${config.label} not found or access denied` }, { status: 404 });
      }

      await delegate().delete({ where: { id } });

      return NextResponse.json<ApiResponse<void>>({ success: true });
    } catch (error) {
      console.error(`Error deleting ${config.label.toLowerCase()}:`, error);
      return NextResponse.json<ApiResponse<void>>({ success: false, error: `Failed to delete ${config.label.toLowerCase()}` }, { status: 500 });
    }
  }

  const wrap = (fn: (req: NextRequest, authContext: AuthResult) => Promise<NextResponse<ApiResponse<any>>>) =>
    withAuthContext(fn);

  return {
    GET: wrap(handleGet),
    POST: wrap(handlePost),
    PUT: wrap(handlePut),
    DELETE: wrap(handleDelete),
  };
}
