import { NextRequest, NextResponse } from 'next/server';
import { Mood } from '@prisma/client';
import prisma from '../db';
import { ApiResponse, MoodLogCreate, MoodLogResponse } from '../types';
import { withAuthContext, AuthResult } from '../utils/auth';
import { toUTC, formatForResponse } from '../utils/timezone';
import { checkWritePermission } from '../utils/writeProtection';
import { pickFields } from '../utils/pick-fields';

const VALID_MOODS: Mood[] = ['HAPPY', 'CALM', 'FUSSY', 'CRYING'];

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

    const body: MoodLogCreate = await req.json();

    if (!VALID_MOODS.includes(body.mood)) {
      return NextResponse.json<ApiResponse<null>>({ success: false, error: 'Invalid mood. Must be HAPPY, CALM, FUSSY, or CRYING.' }, { status: 400 });
    }

    const baby = await prisma.baby.findFirst({
      where: { id: body.babyId, familyId: userFamilyId },
    });

    if (!baby) {
      return NextResponse.json<ApiResponse<null>>({ success: false, error: 'Baby not found in this family.' }, { status: 404 });
    }

    // Convert time to UTC for storage
    const timeUTC = toUTC(body.time);

    const moodLog = await prisma.moodLog.create({
      data: {
        ...pickFields(body, ['babyId', 'mood', 'intensity', 'duration']),
        time: timeUTC,
        caretakerId: caretakerId,
        familyId: userFamilyId,
      },
    });

    // Format dates as ISO strings for response
    const response: MoodLogResponse = {
      ...moodLog,
      time: formatForResponse(moodLog.time) || '',
      createdAt: formatForResponse(moodLog.createdAt) || '',
      updatedAt: formatForResponse(moodLog.updatedAt) || '',
      deletedAt: formatForResponse(moodLog.deletedAt),
    };

    return NextResponse.json<ApiResponse<MoodLogResponse>>({
      success: true,
      data: response,
    });
  } catch (error) {
    console.error('Error creating mood log:', error);
    return NextResponse.json<ApiResponse<MoodLogResponse>>(
      {
        success: false,
        error: 'Failed to create mood log',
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
    const body: Partial<MoodLogCreate> = await req.json();

    if (!id) {
      return NextResponse.json<ApiResponse<MoodLogResponse>>(
        {
          success: false,
          error: 'Mood log ID is required',
        },
        { status: 400 }
      );
    }

    const existingMoodLog = await prisma.moodLog.findFirst({
      where: {
        id,
        familyId: userFamilyId,
      },
    });

    if (!existingMoodLog) {
      return NextResponse.json<ApiResponse<MoodLogResponse>>(
        {
          success: false,
          error: 'Mood log not found or access denied',
        },
        { status: 404 }
      );
    }

    if (body.mood !== undefined && !VALID_MOODS.includes(body.mood)) {
      return NextResponse.json<ApiResponse<null>>({ success: false, error: 'Invalid mood. Must be HAPPY, CALM, FUSSY, or CRYING.' }, { status: 400 });
    }

    // If the caller is reassigning the log to another baby, that baby must belong
    // to their family — never trust a client-sent babyId across families.
    if (body.babyId !== undefined && body.babyId !== existingMoodLog.babyId) {
      const targetBaby = await prisma.baby.findFirst({
        where: { id: body.babyId, familyId: userFamilyId },
      });
      if (!targetBaby) {
        return NextResponse.json<ApiResponse<null>>({ success: false, error: 'Baby not found in this family.' }, { status: 404 });
      }
    }

    const data = {
      ...pickFields(body, ['babyId', 'mood', 'intensity', 'duration']),
      ...(body.time ? { time: toUTC(body.time) } : {}),
    };

    const moodLog = await prisma.moodLog.update({
      where: {
        id,
      },
      data,
    });

    // Format dates as ISO strings for response
    const response: MoodLogResponse = {
      ...moodLog,
      time: formatForResponse(moodLog.time) || '',
      createdAt: formatForResponse(moodLog.createdAt) || '',
      updatedAt: formatForResponse(moodLog.updatedAt) || '',
      deletedAt: formatForResponse(moodLog.deletedAt),
    };

    return NextResponse.json<ApiResponse<MoodLogResponse>>({
      success: true,
      data: response,
    });
  } catch (error) {
    console.error('Error updating mood log:', error);
    return NextResponse.json<ApiResponse<MoodLogResponse>>(
      {
        success: false,
        error: 'Failed to update mood log',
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

    const queryParams = {
      familyId: userFamilyId,
      ...(babyId && { babyId }),
      ...(startDate && endDate && {
        time: {
          gte: toUTC(startDate),
          lte: toUTC(endDate),
        },
      }),
    };

    if (id) {
      const moodLog = await prisma.moodLog.findFirst({
        where: {
          id,
          familyId: userFamilyId,
        },
      });

      if (!moodLog) {
        return NextResponse.json<ApiResponse<MoodLogResponse>>(
          {
            success: false,
            error: 'Mood log not found or access denied',
          },
          { status: 404 }
        );
      }

      // Format dates as ISO strings for response
      const response: MoodLogResponse = {
        ...moodLog,
        time: formatForResponse(moodLog.time) || '',
        createdAt: formatForResponse(moodLog.createdAt) || '',
        updatedAt: formatForResponse(moodLog.updatedAt) || '',
        deletedAt: formatForResponse(moodLog.deletedAt),
      };

      return NextResponse.json<ApiResponse<MoodLogResponse>>({
        success: true,
        data: response,
      });
    }

    const moodLogs = await prisma.moodLog.findMany({
      where: queryParams,
      orderBy: {
        time: 'desc',
      },
    });

    // Format dates as ISO strings for response
    const response: MoodLogResponse[] = moodLogs.map(moodLog => ({
      ...moodLog,
      time: formatForResponse(moodLog.time) || '',
      createdAt: formatForResponse(moodLog.createdAt) || '',
      updatedAt: formatForResponse(moodLog.updatedAt) || '',
      deletedAt: formatForResponse(moodLog.deletedAt),
    }));

    return NextResponse.json<ApiResponse<MoodLogResponse[]>>({
      success: true,
      data: response,
    });
  } catch (error) {
    console.error('Error fetching mood logs:', error);
    return NextResponse.json<ApiResponse<MoodLogResponse[]>>(
      {
        success: false,
        error: 'Failed to fetch mood logs',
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
          error: 'Mood log ID is required',
        },
        { status: 400 }
      );
    }

    const existingMoodLog = await prisma.moodLog.findFirst({
      where: {
        id,
        familyId: userFamilyId,
      },
    });

    if (!existingMoodLog) {
      return NextResponse.json<ApiResponse<void>>(
        {
          success: false,
          error: 'Mood log not found or access denied',
        },
        { status: 404 }
      );
    }

    await prisma.moodLog.delete({
      where: {
        id,
      },
    });

    return NextResponse.json<ApiResponse<void>>({
      success: true,
    });
  } catch (error) {
    console.error('Error deleting mood log:', error);
    return NextResponse.json<ApiResponse<void>>(
      {
        success: false,
        error: 'Failed to delete mood log',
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
