import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw, X } from 'lucide-react';
import { api, apiPost } from '@/lib/api';

interface TrashItem {
  id: string;
  entity_type: string;
  entity_id: string;
  original_path: string;
  created_at: string;
}

const typeLabel: Record<string, string> = {
  project: '项目',
  page: '原型页面',
  asset: '素材',
  doc: '文档',
};

export function TrashDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const { data } = useQuery<{ items: TrashItem[] }>({
    queryKey: ['trash'],
    queryFn: () => api('/api/trash'),
    enabled: open,
  });
  const restore = useMutation({
    mutationFn: (id: string) => apiPost(`/api/trash/${id}/restore`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['trash'] });
      void qc.invalidateQueries({ queryKey: ['projects'] });
    },
  });

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.25)' }} />
        <Dialog.Content
          className="dialog card"
          style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', width: 560, maxHeight: '70vh', overflow: 'auto', zIndex: 100 }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Dialog.Title style={{ fontSize: 16, fontWeight: 600 }}>本机回收站</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="btn btn-ghost" aria-label="关闭"><X size={16} /></button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="muted" style={{ marginTop: 8, fontSize: 12 }}>
            删除的内容保存在这里，可恢复到原来的位置。
          </Dialog.Description>
          <div style={{ marginTop: 20 }}>
            {!data?.items.length ? (
              <p className="muted">回收站是空的。</p>
            ) : (
              data.items.map((item) => (
                <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 0', borderTop: '1px solid var(--rule)' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p style={{ fontSize: 14 }}>{typeLabel[item.entity_type] || item.entity_type}</p>
                    <p className="mono muted" style={{ marginTop: 2 }}>{item.original_path || item.entity_id}</p>
                  </div>
                  <button type="button" className="btn btn-secondary" onClick={() => restore.mutate(item.id)}>
                    <RotateCcw size={14} /> 恢复
                  </button>
                </div>
              ))
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
