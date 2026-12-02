import { useState, type CSSProperties } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { api, apiPost } from '@/lib/api';

interface DiffRow {
  path: string;
  a: string;
  b: string;
  kind: 'changed' | 'only-a' | 'only-b';
}

const HEX = /^#[0-9a-f]{6}$/i;

/** 两张风格卡的 token 差异：只列不同项，看完可以直接选一套用 */
export function StyleDiff({
  projectId,
  styles,
  initialA,
  onClose,
}: {
  projectId: string;
  styles: { id: string; name: string }[];
  initialA?: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [a, setA] = useState(initialA || styles[0]?.id || '');
  const [b, setB] = useState(styles.find((s) => s.id !== (initialA || styles[0]?.id))?.id || '');
  const [notice, setNotice] = useState('');
  // 只记「取了右边」的 token，其余默认跟左边；空对象 = 完全等于左边
  const [picks, setPicks] = useState<Record<string, 'b'>>({});
  const [mixName, setMixName] = useState('');

  const { data } = useQuery<{ rows: DiffRow[]; a: { name: string }; b: { name: string }; error?: string }>({
    queryKey: ['style-diff', a, b],
    queryFn: () => api(`/api/projects/${projectId}/styles/diff?a=${a}&b=${b}`),
    enabled: !!a && !!b && a !== b,
  });

  const apply = useMutation<{ ok?: boolean; styleName?: string; error?: string }, Error, string>({
    mutationFn: (styleId) => apiPost(`/api/projects/${projectId}/styles/${styleId}/apply`, {}),
    onSuccess: (r) => {
      if (r?.error) {
        setNotice(`套用失败：${r.error}`);
        return;
      }
      void qc.invalidateQueries({ queryKey: ['styles', projectId] });
      void qc.invalidateQueries({ queryKey: ['style-summary', projectId] });
      setNotice(`已套用「${r.styleName}」`);
    },
    onError: (e) => setNotice(`套用失败：${e.message}`),
  });

  const mix = useMutation<{ ok?: boolean; styleName?: string; error?: string }, Error, void>({
    mutationFn: () =>
      apiPost(`/api/projects/${projectId}/styles/mix`, {
        a,
        b,
        name: mixName.trim() || undefined,
        picks: Object.fromEntries(Object.entries(picks).map(([k]) => [k, 'b'])),
      }),
    onSuccess: (r) => {
      if (r?.error) {
        setNotice(`合成失败：${r.error}`);
        return;
      }
      void qc.invalidateQueries({ queryKey: ['styles', projectId] });
      setPicks({});
      setMixName('');
      setNotice(`已合成「${r.styleName}」，可在风格库里套用`);
    },
    onError: (e) => setNotice(`合成失败：${e.message}`),
  });

  const pickedCount = Object.keys(picks).length;

  return (
    <div
      role="dialog"
      aria-label="风格卡对比"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.32)',
        zIndex: 70,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="card" style={{ width: 720, maxHeight: '86vh', display: 'flex', flexDirection: 'column', padding: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', padding: '16px 20px 12px' }}>
          <h3 style={{ fontSize: 15, fontWeight: 600, flex: 1 }}>风格卡对比</h3>
          <button type="button" aria-label="关闭对比" onClick={onClose} style={{ color: 'var(--muted)' }}>
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, padding: '0 20px 12px' }}>
          <select
            className="input"
            aria-label="左侧风格卡"
            value={a}
            onChange={(e) => { setA(e.target.value); setPicks({}); setNotice(''); }}
            style={{ flex: 1, minWidth: 0 }}
          >
            {styles.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select
            className="input"
            aria-label="右侧风格卡"
            value={b}
            onChange={(e) => { setB(e.target.value); setPicks({}); setNotice(''); }}
            style={{ flex: 1, minWidth: 0 }}
          >
            {styles.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>

        <div style={{ flex: 1, overflow: 'auto', padding: '0 20px' }}>
          {a === b ? (
            <p className="muted" style={{ fontSize: 12 }}>选两张不同的卡才能比。</p>
          ) : !data ? (
            <p className="muted" style={{ fontSize: 12 }}>加载中…</p>
          ) : data.error ? (
            <p style={{ color: 'var(--negative)', fontSize: 12 }}>{data.error}</p>
          ) : data.rows.length === 0 ? (
            <p className="muted" style={{ fontSize: 12 }}>两套完全一致。</p>
          ) : (
            <>
              <p className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                共 {data.rows.filter((r) => r.path !== 'name').length} 项不同，相同的 token 已省略。点任意一行的取值即选用它，
                都相同的项跟随左边。
              </p>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr className="muted" style={{ textAlign: 'left' }}>
                    <th style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>token</th>
                    <th style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>{data.a?.name ?? 'A'}</th>
                    <th style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>{data.b?.name ?? 'B'}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.filter((r) => r.path !== 'name').map((r) => {
                    const useB = picks[r.path] === 'b';
                    const cell = (side: 'a' | 'b'): CSSProperties => {
                      // 默认跟随左边，所以只有「显式改成右边」的那一格才需要标记
                      const active = side === 'b' && useB;
                      return {
                        padding: '5px 8px',
                        borderBottom: '1px solid var(--rule)',
                        cursor: 'pointer',
                        background: active ? 'var(--data-soft)' : 'transparent',
                        boxShadow: active ? 'inset 2px 0 0 var(--data)' : 'none',
                      };
                    };
                    const choose = (side: 'a' | 'b') =>
                      setPicks((prev) => {
                        const next = { ...prev };
                        if (side === 'b') next[r.path] = 'b';
                        else delete next[r.path];
                        return next;
                      });
                    return (
                    <tr key={r.path} data-testid="diff-row">
                      <td className="mono" style={{ padding: '5px 8px', borderBottom: '1px solid var(--rule)' }}>{r.path}</td>
                      <td
                        data-testid="pick-a"
                        title="用左边的值"
                        onClick={() => choose('a')}
                        style={{ ...cell('a'), fontSize: 12 }}
                      >
                        {HEX.test(r.a) && (
                          <span
                            style={{
                              display: 'inline-block',
                              width: 10,
                              height: 10,
                              background: r.a,
                              borderRadius: 2,
                              border: '1px solid var(--border)',
                              marginRight: 6,
                            }}
                          />
                        )}
                        {r.a || '—'}
                      </td>
                      <td
                        data-testid="pick-b"
                        title="用右边的值"
                        onClick={() => choose('b')}
                        style={{ ...cell('b'), fontSize: 12 }}
                      >
                        {HEX.test(r.b) && (
                          <span
                            style={{
                              display: 'inline-block',
                              width: 10,
                              height: 10,
                              background: r.b,
                              borderRadius: 2,
                              border: '1px solid var(--border)',
                              marginRight: 6,
                            }}
                          />
                        )}
                        {r.b || '—'}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: '12px 20px',
            borderTop: '1px solid var(--border)',
          }}
        >
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              className="input"
              data-testid="mix-name"
              aria-label="合成后的名称"
              placeholder={`${data?.a?.name ?? '左边'} × ${data?.b?.name ?? '右边'}`}
              value={mixName}
              onChange={(e) => setMixName(e.target.value)}
              style={{ flex: 1, minWidth: 0, height: 32, fontSize: 13 }}
            />
            <button
              type="button"
              className="btn btn-primary"
              data-testid="mix-create"
              style={{ height: 32, fontSize: 13, whiteSpace: 'nowrap' }}
              disabled={!a || a === b || pickedCount === 0 || mix.isPending}
              title={pickedCount === 0 ? '先点上表里要取右边的项' : '以左边为底合成一张新卡'}
              onClick={() => mix.mutate()}
            >
              {mix.isPending ? '合成中…' : `合成新卡（取右边 ${pickedCount} 项）`}
            </button>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ height: 30, fontSize: 12 }}
              disabled={!a || a === b || apply.isPending}
              onClick={() => apply.mutate(a)}
            >
              <Check size={14} /> 用左边这套
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ height: 30, fontSize: 12 }}
              disabled={!b || a === b || apply.isPending}
              onClick={() => apply.mutate(b)}
            >
              <Check size={14} /> 用右边这套
            </button>
            {notice && (
              <span
                role="status"
                data-testid="diff-notice"
                style={{
                  marginLeft: 'auto',
                  fontSize: 12,
                  color: notice.includes('失败') ? 'var(--negative)' : 'var(--positive)',
                }}
              >
                {notice}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
