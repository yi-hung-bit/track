import React, { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import type { ColabCellSpec } from '../utils/colabGenerator';

interface ColabNotebookPanelProps {
  cells: ColabCellSpec[];
  onDownloadIpynb: () => void;
}

export const ColabNotebookPanel: React.FC<ColabNotebookPanelProps> = ({
  cells,
  onDownloadIpynb,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  const fullScript = cells.map((c) => `# ${c.title}\n${c.code}`).join('\n\n');

  return (
    <section
      id="colab"
      className="bg-white border border-slate-200 rounded-lg p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Google Colab Python 執行腳本（同步目前校正與 ROI 參數）
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            可直接下載 <span className="font-mono">.ipynb</span> 匯入 Google Colab，或逐格複製程式碼執行
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => handleCopy('all', fullScript)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copiedId === 'all' ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copiedId === 'all' ? '已複製全部' : '複製全部 Python'}</span>
          </button>

          <button
            type="button"
            onClick={onDownloadIpynb}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>下載 Colab (.ipynb)</span>
          </button>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
        {cells.map((cell) => (
          <div
            key={cell.id}
            className="border border-slate-200 rounded-md bg-slate-50 flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white border-b border-slate-200">
              <div className="min-w-0">
                <h3 className="text-xs font-semibold text-slate-900 truncate">
                  {cell.title}
                </h3>
                <p className="text-[11px] text-slate-500 truncate mt-0.5">
                  {cell.description}
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(cell.id, cell.code)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedId === cell.id ? (
                  <Check className="w-3 h-3 text-emerald-600" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>{copiedId === cell.id ? '已複製' : '複製'}</span>
              </button>
            </div>
            <pre className="p-3.5 text-[11px] leading-relaxed font-mono text-slate-800 overflow-x-auto max-h-64">
              <code>{cell.code}</code>
            </pre>
          </div>
        ))}
      </div>
    </section>
  );
};
