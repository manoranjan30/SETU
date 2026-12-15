import { BadRequestException } from '@nestjs/common';
import { isISO8601 } from 'class-validator';

export function parseSnagActionTime(value?: string): Date | null {
  if (value == null) return null;
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !isISO8601(value, { strict: true, strictSeparator: true })) {
    throw new BadRequestException('clientActionAt must be an ISO 8601 date-time with a timezone');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1) {
    throw new BadRequestException('clientActionAt must be a valid date-time');
  }
  return date;
}

export function snagActionTimes(value?: string, receivedAt = new Date()) {
  const clientAt = parseSnagActionTime(value);
  return {
    actionAt: clientAt && clientAt <= receivedAt ? clientAt : receivedAt,
    syncedAt: receivedAt,
  };
}
