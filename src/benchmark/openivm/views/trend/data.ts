import type { Snapshot } from '../../data/api';
import type { MachineBadgeData } from '../../heatmap/CommitMatrix';

export interface TrendScope {
  data: Snapshot;
  limit?: number;
  sf: number;
  params?: URLSearchParams;
  localOverlay?: boolean;
  fleet?: ReadonlyMap<string, MachineBadgeData>;
  selectRun?: (id: string) => void;
}

export function useTrendData(scope: TrendScope, project?: string): { data: Snapshot; error?: string } {
  const query = scope.params?.get('q')?.trim().toLowerCase() ?? '';
  return { data: { ...scope.data, models: scope.data.models.filter(model =>
    (!project || model.project === project) && (!query || `${model.id} ${model.name}`.toLowerCase().includes(query))) } };
}
