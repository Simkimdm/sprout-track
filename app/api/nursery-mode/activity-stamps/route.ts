import { NextRequest, NextResponse } from 'next/server';
import prisma from '../../db';
import { ApiResponse } from '../../types';
import { withAuthContext, AuthResult } from '../../utils/auth';
import { ActivityStamps } from '@/src/utils/nursery/pollStamps';

/**
 * Lightweight change-detection for the nursery mode poller: one cheap
 * max(updatedAt) aggregate per log table, so the client can poll this every
 * cycle and only refetch the full log lists when a stamp actually moved.
 */
async function handleGet(req: NextRequest, authContext: AuthResult) {
  try {
    const { familyId: userFamilyId } = authContext;
    if (!userFamilyId) {
      return NextResponse.json<ApiResponse<null>>({ success: false, error: 'User is not associated with a family.' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const babyId = searchParams.get('babyId');
    if (!babyId) {
      return NextResponse.json<ApiResponse<null>>({ success: false, error: 'Baby ID is required' }, { status: 400 });
    }

    const baby = await prisma.baby.findFirst({
      where: { id: babyId, familyId: userFamilyId },
    });
    if (!baby) {
      return NextResponse.json<ApiResponse<null>>({ success: false, error: 'Baby not found in this family.' }, { status: 404 });
    }

    const where = { babyId, deletedAt: null };
    const [feed, sleep, diaper, pump, food] = await Promise.all([
      prisma.feedLog.aggregate({ where, _max: { updatedAt: true } }),
      prisma.sleepLog.aggregate({ where, _max: { updatedAt: true } }),
      prisma.diaperLog.aggregate({ where, _max: { updatedAt: true } }),
      prisma.pumpLog.aggregate({ where, _max: { updatedAt: true } }),
      prisma.foodLog.aggregate({ where, _max: { updatedAt: true } }),
    ]);

    const stamps: ActivityStamps = {
      feed: feed._max.updatedAt?.toISOString() ?? null,
      sleep: sleep._max.updatedAt?.toISOString() ?? null,
      diaper: diaper._max.updatedAt?.toISOString() ?? null,
      pump: pump._max.updatedAt?.toISOString() ?? null,
      food: food._max.updatedAt?.toISOString() ?? null,
    };

    return NextResponse.json<ApiResponse<ActivityStamps>>({ success: true, data: stamps });
  } catch (error) {
    console.error('Error fetching activity stamps:', error);
    return NextResponse.json<ApiResponse<null>>({ success: false, error: 'Failed to fetch activity stamps' }, { status: 500 });
  }
}

export const GET = withAuthContext(handleGet);
