import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Wrench,
  Lock,
  CheckCircle2,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { MCP_TOOLS, type HealthReadiness, type ToolCallTraceEntry } from '../shared/types.ts';

interface ToolActivityPanelProps {
  entries: ToolCallTraceEntry[];
  health?: HealthReadiness | null;
  compact?: boolean;
}

const FRIENDLY_TOOL_LABELS: Readonly<Record<string, string>> = {
  search_restaurants: 'Finding restaurants',
  get_menu: 'Reviewing menu options',
  add_to_cart: 'Updating your cart',
  view_cart: 'Checking dietary preferences & cart',
  preview_order: 'Preparing your order summary',
  place_order: 'Placing your order',
  track_order: 'Checking order status',
  cancel_order: 'Cancelling your order',
};

export function getFriendlyToolLabel(toolName: string): string {
  return FRIENDLY_TOOL_LABELS[toolName] ?? 'Running check';
}

export function ToolActivityPanel({ entries, health, compact = false }: ToolActivityPanelProps) {
  const [expanded, setExpanded] = useState(!compact);
  const mcpReady = health?.layers.mcpServer.status === 'ready';
  const runningEntry = [...entries].reverse().find((e) => e.state === 'running');
  const errorCount = entries.filter((e) => e.state === 'error').length;

  const headerSubtitle = runningEntry
    ? `${getFriendlyToolLabel(runningEntry.toolName)}...`
    : entries.length > 0
      ? `${entries.length} step${entries.length === 1 ? '' : 's'}${errorCount > 0 ? ` · ${errorCount} issue${errorCount === 1 ? '' : 's'}` : ''}`
      : mcpReady
        ? `${MCP_TOOLS.length} tools connected`
        : `${MCP_TOOLS.length} tools available`;

  return (
    <section
      aria-label="Assistant tool activity"
      className="rounded-2xl border border-[#E5DDD0] bg-white transition-colors"
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between gap-4 px-4 sm:px-5 py-3 text-left hover:bg-[#FAF7F2]/70 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#E05314] rounded-2xl transition-colors min-h-[44px]"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {runningEntry ? (
            <Loader2 className="w-4 h-4 text-[#E05314] shrink-0 animate-spin" aria-hidden="true" />
          ) : errorCount > 0 ? (
            <AlertCircle className="w-4 h-4 text-[#C5440C] shrink-0" aria-hidden="true" />
          ) : (
            <Wrench className="w-4 h-4 text-[#E05314] shrink-0" aria-hidden="true" />
          )}
          <span className="text-xs sm:text-sm font-medium text-[#1F1A17] whitespace-nowrap">
            Activity
          </span>
          <span className="text-xs text-[#665B52] truncate">{headerSubtitle}</span>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-[#665B52] shrink-0">
          <span className="hidden sm:inline whitespace-nowrap">
            {expanded ? 'Hide details' : 'Show details'}
          </span>
          {expanded ? (
            <ChevronUp className="w-4 h-4" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-4 h-4" aria-hidden="true" />
          )}
        </div>
      </button>

      {expanded && (
        <div className="px-4 sm:px-5 pb-4 pt-1 border-t border-[#E5DDD0]/80">
          {entries.length > 0 ? (
            <ul className="divide-y divide-[#E5DDD0]/70 mt-1">
              {entries.map((entry) => {
                const isRunning = entry.state === 'running';
                const isError = entry.state === 'error';
                return (
                  <li
                    key={entry.id}
                    className="py-2.5 flex items-start justify-between gap-3 text-sm"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      {isRunning ? (
                        <Loader2
                          className="w-3.5 h-3.5 text-[#E05314] shrink-0 mt-0.5 animate-spin"
                          aria-hidden="true"
                        />
                      ) : isError ? (
                        <AlertCircle
                          className="w-3.5 h-3.5 text-[#C5440C] shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                      ) : (
                        <CheckCircle2
                          className="w-3.5 h-3.5 text-[#2E6B4E] shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="text-xs font-medium text-[#1F1A17]">
                            {getFriendlyToolLabel(entry.toolName)}
                          </span>
                          <code className="font-mono text-[11px] text-[#8C8076]">
                            {entry.toolName}
                          </code>
                        </div>
                        <p
                          className={`text-xs mt-0.5 leading-relaxed ${
                            isError ? 'text-[#9C3409]' : 'text-[#665B52]'
                          }`}
                        >
                          {entry.summary}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`font-mono text-[11px] whitespace-nowrap shrink-0 tabular-nums mt-0.5 ${
                        isRunning
                          ? 'text-[#E05314]'
                          : isError
                            ? 'text-[#C5440C]'
                            : 'text-[#8C8076]'
                      }`}
                    >
                      {entry.state === 'completed'
                        ? 'Done'
                        : entry.state === 'running'
                          ? 'Running'
                          : entry.state === 'error'
                            ? 'Failed'
                            : 'Pending'}
                      {typeof entry.durationMs === 'number' ? ` · ${entry.durationMs}ms` : ''}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="mt-3 space-y-3">
              <div className="flex items-center gap-2 text-xs text-[#665B52]">
                <Lock className="w-3.5 h-3.5 shrink-0 text-[#8C8076]" aria-hidden="true" />
                <span>
                  Authenticated endpoint <code className="font-mono text-[#1F1A17]">/mcp</code>{' '}
                  {mcpReady
                    ? 'handles all 8 verified ordering actions.'
                    : 'defines these 8 verified ordering actions.'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 pt-1">
                {MCP_TOOLS.map((tool) => (
                  <div
                    key={tool.name}
                    className="py-2 border-b border-[#E5DDD0]/60 last:border-b-0"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#1F1A17]">
                        {getFriendlyToolLabel(tool.name)}
                      </span>
                      <code className="font-mono text-[11px] text-[#8C8076] shrink-0">
                        {tool.name}
                      </code>
                    </div>
                    <p className="text-[11px] text-[#665B52] mt-0.5 leading-relaxed">
                      {tool.description}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
