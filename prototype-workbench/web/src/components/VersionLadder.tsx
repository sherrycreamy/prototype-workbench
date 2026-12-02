export function VersionLadder({ current, total = current, onSelect }: { current: number; total?: number; onSelect?: (v: number) => void }) {
  const steps = Math.min(Math.max(total, 0), 8);
  return (
    <span className="version-ladder" aria-label={`当前版本 v${current}，共 ${total} 个版本`}>
      {Array.from({ length: steps }, (_, i) => {
        const v = i + 1;
        return (
          <button
            key={v}
            type="button"
            className={`step ${v === current ? 'current' : ''}`}
            style={{ width: 8, height: 8, borderRadius: 2, padding: 0, border: 'none', background: v === current ? 'var(--data)' : 'var(--active)', cursor: onSelect ? 'pointer' : 'default' }}
            onClick={() => onSelect?.(v)}
            aria-label={`版本 ${v}`}
            title={`v${v}`}
          />
        );
      })}
      <span className={`label ${current > 0 ? 'current' : ''}`}>v{current}</span>
    </span>
  );
}
