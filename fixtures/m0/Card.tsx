export function Card() {
  return (
    <article data-vcc-id="card" className="relative p-8 rounded-lg border border-slate-200 bg-white shadow-sm">
      <span data-vcc-id="statusBadge" className="absolute right-5 top-4 px-3 py-2 rounded-full bg-emerald-600 text-xs font-medium text-white">
        Live
      </span>
      <div data-vcc-id="content" className="flex flex-col gap-0">
        <p data-vcc-id="eyebrow" className="text-xs font-medium uppercase tracking-wide text-slate-500">
          M1 Fixture
        </p>
        <h2 data-vcc-id="title" className="text-xl font-semibold text-slate-900">
          可视化修改这张卡片
        </h2>
        <p data-vcc-id="description" className="text-sm leading-6 text-slate-600">
          单击选择外层盒子，双击逐层下钻。Padding、Gap、圆角和颜色会直接写回这个 TSX 文件。
        </p>
        <div data-vcc-id="actions" className="flex items-center gap-5">
          <button data-vcc-id="primaryAction" className="px-4 py-2 rounded-lg bg-emerald-600 text-white">
            开心呢
          </button>
          <button data-vcc-id="secondaryAction" className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-slate-700">
            查看 Diff
          </button>
          <a data-vcc-id="docsLink" href="/docs" target="_self" rel="noopener" className="px-4 py-2 rounded-lg text-slate-700">
            查看文档
          </a>
        </div>
      </div>
    </article>
  );
}
