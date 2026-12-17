import { NextRequest, NextResponse } from 'next/server';
import { SleepType } from '@prisma/client';
import prisma from '../db';
import { ApiResponse, SleepLogCreate, SleepLogResponse } from '../types';
import { withAuthContext, AuthResult } from '../utils/auth';
import { toUTC, formatForResponse } from '../utils/timezone';
import { resolveInterval, resolveIntervalPatch } from '../utils/interval';
import { checkWritePermission } from '../utils/writeProtection';
import { pickFields } from '../utils/pick-fields';
import { notifyActivityCreated } from '@/src/lib/notifications/activityHook';
import { DEFAULT_SLEEP_LOCATIONS } from '@/src/constants/sleepLocations';
import { parseNightSleepWindow, resolveSleepType } from '@/src/utils/nightSleepWindow';

async function getNightSleepWindow(babyId: string) {
  const baby = await prisma.baby.findFirst({ where: { id: babyId } });
  return parseNightSleepWindow(baby?.nightSleepWindow ?? null);
}

async function handlePost(req: NextRequest, authContext: AuthResult) {
  // Check write permissions for expired accounts
  const writeCheck = checkWritePermission(authContext);
  if (!writeCheck.allowed) {
    return writeCheck.response!;
  }

  try {
    const { familyId: userFamilyId, caretakerId } = authContext;
    if (!userFamilyId) {
      return NextResponse.json<ApiResponse<null>>({ success: false, error: 'User is not associated with a family.' }, { status: 403 });
    }

    const body: SleepLogCreate = await req.json();

    const baby = await prisma.baby.findFirst({
      where: { id: body.babyId, familyId: userFamilyId },
    });

    if (!baby) {
      return NextResponse.json<ApiResponse<null>>({ success: false, error: 'Baby not found in this family.' }, { status: 404 });
    }
    
    // Resolve start/end/duration with the unified interval rule (duration in minutes wins, else end-start)
    const interval = resolveInterval({
      startTime: toUTC(body.startTime),
      endTime: body.endTime ? toUTC(body.endTime) : null,
      duration: body.duration ?? null,
    });

    // Naps starting inside the baby's configured night window become night sleep
    const nightWindow = parseNightSleepWindow(baby.nightSleepWindow ?? null);
    const sleepType = resolveSleepType(body.type, interval.startTime, nightWindow) as SleepType;

    const sleepLog = await prisma.sleepLog.create({
      data: {
        ...pickFields(body, ['babyId', 'location', 'quality', 'notes']),
        type: sleepType,
        startTime: interval.startTime,
        endTime: interval.endTime,
        duration: interval.duration,
        caretakerId: caretakerId,
        familyId: userFamilyId,
      },
    });

    // Format dates as ISO strings for response
    const response: SleepLogResponse = {
      ...sleepLog,
      startTime: formatForResponse(sleepLog.startTime) || '',
      endTime: formatForResponse(sleepLog.endTime) || null,
      createdAt: formatForResponse(sleepLog.createdAt) || '',
      updatedAt: formatForResponse(sleepLog.updatedAt) || '',
      deletedAt: formatForResponse(sleepLog.deletedAt),
    };

    // Notify subscribers about activity creation (non-blocking)
    notifyActivityCreated(sleepLog.babyId, 'sleep', { accountId: authContext.accountId, caretakerId: authContext.caretakerId }, { type: sleepType }).catch(console.error);

    return NextResponse.json<ApiResponse<SleepLogResponse>>({
      success: true,
      data: response,
    });
  } catch (error) {
    console.error('Error creating sleep log:', error);
    return NextResponse.json<ApiResponse<SleepLogResponse>>(
      {
        success: false,
        error: 'Failed to create sleep log',
      },
      { status: 500 }
    );
  }
}

async function handlePut(req: NextRequest, authContext: AuthResult) {
  // Check write permissions for expired accounts
  const writeCheck = checkWritePermission(authContext);
  if (!writeCheck.allowed) {
    return writeCheck.response!;
  }

  try {
    const { familyId: userFamilyId } = authContext;
    if (!userFamilyId) {
      return NextResponse.json<ApiResponse<null>>({ success: false, error: 'User is not associated with a family.' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const body: Partial<SleepLogCreate> = await req.json();

    if (!id) {
      return NextResponse.json<ApiResponse<SleepLogResponse>>(
        {
          success: false,
          error: 'Sleep log ID is required',
        },
        { status: 400 }
      );
    }

    const existingSleepLog = await prisma.sleepLog.findFirst({
      where: { id, familyId: userFamilyId },
    });

    if (!existingSleepLog) {
      return NextResponse.json<ApiResponse<SleepLogResponse>>(
        {
          success: false,
          error: 'Sleep log not found or access denied',
        },
        { status: 404 }
      );
    }

    // Merge the time patch onto the existing interval so start/end/duration stay consistent
    // (explicit endTime: null reopens the sleep, explicit duration wins and re-derives endTime)
    const interval = resolveIntervalPatch(
      {
        startTime: existingSleepLog.startTime,
        endTime: existingSleepLog.endTime,
        duration: existingSleepLog.duration,
      },
      {
        startTime: body.startTime ? toUTC(body.startTime) : undefined,
        endTime: body.endTime !== undefined ? (body.endTime ? toUTC(body.endTime) : null) : undefined,
        duration: body.duration !== undefined ? body.duration : undefined,
      },
    );

    // Re-evaluate the night sleep window when type or start time change
    const effectiveStartTime = interval.startTime ?? existingSleepLog.startTime;
    const effectiveType = body.type ?? existingSleepLog.type;
    const nightWindow = await getNightSleepWindow(existingSleepLog.babyId);
    const sleepType = resolveSleepType(effectiveType, effectiveStartTime, nightWindow) as SleepType;

    const sleepLog = await prisma.sleepLog.update({
      where: { id },
      data: {
        ...pickFields(body, ['location', 'quality', 'notes']),
        type: sleepType,
        ...interval,
      },
    });

    // Notify when baby wakes up (endTime set for the first time)
    if (interval.endTime && !existingSleepLog.endTime) {
      notifyActivityCreated(sleepLog.babyId, 'wake', { accountId: authContext.accountId, caretakerId: authContext.caretakerId }, { duration: interval.duration }).catch(console.error);
    }

    // Format dates as ISO strings for response
    const response: SleepLogResponse = {
      ...sleepLog,
      startTime: formatForResponse(sleepLog.startTime) || '',
      endTime: formatForResponse(sleepLog.endTime) || null,
      createdAt: formatForResponse(sleepLog.createdAt) || '',
      updatedAt: formatForResponse(sleepLog.updatedAt) || '',
      deletedAt: formatForResponse(sleepLog.deletedAt),
    };

    return NextResponse.json<ApiResponse<SleepLogResponse>>({
      success: true,
      data: response,
    });
  } catch (error) {
    console.error('Error updating sleep log:', error);
    return NextResponse.json<ApiResponse<SleepLogResponse>>(
      {
        success: false,
        error: 'Failed to update sleep log',
      },
      { status: 500 }
    );
  }
}

async function handleGet(req: NextRequest, authContext: AuthResult) {
  try {
    const { familyId: userFamilyId } = authContext;
    if (!userFamilyId) {
      return NextResponse.json<ApiResponse<null>>({ success: false, error: 'User is not associated with a family.' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const babyId = searchParams.get('babyId');
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    const locations = searchParams.get('locations');
    
    // If locations flag is present, return unique custom locations
    if (locations === 'true') {
      const defaultLocations = DEFAULT_SLEEP_LOCATIONS;

      const sleepLogs = await prisma.sleepLog.findMany({
        where: {
          familyId: userFamilyId,
          location: {
            not: null
          },
          deletedAt: null,
        },
        distinct: ['location'],
        select: {
          location: true
        }
      });
      
      // Include custom names persisted in settings (added via the manager
      // before any sleep entry uses them)
      const settings = await prisma.settings.findFirst({
        where: { familyId: userFamilyId },
        orderBy: { updatedAt: 'desc' },
      });
      let persistedLocations: string[] = [];
      const rawLocationSettings = (settings as unknown as { sleepLocationSettings?: string } | null)?.sleepLocationSettings;
      if (rawLocationSettings) {
        try {
          const parsed = JSON.parse(rawLocationSettings);
          if (Array.isArray(parsed.customLocations)) {
            persistedLocations = parsed.customLocations;
          }
        } catch {
          // ignore malformed settings
        }
      }

      const uniqueLocations = Array.from(new Set([
        ...sleepLogs.map(log => log.location),
        ...persistedLocations,
      ]))
        .filter((location): location is string => location !== null && location.trim() !== '')
        .filter(location => !defaultLocations.some(
          def => def.toLowerCase() === location.toLowerCase()
        ));

      return NextResponse.json<ApiResponse<string[]>>({
        success: true,
        data: uniqueLocations
      });
    }
    
    const queryParams: any = {
      familyId: userFamilyId,
      ...(babyId && { babyId }),
      ...(startDate && endDate && {
        startTime: {
          gte: toUTC(startDate),
          lte: toUTC(endDate),
        },
      }),
    };

    if (id) {
      const sleepLog = await prisma.sleepLog.findFirst({
        where: { 
          id,
          familyId: userFamilyId,
        },
      });

      if (!sleepLog) {
        return NextResponse.json<ApiResponse<SleepLogResponse>>(
          {
            success: false,
            error: 'Sleep log not found or access denied',
          },
          { status: 404 }
        );
      }

      // Format dates as ISO strings for response
      const response: SleepLogResponse = {
        ...sleepLog,
        startTime: formatForResponse(sleepLog.startTime) || '',
        endTime: formatForResponse(sleepLog.endTime) || null,
        createdAt: formatForResponse(sleepLog.createdAt) || '',
        updatedAt: formatForResponse(sleepLog.updatedAt) || '',
        deletedAt: formatForResponse(sleepLog.deletedAt),
      };

      return NextResponse.json<ApiResponse<SleepLogResponse>>({
        success: true,
        data: response,
      });
    }

    const sleepLogs = await prisma.sleepLog.findMany({
      where: queryParams,
      orderBy: {
        startTime: 'desc',
      },
    });

    // Format dates as ISO strings for response
    const response: SleepLogResponse[] = sleepLogs.map(sleepLog => ({
      ...sleepLog,
      startTime: formatForResponse(sleepLog.startTime) || '',
      endTime: formatForResponse(sleepLog.endTime) || null,
      createdAt: formatForResponse(sleepLog.createdAt) || '',
      updatedAt: formatForResponse(sleepLog.updatedAt) || '',
      deletedAt: formatForResponse(sleepLog.deletedAt),
    }));

    return NextResponse.json<ApiResponse<SleepLogResponse[]>>({
      success: true,
      data: response,
    });
  } catch (error) {
    console.error('Error fetching sleep logs:', error);
    return NextResponse.json<ApiResponse<SleepLogResponse[]>>(
      {
        success: false,
        error: 'Failed to fetch sleep logs',
      },
      { status: 500 }
    );
  }
}

async function handleDelete(req: NextRequest, authContext: AuthResult) {
  // Check write permissions for expired accounts
  const writeCheck = checkWritePermission(authContext);
  if (!writeCheck.allowed) {
    return writeCheck.response!;
  }

  try {
    const { familyId: userFamilyId } = authContext;
    if (!userFamilyId) {
      return NextResponse.json<ApiResponse<null>>({ success: false, error: 'User is not associated with a family.' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json<ApiResponse<void>>(
        {
          success: false,
          error: 'Sleep log ID is required',
        },
        { status: 400 }
      );
    }

    const existingSleepLog = await prisma.sleepLog.findFirst({
      where: { id, familyId: userFamilyId },
    });

    if (!existingSleepLog) {
      return NextResponse.json<ApiResponse<void>>(
        {
          success: false,
          error: 'Sleep log not found or access denied',
        },
        { status: 404 }
      );
    }

    await prisma.sleepLog.delete({
      where: { id },
    });

    return NextResponse.json<ApiResponse<void>>({
      success: true,
    });
  } catch (error) {
    console.error('Error deleting sleep log:', error);
    return NextResponse.json<ApiResponse<void>>(
      {
        success: false,
        error: 'Failed to delete sleep log',
      },
      { status: 500 }
    );
  }
}

// Apply authentication middleware to all handlers
// Use type assertions to handle the multiple return types
export const GET = withAuthContext(handleGet as (req: NextRequest, authContext: AuthResult) => Promise<NextResponse<ApiResponse<any>>>);
export const POST = withAuthContext(handlePost as (req: NextRequest, authContext: AuthResult) => Promise<NextResponse<ApiResponse<any>>>);
export const PUT = withAuthContext(handlePut as (req: NextRequest, authContext: AuthResult) => Promise<NextResponse<ApiResponse<any>>>);
export const DELETE = withAuthContext(handleDelete as (req: NextRequest, authContext: AuthResult) => Promise<NextResponse<ApiResponse<any>>>);
