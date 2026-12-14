export interface SlotCoordinate {
  batchIndex: number;
  slotIndex: number; // 1-based: 1..dailyQuota
}

export function getSlotCoordinate(index: number, dailyQuota: number): SlotCoordinate {
  if (index < 0) {
    throw new Error('Item index must be non-negative');
  }
  if (dailyQuota <= 0) {
    throw new Error('Daily quota must be greater than zero');
  }

  return {
    batchIndex: Math.floor(index / dailyQuota),
    slotIndex: (index % dailyQuota) + 1,
  };
}

export function addUtcDays(date: Date, days: number): Date {
  const result = new Date(date.getTime());
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

export function toUtcDateOnly(date: Date = new Date()): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function buildDaySlots<T extends { slotIndex: number }>(
  tasks: T[],
  dailyQuota: number,
): Array<T | null> {
  const slots: Array<T | null> = Array.from({ length: dailyQuota }, () => null);
  for (const task of tasks) {
    if (task.slotIndex >= 1 && task.slotIndex <= dailyQuota) {
      slots[task.slotIndex - 1] = task;
    }
  }
  return slots;
}

/**
 * Pure simulation of deleting an item at `deleteGlobalIndex` and rebalancing
 * remaining items across consecutive day batches of size `dailyQuota`.
 */
export function simulateDeleteAndShift<T>(
  orderedItems: T[],
  deleteGlobalIndex: number,
  dailyQuota: number,
): Array<{ item: T; batchIndex: number; slotIndex: number }> {
  if (deleteGlobalIndex < 0 || deleteGlobalIndex >= orderedItems.length) {
    throw new Error('deleteGlobalIndex out of range');
  }

  const remaining = orderedItems.filter((_, idx) => idx !== deleteGlobalIndex);
  return remaining.map((item, idx) => ({
    item,
    ...getSlotCoordinate(idx, dailyQuota),
  }));
}
