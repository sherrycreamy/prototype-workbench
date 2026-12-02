import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { SaveState as SaveStateType } from '@workbench/shared';

export function SaveState() {
  const { data, isError } = useQuery<SaveStateType>({
    queryKey: ['save-state'],
    queryFn: () => api('/api/settings/save-state'),
    refetchInterval: 30000,
  });
  const state = isError ? 'error' : (data?.status || 'saved');
  const label = state === 'saved' ? '已保存到本机' : state === 'saving' ? '正在保存…' : '保存失败';
  return (
    <span className={`save-state ${state}`} data-testid="save-state" role="status">
      <span className="dot" />
      {label}
    </span>
  );
}
