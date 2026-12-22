'use client';

type MathOperatorBarProps = {
  onInsert: (symbol: string) => void;
};

const OPERATORS = ['+', '-', '×', ':', '(', ')'] as const;

export function MathOperatorBar({ onInsert }: MathOperatorBarProps) {
  return (
    <div
      role="toolbar"
      aria-label="Operadores matemáticos"
      className="sticky bottom-2 z-20 rounded-2xl border border-zinc-700 bg-zinc-900/95 p-1.5 shadow-lg backdrop-blur"
    >
      <div className="grid grid-cols-6 gap-1.5">
        {OPERATORS.map((symbol) => (
          <button
            key={symbol}
            type="button"
            tabIndex={-1}
            onPointerDown={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onInsert(symbol)}
            className="rounded-xl border border-zinc-700/80 bg-zinc-800 py-2 text-center text-sm font-semibold text-zinc-100 transition active:scale-95 active:bg-zinc-700"
          >
            {symbol}
          </button>
        ))}
      </div>
    </div>
  );
}
