import { NextResponse } from 'next/server';
import prisma from '../db';
import { ApiResponse, BathLogCreate } from '../types';
import { createPointLogRoute } from '../utils/point-log';

const DEFAULT_BATH_TYPES = ['Full Bath', 'Sponge Bath', 'Wipe Down'];

export const { GET, POST, PUT, DELETE } = createPointLogRoute<BathLogCreate>({
  model: 'bathLog',
  label: 'Bath log',
  createFields: ['babyId', 'bathType', 'soapUsed', 'shampooUsed', 'notes'],
  updateFields: ['bathType', 'soapUsed', 'shampooUsed', 'notes'],
  notifyType: 'bath',
  getSpecial: async (searchParams, familyId) => {
    // bathTypes=true returns unique custom bath types (defaults excluded)
    if (searchParams.get('bathTypes') !== 'true') return null;

    const rows = await prisma.bathLog.findMany({
      where: { familyId, bathType: { not: null } },
      distinct: ['bathType'],
      select: { bathType: true },
    });

    const uniqueBathTypes = rows
      .map((row) => row.bathType)
      .filter((bathType): bathType is string => bathType !== null && bathType.trim() !== '')
      .filter((bathType) => !DEFAULT_BATH_TYPES.some((def) => def.toLowerCase() === bathType.toLowerCase()));

    return NextResponse.json<ApiResponse<string[]>>({ success: true, data: uniqueBathTypes });
  },
});
