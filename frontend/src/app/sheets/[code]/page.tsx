import { notFound } from 'next/navigation';
import { SheetWorkspaceClient } from '../../../components/SheetWorkspaceClient';
import {
  fetchSheetBatches,
  type SheetBatchesResponse,
  type SheetCode,
} from '../../../lib/api';

export const dynamic = 'force-dynamic';

const VALID_CODES = new Set<SheetCode>(['B1', 'B2', 'B3']);

export default async function SheetPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code: rawCode } = await params;
  const code = rawCode.toUpperCase() as SheetCode;

  if (!VALID_CODES.has(code)) {
    notFound();
  }

  let data: SheetBatchesResponse | null = null;
  let online = true;

  try {
    data = await fetchSheetBatches(code);
  } catch {
    online = false;
  }

  return (
    <SheetWorkspaceClient
      sheetCode={code}
      initialData={data}
      initialOnline={online}
    />
  );
}
