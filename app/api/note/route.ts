import { NextResponse } from 'next/server';
import prisma from '../db';
import { ApiResponse, NoteCreate } from '../types';
import { createPointLogRoute } from '../utils/point-log';

export const { GET, POST, PUT, DELETE } = createPointLogRoute<NoteCreate>({
  model: 'note',
  label: 'Note',
  createFields: ['babyId', 'content', 'category'],
  updateFields: ['content', 'category'],
  notifyType: 'note',
  notifyDetails: (body) => ({ content: body.content }),
  getSpecial: async (searchParams, familyId) => {
    // categories=true returns the distinct non-null categories in use
    if (searchParams.get('categories') !== 'true') return null;

    const rows = await prisma.note.findMany({
      where: { familyId, category: { not: null } },
      distinct: ['category'],
      select: { category: true },
    });

    const uniqueCategories = rows
      .map((row) => row.category)
      .filter((category): category is string => category !== null);

    return NextResponse.json<ApiResponse<string[]>>({ success: true, data: uniqueCategories });
  },
});
