import React from "react";

export type WorkspaceTab = "import" | "geo_logos" | "conflicts" | "triage" | "export";

interface TopBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  hasRecords: boolean;
  conflictCount?: number;
  neonUserEmail?: string | null;
  onNeonSignOut?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  onSelectTab,
  hasRecords,
  conflictCount = 0,
  neonUserEmail,
  onNeonSignOut,
}) => {
  const navItems: Array<{ id: WorkspaceTab; label: string; count?: number }> = [
    { id: "import", label: "1. Connect & Queue" },
    { id: "geo_logos", label: "2. Geo & Logos" },
    { id: "conflicts", label: "3. Research & Conflicts", count: conflictCount },
    { id: "triage", label: "4. Gemini Verifier" },
    { id: "export", label: "5. Export" },
  ];

  return (
    <header className="h-14 shrink-0 border-b border-slate-800 bg-[#0F1521] px-6 flex items-center justify-between gap-6">
      <button
        type="button"
        onClick={() => onSelectTab("import")}
        className="font-display text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 rounded-sm"
      >
        VeritasHE
      </button>

      <nav
        className="flex items-center gap-6 overflow-x-auto"
        aria-label="Primary pipeline navigation"
      >
        {navItems.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`relative py-4 text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 flex items-center gap-2 ${
                isActive
                  ? "text-sky-400"
                  : "text-slate-400 hover:text-slate-100"
              }`}
            >
              <span>{item.label}</span>
              {typeof item.count === "number" && item.count > 0 && (
                <span className="font-mono tabular-nums text-[11px] text-amber-400">
                  ({item.count})
                </span>
              )}
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-0.5 bg-sky-400"
                />
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-4 shrink-0">
        {neonUserEmail ? (
          <div className="flex items-center gap-2 text-xs text-slate-400 font-mono">
            <span
              className="text-emerald-400 truncate max-w-[180px]"
              title={neonUserEmail}
            >
              {neonUserEmail}
            </span>
            {onNeonSignOut && (
              <button
                type="button"
                onClick={onNeonSignOut}
                className="text-slate-400 hover:text-slate-200 underline cursor-pointer"
              >
                Sign out
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onSelectTab("import")}
            className="text-xs font-medium text-amber-400 hover:text-amber-300 cursor-pointer whitespace-nowrap"
          >
            Sign in to Neon
          </button>
        )}

        <button
          type="button"
          onClick={() => onSelectTab("export")}
          disabled={!hasRecords}
          className="px-3.5 py-1.5 text-xs font-semibold bg-[#161F30] border border-slate-700 text-slate-200 rounded-md hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer"
        >
          Export
        </button>
      </div>
    </header>
  );
};
