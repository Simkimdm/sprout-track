#!/usr/bin/env node

/**
 * Normalize legacy interval logs (sleep/play/pump) to the unified
 * start/end/duration rule (startup/deploy CLI wrapper).
 *
 * Re-derives endTime/duration for every SleepLog, PlayLog and PumpLog row:
 * an explicit positive duration (minutes) wins and derives endTime, otherwise
 * endTime derives duration, otherwise both are cleared. Only rows whose values
 * actually change are written, so the script is idempotent and safe to re-run.
 *
 * Usage:
 *   node scripts/normalize-interval-logs.js           # apply changes
 *   node scripts/normalize-interval-logs.js --dry-run # report only
 *   npm run migrate:intervals
 */

const fs = require('fs');
const path = require('path');
const { PrismaClient } = require('@prisma/client');
const { createPrismaAdapter } = require('../prisma/prisma-adapter');
const {
  normalizeInterval,
  intervalNeedsUpdate,
  summarizeIntervalNormalization,
} = require('./normalize-interval-logs-core');

// Manually load environment variables from .env file (same approach as
// scripts/convert-sqlite-datetimes.js) so DATABASE_URL applies.
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  const envContent = fs.readFileSync(envPath, 'utf8');
  for (const line of envContent.split('\n')) {
    const trimmedLine = line.trim();
    if (trimmedLine && !trimmedLine.startsWith('#')) {
      const [key, ...valueParts] = trimmedLine.split('=');
      if (key && valueParts.length > 0 && !process.env[key.trim()]) {
        process.env[key.trim()] = valueParts.join('=').replace(/^["']|["']$/g, '');
      }
    }
  }
}

const MODELS = ['sleepLog', 'playLog', 'pumpLog'];
const dryRun = process.argv.includes('--dry-run');

async function main() {
  const prisma = new PrismaClient({ adapter: createPrismaAdapter(process.env.DATABASE_URL) });
  const stats = [];

  try {
    for (const model of MODELS) {
      const rows = await prisma[model].findMany({
        select: { id: true, startTime: true, endTime: true, duration: true },
      });

      let updated = 0;
      for (const row of rows) {
        if (!intervalNeedsUpdate(row)) continue;
        const normalized = normalizeInterval(row);
        if (!dryRun) {
          await prisma[model].update({
            where: { id: row.id },
            data: { endTime: normalized.endTime, duration: normalized.duration },
          });
        }
        updated += 1;
      }

      stats.push({ model, scanned: rows.length, updated });
      console.log(`${model}: scanned ${rows.length}, ${dryRun ? 'would update' : 'updated'} ${updated}`);
    }

    const summary = summarizeIntervalNormalization(stats);
    console.log(
      `Done (${dryRun ? 'dry-run' : 'applied'}): ${summary.totalScanned} rows scanned, ${summary.totalUpdated} rows ${dryRun ? 'would be' : ''} normalized.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error('Interval log normalization failed:', error);
  process.exit(1);
});
