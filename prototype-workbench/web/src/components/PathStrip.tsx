import { useState } from 'react';

export function PathStrip({ path: value, label }: { path: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="path-strip" data-testid="path-strip">
      {label && <span className="muted" style={{ fontSize: 12 }}>{label}</span>}
      <code title={value}>{value}</code>
      <button type="button" onClick={copy} aria-label="复制路径">
        {copied ? '已复制' : '复制'}
      </button>
    </div>
  );
}
