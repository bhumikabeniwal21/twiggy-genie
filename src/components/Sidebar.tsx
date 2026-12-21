import {
  MessageSquarePlus,
  History,
  ReceiptText,
  SlidersHorizontal,
  UtensilsCrossed,
  Users,
  LogIn,
  LogOut,
  Trash2,
  X,
} from 'lucide-react';
import { BrandMark } from './BrandMark.tsx';
import type {
  ActiveView,
  AuthenticatedUser,
  ChatSessionSummary,
  UserProfileView,
} from '../shared/types.ts';

interface SidebarProps {
  activeView: ActiveView;
  user: AuthenticatedUser | null;
  profile: UserProfileView | null;
  chatSessions: ChatSessionSummary[];
  activeSessionId: string | null;
  onSelectView: (view: ActiveView) => void;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onNewChat: () => void;
  onLogout: () => void;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activeView,
  user,
  profile,
  chatSessions,
  activeSessionId,
  onSelectView,
  onSelectSession,
  onDeleteSession,
  onNewChat,
  onLogout,
  isOpenMobile,
  onCloseMobile,
}: SidebarProps) {
  const handleNav = (view: ActiveView) => {
    onSelectView(view);
    onCloseMobile();
  };

  const handleNewChat = () => {
    onNewChat();
    onCloseMobile();
  };

  const navContent = (
    <aside className="flex flex-col h-full w-[264px] bg-[#F2ECE3] border-r border-[#E5DDD0] px-4 py-5 select-none">
      <div className="flex items-center justify-between gap-3 px-1.5 mb-6">
        <button
          type="button"
          onClick={() => handleNav('chat')}
          className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0"
        >
          <BrandMark className="w-7 h-7 shrink-0" />
          <span className="font-display text-lg font-bold tracking-tight text-[#1F1A17]">
            Twiggy Genie
          </span>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 rounded-lg text-[#665B52] hover:bg-[#E5DDD0]/60 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <button
        type="button"
        onClick={handleNewChat}
        className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] text-white text-sm font-medium transition-colors whitespace-nowrap mb-6"
      >
        <MessageSquarePlus className="w-4 h-4 shrink-0" />
        <span>New chat</span>
      </button>

      <nav aria-label="Primary navigation" className="space-y-1">
        <button
          type="button"
          onClick={() => handleNav('browse')}
          className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
            activeView === 'browse'
              ? 'bg-white text-[#1F1A17]'
              : 'text-[#665B52] hover:text-[#1F1A17] hover:bg-white/60'
          }`}
        >
          <UtensilsCrossed className="w-4 h-4 shrink-0" />
          <span>Browse restaurants</span>
        </button>

        <button
          type="button"
          onClick={() => handleNav('groups')}
          className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
            activeView === 'groups'
              ? 'bg-white text-[#1F1A17]'
              : 'text-[#665B52] hover:text-[#1F1A17] hover:bg-white/60'
          }`}
        >
          <Users className="w-4 h-4 shrink-0" />
          <span>Group Order</span>
        </button>

        <button
          type="button"
          onClick={() => handleNav('orders')}
          className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
            activeView === 'orders'
              ? 'bg-white text-[#1F1A17]'
              : 'text-[#665B52] hover:text-[#1F1A17] hover:bg-white/60'
          }`}
        >
          <ReceiptText className="w-4 h-4 shrink-0" />
          <span>Past orders</span>
        </button>

        <button
          type="button"
          onClick={() => handleNav('profile')}
          className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
            activeView === 'profile'
              ? 'bg-white text-[#1F1A17]'
              : 'text-[#665B52] hover:text-[#1F1A17] hover:bg-white/60'
          }`}
        >
          <SlidersHorizontal className="w-4 h-4 shrink-0" />
          <span>Profile settings</span>
        </button>
      </nav>

      <div className="mt-7 pt-5 border-t border-[#E5DDD0] flex-1 min-h-0 flex flex-col">
        <div className="flex items-center gap-2 px-2 text-xs font-medium text-[#665B52] mb-2.5">
          <History className="w-3.5 h-3.5 shrink-0" />
          <span>Chat history</span>
        </div>
        {!user ? (
          <div className="px-2 py-3 rounded-xl border border-dashed border-[#D8CEBE] text-xs text-[#665B52] leading-relaxed">
            Saved conversations appear here after signing in.
          </div>
        ) : chatSessions.length === 0 ? (
          <div className="px-2 py-3 rounded-xl border border-dashed border-[#D8CEBE] text-xs text-[#665B52] leading-relaxed">
            No saved chat sessions yet. Start a conversation to keep your history.
          </div>
        ) : (
          <ul className="space-y-1 overflow-y-auto pr-1 flex-1 min-h-0">
            {chatSessions.map((session) => {
              const isActive = activeView === 'chat' && activeSessionId === session.id;
              return (
                <li key={session.id} className="group relative flex items-center">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSession(session.id);
                      onCloseMobile();
                    }}
                    className={`w-full text-left px-2.5 py-2 pr-8 rounded-xl text-xs transition-colors truncate ${
                      isActive
                        ? 'bg-white text-[#1F1A17] font-medium'
                        : 'text-[#665B52] hover:bg-white/60 hover:text-[#1F1A17]'
                    }`}
                    title={session.title}
                  >
                    {session.title}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete conversation ${session.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteSession(session.id);
                    }}
                    className="absolute right-1.5 p-1 rounded-lg text-[#8C8076] hover:text-[#C5440C] hover:bg-[#FAF7F2] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="pt-4 mt-4 border-t border-[#E5DDD0] space-y-2">
        {user ? (
          <div className="space-y-2.5">
            <div className="px-2">
              <p className="text-sm font-medium text-[#1F1A17] truncate">{user.fullName}</p>
              <p className="text-xs text-[#665B52] truncate">{user.email}</p>
              {profile && (
                <p className="text-[11px] text-[#8C8076] mt-0.5 truncate">
                  {profile.city} · {profile.dietaryPreference} · ₹{profile.defaultBudget}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                onLogout();
                onCloseMobile();
              }}
              className="w-full flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-white border border-[#E5DDD0] text-[#1F1A17] hover:bg-[#FAF7F2] text-sm font-medium transition-colors whitespace-nowrap"
            >
              <LogOut className="w-4 h-4 shrink-0" />
              <span>Log out</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => handleNav('auth')}
            className={`w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
              activeView === 'auth'
                ? 'bg-[#1F1A17] text-white'
                : 'bg-white border border-[#E5DDD0] text-[#1F1A17] hover:bg-[#FAF7F2]'
            }`}
          >
            <LogIn className="w-4 h-4 shrink-0" />
            <span>Sign in or sign up</span>
          </button>
        )}
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden lg:block h-full shrink-0">{navContent}</div>

      {isOpenMobile && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#1F1A17]/35 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full animate-gentle-in">{navContent}</div>
        </div>
      )}
    </>
  );
}
