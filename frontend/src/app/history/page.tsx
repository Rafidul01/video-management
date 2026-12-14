import { CompletedHistoryClient } from '../../components/CompletedHistoryClient';
import {
  fetchCompletedHistory,
  type CompletedHistoryResponse,
  type SheetCode,
} from '../../lib/api';

export const dynamic = 'force-dynamic';

const VALID_CODES = new Set<SheetCode>(['B1', 'B2', 'B3']);

export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ sheet?: string }>;
}) {
  const { sheet } = await searchParams;
  const normalized = sheet?.toUpperCase() as SheetCode | undefined;
  const initialFilter: SheetCode | 'ALL' =
    normalized && VALID_CODES.has(normalized) ? normalized : 'ALL';

  let data: CompletedHistoryResponse | null = null;
  let online = true;

  try {
    data = await fetchCompletedHistory(initialFilter);
  } catch {
    online = false;
  }

  return (
    <CompletedHistoryClient
      initialSheetFilter={initialFilter}
      initialData={data}
      initialOnline={online}
    />
  );
}
