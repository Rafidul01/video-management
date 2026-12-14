import { DashboardClient } from '../components/DashboardClient';
import { fetchDashboardOverview, type DashboardOverview } from '../lib/api';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  let overview: DashboardOverview | null = null;
  let online = true;

  try {
    overview = await fetchDashboardOverview();
  } catch {
    online = false;
  }

  return <DashboardClient initialData={overview} initialOnline={online} />;
}
