import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Eye, EyeOff } from 'lucide-react';
import { api, apiPost } from '@/lib/api';

interface WatchStatus {
  enabled: boolean;
  debounceMs: number;
  lastEvent: { pageId: string; at: string; note: string } | null;
  error?: string;
}

const DEBOUNCE_OPTIONS = [1000, 3000, 5000, 10000];

/** 外部改动监听的开关与防抖时长 */
export function WatchSection() {
  const qc = useQueryClient();
  const { data } = useQuery<WatchStatus>({
    queryKey: ['watch-status'],
    queryFn: () => api('/api/settings/watch'),
    refetchInterval: 20_000,
  });

  const setWatch = useMutation<WatchStatus, Error, { enabled?: boolean; debounceMs?: number }>({
    mutationFn: (body) => apiPost('/api/settings/watch', body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['watch-status'] }),
  });

  const enabled = data?.enabled ?? false;

  return (
    <div data-testid="watch-section">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <button
          type="button"
          className={enabled ? 'btn btn-primary' : 'btn btn-secondary'}
          aria-pressed={enabled}
          data-testid="watch-toggle"
          disabled={setWatch.isPending}
          onClick={() => setWatch.mutate({ enabled: !enabled })}
        >
          {enabled ? <Eye size={15} /> : <EyeOff size={15} />}
          {enabled ? '正在监听' : '已关闭'}
        </button>
        <span className="muted" style={{ fontSize: 12 }}>
          {enabled ? '页面文件被外部改动后会自动存版，旧版本保留。' : '关掉后 Agent 改文件不会自动存版，只能手动回写。'}
        </span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14 }}>
        <span className="muted" style={{ fontSize: 12 }}>防抖</span>
        <select
          className="input"
          aria-label="防抖时长"
          style={{ height: 30, fontSize: 13 }}
          value={data?.debounceMs ?? 3000}
          onChange={(e) => setWatch.mutate({ enabled, debounceMs: Number(e.target.value) })}
        >
          {DEBOUNCE_OPTIONS.map((ms) => (
            <option key={ms} value={ms}>
              {ms / 1000} 秒内的连续写入只存一版
            </option>
          ))}
        </select>
      </div>

      {data?.lastEvent && (
        <p className="muted mono" style={{ marginTop: 12, fontSize: 11 }}>
          最近一次：{new Date(data.lastEvent.at).toLocaleString('zh-CN')} · {data.lastEvent.note}
        </p>
      )}

      {setWatch.data?.error && (
        <p style={{ marginTop: 10, fontSize: 12, color: 'var(--negative)', display: 'flex', gap: 6 }}>
          <AlertTriangle size={13} /> {setWatch.data.error}
        </p>
      )}
    </div>
  );
}
