import { NextResponse } from 'next/server';
import prisma from '../db';
import { ApiResponse, DiaperLogCreate } from '../types';
import { createPointLogRoute } from '../utils/point-log';

export const { GET, POST, PUT, DELETE } = createPointLogRoute<DiaperLogCreate>({
  model: 'diaperLog',
  label: 'Diaper log',
  createFields: ['babyId', 'type', 'condition', 'color', 'colorText', 'smell', 'blowout', 'creamApplied', 'notes'],
  updateFields: ['type', 'condition', 'color', 'colorText', 'smell', 'blowout', 'creamApplied', 'notes'],
  notifyType: 'diaper',
  notifyDetails: (body) => ({ type: body.type }),
  resetTimerType: 'diaper',
});
