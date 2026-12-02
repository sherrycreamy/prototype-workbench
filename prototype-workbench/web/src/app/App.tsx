import { Suspense, lazy } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Home } from '@/pages/Home';
import { Workbench } from '@/app/Workbench';

// 路由级分包：首屏只加载首页与工作台外壳，各功能页按需拉。
// 之前是单个 970kB 的 chunk，首屏要等所有页面代码；拆开后首页只付自己那份。
const PrototypesPage = lazy(() =>
  import('@/features/prototypes/PrototypesPage').then((m) => ({ default: m.PrototypesPage })),
);
const StylesPage = lazy(() =>
  import('@/features/styles/StylesPage').then((m) => ({ default: m.StylesPage })),
);
const PromptsPage = lazy(() =>
  import('@/features/prompts/PromptsPage').then((m) => ({ default: m.PromptsPage })),
);
const DocsPage = lazy(() => import('@/features/docs/DocsPage').then((m) => ({ default: m.DocsPage })));
const TodosPage = lazy(() =>
  import('@/features/todos/TodosPage').then((m) => ({ default: m.TodosPage })),
);
const SettingsPage = lazy(() =>
  import('@/features/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);

function PageFallback() {
  return (
    <div className="card" style={{ padding: 20 }} role="status" aria-label="正在加载">
      <p className="muted" style={{ fontSize: 13 }}>正在加载…</p>
    </div>
  );
}

function withFallback(node: React.ReactNode) {
  return <Suspense fallback={<PageFallback />}>{node}</Suspense>;
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/project/:projectId" element={<Workbench />}>
        <Route index element={withFallback(<TodosPage />)} />
        <Route path="prototypes" element={withFallback(<PrototypesPage />)} />
        <Route path="styles" element={withFallback(<StylesPage />)} />
        <Route path="prompts" element={withFallback(<PromptsPage />)} />
        <Route path="docs" element={withFallback(<DocsPage />)} />
        <Route path="settings" element={withFallback(<SettingsPage />)} />
      </Route>
      <Route path="*" element={<Home />} />
    </Routes>
  );
}
