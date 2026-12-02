import * as AlertDialog from '@radix-ui/react-alert-dialog';

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = '确认删除',
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.25)' }} />
        <AlertDialog.Content
          className="dialog card"
          style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', width: 420, zIndex: 100 }}
        >
          <AlertDialog.Title style={{ fontSize: 16, fontWeight: 600 }}>{title}</AlertDialog.Title>
          <AlertDialog.Description style={{ marginTop: 8, color: 'var(--muted)' }}>{description}</AlertDialog.Description>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 12, marginTop: 24 }}>
            <AlertDialog.Cancel asChild>
              <button type="button" className="btn btn-secondary">取消</button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <button type="button" className="btn btn-danger" onClick={onConfirm} data-testid="confirm-delete">
                {confirmLabel}
              </button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
