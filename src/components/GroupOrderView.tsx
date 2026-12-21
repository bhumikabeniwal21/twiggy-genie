import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Copy,
  Link2,
  LogOut,
  Minus,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  closeGroupApi,
  createGroupApi,
  fetchGroupApi,
  fetchRestaurantMenuApi,
  searchRestaurantsApi,
  joinGroupApi,
  leaveGroupApi,
  listGroupsApi,
  placeGroupOrderApi,
  previewGroupOrderApi,
  removeGroupItemApi,
  revokeGroupInviteApi,
  rotateGroupInviteApi,
  streamGroupUpdates,
  updateGroupApi,
  updateGroupBudgetApi,
  updateGroupItemApi,
  upsertGroupItemApi,
} from '../lib/api.ts';
import type {
  AuthenticatedUser,
  GroupOrderDetailDto,
  GroupOrderPreviewDto,
  GroupOrderSummaryDto,
  MenuDishDto,
  RestaurantSummaryDto,
  UserProfileView,
} from '../shared/types.ts';

interface GroupOrderViewProps {
  user: AuthenticatedUser | null;
  profile: UserProfileView | null;
  pendingInviteToken: string | null;
  onClearPendingInvite: () => void;
  onOpenAuth: () => void;
  onGroupOrderPlaced: (orderId: string) => void;
}

export function GroupOrderView({
  user,
  profile,
  pendingInviteToken,
  onClearPendingInvite,
  onOpenAuth,
  onGroupOrderPlaced,
}: GroupOrderViewProps) {
  const [groups, setGroups] = useState<GroupOrderSummaryDto[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [detail, setDetail] = useState<GroupOrderDetailDto | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create group form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [restaurants, setRestaurants] = useState<RestaurantSummaryDto[]>([]);
  const [groupName, setGroupName] = useState('');
  const [selectedRestaurantId, setSelectedRestaurantId] = useState('');
  const [groupBudgetInput, setGroupBudgetInput] = useState('');

  // Invite link management
  const [joinTokenInput, setJoinTokenInput] = useState('');
  const [freshInviteUrl, setFreshInviteUrl] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Personal menu picker for the active group's restaurant
  const [menuDishes, setMenuDishes] = useState<MenuDishDto[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);
  const [menuFilter, setMenuFilter] = useState('');
  const [myBudgetInput, setMyBudgetInput] = useState('');

  // Host confirmation preview state
  const [preview, setPreview] = useState<GroupOrderPreviewDto | null>(null);
  const [highValueChecked, setHighValueChecked] = useState(false);

  const loadGroups = async () => {
    if (!user) return;
    setLoadingList(true);
    const res = await listGroupsApi();
    setLoadingList(false);
    if (res.ok && res.data) {
      setGroups(res.data.groups);
      if (!selectedGroupId && res.data.groups.length > 0) {
        setSelectedGroupId(res.data.groups[0].id);
      }
    } else {
      setError(res.error?.message ?? 'Could not load your group orders.');
    }
  };

  const loadDetail = async (groupId: string) => {
    setLoadingDetail(true);
    const res = await fetchGroupApi(groupId);
    setLoadingDetail(false);
    if (res.ok && res.data) {
      setDetail(res.data.group);
      const selfMember = res.data.group.members.find((m) => m.isSelf);
      setMyBudgetInput(
        selfMember?.contributionBudget != null ? String(selfMember.contributionBudget) : '',
      );
      if (!res.data.group.hasActiveConfirmation) {
        setPreview(null);
        setHighValueChecked(false);
      }
    } else {
      setError(res.error?.message ?? 'Could not load group order details.');
    }
  };

  useEffect(() => {
    if (!user) {
      setGroups([]);
      setDetail(null);
      setSelectedGroupId(null);
      return;
    }
    void loadGroups();
  }, [user?.id]);

  // Handle incoming ?groupInvite= token cleanly once signed in
  useEffect(() => {
    if (!user || !pendingInviteToken) return;
    setJoinTokenInput(pendingInviteToken);
    (async () => {
      setBusy(true);
      setError(null);
      const res = await joinGroupApi(pendingInviteToken);
      setBusy(false);
      onClearPendingInvite();
      if (res.ok && res.data) {
        setDetail(res.data.group);
        setSelectedGroupId(res.data.group.id);
        setNotice(`Joined "${res.data.group.name}".`);
        void loadGroups();
      } else {
        setError(res.error?.message ?? 'Could not join group with this invite link.');
      }
    })();
  }, [user?.id, pendingInviteToken]);

  useEffect(() => {
    if (!user || !selectedGroupId) return;
    void loadDetail(selectedGroupId);
  }, [user?.id, selectedGroupId]);

  // Live SSE sync for the selected group
  useEffect(() => {
    if (!user || !selectedGroupId) return;
    const stop = streamGroupUpdates(selectedGroupId, (evt) => {
      if (evt.type === 'snapshot') return;
      if (evt.type === 'confirmation_invalidated') {
        setPreview(null);
        setHighValueChecked(false);
      }
      setNotice(evt.summary);
      void loadDetail(selectedGroupId);
      void loadGroups();
    });
    return stop;
  }, [user?.id, selectedGroupId]);

  // Load restaurant menu for adding personal items
  useEffect(() => {
    if (!user || !detail) {
      setMenuDishes([]);
      return;
    }
    let active = true;
    setMenuLoading(true);
    fetchRestaurantMenuApi(detail.restaurant.id).then((res) => {
      if (!active) return;
      setMenuLoading(false);
      if (res.ok && res.data) {
        setMenuDishes(res.data.dishes);
      }
    });
    return () => {
      active = false;
    };
  }, [user?.id, detail?.restaurant.id]);

  // Load open restaurants in user's city when opening Create Group form
  useEffect(() => {
    if (!user || !showCreateForm) return;
    searchRestaurantsApi({
      city: profile?.city,
      limit: 50,
      includeClosed: false,
      sortBy: 'rating',
    }).then((res) => {
      if (res.ok && res.data) {
        setRestaurants(res.data.restaurants);
        if (!selectedRestaurantId && res.data.restaurants.length > 0) {
          setSelectedRestaurantId(res.data.restaurants[0].id);
        }
      }
    });
  }, [user?.id, showCreateForm, profile?.city]);

  const filteredDishes = useMemo(() => {
    const q = menuFilter.trim().toLowerCase();
    return menuDishes
      .filter((d) => d.isAvailable)
      .filter((d) => !q || d.name.toLowerCase().includes(q) || d.cuisine.toLowerCase().includes(q))
      .slice(0, 18);
  }, [menuDishes, menuFilter]);

  const extractTokenFromInput = (raw: string): string => {
    const trimmed = raw.trim();
    try {
      const url = new URL(trimmed);
      const fromParam = url.searchParams.get('groupInvite');
      if (fromParam) return fromParam.trim();
    } catch {
      // Plain token pasted directly
    }
    return trimmed;
  };

  const handleCreateGroup = async (e: FormEvent) => {
    e.preventDefault();
    if (!groupName.trim() || !selectedRestaurantId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const parsedBudget = groupBudgetInput.trim() ? Number.parseInt(groupBudgetInput.trim(), 10) : null;
    const res = await createGroupApi({
      name: groupName.trim(),
      restaurantId: selectedRestaurantId,
      groupBudgetLimit: parsedBudget && Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : null,
    });
    setBusy(false);
    if (res.ok && res.data) {
      setDetail(res.data.group);
      setSelectedGroupId(res.data.group.id);
      setFreshInviteUrl(res.data.inviteUrl);
      setShowCreateForm(false);
      setGroupName('');
      setGroupBudgetInput('');
      setNotice('Group created. Share the invite link below with friends.');
      void loadGroups();
    } else {
      setError(res.error?.message ?? 'Could not create group order.');
    }
  };

  const handleJoinGroup = async (e: FormEvent) => {
    e.preventDefault();
    const token = extractTokenFromInput(joinTokenInput);
    if (!token) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await joinGroupApi(token);
    setBusy(false);
    if (res.ok && res.data) {
      setDetail(res.data.group);
      setSelectedGroupId(res.data.group.id);
      setJoinTokenInput('');
      setNotice(`Joined "${res.data.group.name}".`);
      void loadGroups();
    } else {
      setError(res.error?.message ?? 'Could not join group order.');
    }
  };

  const handleCopyInvite = async () => {
    if (!freshInviteUrl) return;
    try {
      await navigator.clipboard.writeText(freshInviteUrl);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      setNotice('Select and copy the invite link manually.');
    }
  };

  const handleRotateInvite = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    const res = await rotateGroupInviteApi(detail.id);
    setBusy(false);
    if (res.ok && res.data) {
      setDetail(res.data.group);
      setFreshInviteUrl(res.data.inviteUrl);
      setNotice('Invite link rotated. Old link is now invalid.');
    } else {
      setError(res.error?.message ?? 'Could not rotate invite link.');
    }
  };

  const handleToggleInvite = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    const res = await updateGroupApi(detail.id, { inviteEnabled: !detail.invite.enabled });
    setBusy(false);
    if (res.ok && res.data) {
      setDetail(res.data.group);
      setNotice(res.data.group.invite.enabled ? 'Invites resumed.' : 'Invites paused.');
    } else {
      setError(res.error?.message ?? 'Could not update invite availability.');
    }
  };

  const handleRevokeInvite = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    const res = await revokeGroupInviteApi(detail.id);
    setBusy(false);
    if (res.ok && res.data) {
      setDetail(res.data.group);
      setFreshInviteUrl(null);
      setNotice('Invite link revoked.');
    } else {
      setError(res.error?.message ?? 'Could not revoke invite link.');
    }
  };

  const handleAddMyDish = async (dish: MenuDishDto) => {
    if (!detail) return;
    const selfMember = detail.members.find((m) => m.isSelf);
    const existingQty = selfMember?.items.find((i) => i.dishId === dish.id)?.quantity ?? 0;
    setBusy(true);
    setError(null);
    const res = await upsertGroupItemApi(detail.id, { dishId: dish.id, quantity: existingQty + 1 });
    setBusy(false);
    if (res.ok && res.data) {
      setDetail(res.data.group);
      setPreview(null);
      setHighValueChecked(false);
      void loadGroups();
    } else {
      setError(res.error?.message ?? 'Could not add dish.');
    }
  };

  const handleUpdateMyItem = async (itemId: string, quantity: number) => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    const res =
      quantity <= 0
        ? await removeGroupItemApi(detail.id, itemId)
        : await updateGroupItemApi(detail.id, itemId, { quantity });
    setBusy(false);
    if (res.ok && res.data) {
      setDetail(res.data.group);
      setPreview(null);
      setHighValueChecked(false);
      void loadGroups();
    } else {
      setError(res.error?.message ?? 'Could not update item.');
    }
  };

  const handleSaveMyBudget = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    const parsed = myBudgetInput.trim() ? Number.parseInt(myBudgetInput.trim(), 10) : null;
    setBusy(true);
    setError(null);
    const res = await updateGroupBudgetApi(
      detail.id,
      parsed && Number.isFinite(parsed) && parsed > 0 ? parsed : null,
    );
    setBusy(false);
    if (res.ok && res.data) {
      setDetail(res.data.group);
      setPreview(null);
      setNotice('Updated your personal group budget cap.');
    } else {
      setError(res.error?.message ?? 'Could not update budget.');
    }
  };

  const handleLeaveGroup = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    const res = await leaveGroupApi(detail.id);
    setBusy(false);
    if (res.ok) {
      setDetail(null);
      setSelectedGroupId(null);
      setPreview(null);
      setNotice('You left the group order.');
      void loadGroups();
    } else {
      setError(res.error?.message ?? 'Could not leave group.');
    }
  };

  const handleCloseGroup = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    const res = await closeGroupApi(detail.id);
    setBusy(false);
    if (res.ok && res.data) {
      setDetail(res.data.group);
      setPreview(null);
      setFreshInviteUrl(null);
      setNotice('Group order closed.');
      void loadGroups();
    } else {
      setError(res.error?.message ?? 'Could not close group order.');
    }
  };

  const handlePreviewCheckout = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    const res = await previewGroupOrderApi(detail.id);
    setBusy(false);
    if (res.ok && res.data) {
      setPreview(res.data.preview);
      setHighValueChecked(false);
      void loadDetail(detail.id);
    } else {
      setError(res.error?.message ?? 'Could not preview group checkout.');
    }
  };

  const handlePlaceOrder = async () => {
    if (!detail || !preview) return;
    if (preview.requiresHighValueAck && !highValueChecked) {
      setError('Please acknowledge the high-value group order total before placing.');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await placeGroupOrderApi(detail.id, {
      confirmationId: preview.confirmationId,
      ...(preview.requiresHighValueAck && preview.highValueAckToken
        ? { highValueAckToken: preview.highValueAckToken }
        : {}),
    });
    setBusy(false);
    if (res.ok && res.data) {
      setDetail(res.data.group);
      setPreview(null);
      setFreshInviteUrl(null);
      setNotice(`Order ${res.data.order.orderNumber} placed for ₹${res.data.order.total}.`);
      onGroupOrderPlaced(res.data.order.id);
      void loadGroups();
    } else {
      setError(res.error?.message ?? 'Could not place group order.');
    }
  };

  if (!user) {
    return (
      <div className="h-full overflow-y-auto px-5 sm:px-8 py-12">
        <div className="max-w-xl mx-auto rounded-2xl bg-white border border-[#E5DDD0] p-8 text-center space-y-4">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-[#FFF3ED] text-[#E05314] flex items-center justify-center">
            <Users className="w-6 h-6" />
          </div>
          <h1 className="font-display text-2xl font-bold text-[#1F1A17]">
            Collaborative Group Orders
          </h1>
          <p className="text-sm text-[#665B52] leading-relaxed">
            Sign in to create a group order, share a secure invite link, keep each friend&apos;s
            dietary and allergen guardrails private, and split delivery and taxes fairly.
          </p>
          <button
            type="button"
            onClick={onOpenAuth}
            className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] text-white text-sm font-medium transition-colors"
          >
            Sign in to start a group order
          </button>
        </div>
      </div>
    );
  }

  const isHost = detail?.myRole === 'HOST';
  const isEditable = detail?.status === 'OPEN' || detail?.status === 'CHECKOUT_READY';

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-7 py-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold text-[#1F1A17] flex items-center gap-2.5">
              <Users className="w-6 h-6 text-[#E05314]" />
              <span>Group Orders</span>
            </h1>
            <p className="text-xs text-[#665B52] mt-1">
              Order together from one restaurant while keeping everyone&apos;s diet, allergen, and
              budget checks enforced server-side.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreateForm((prev) => !prev)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] text-white text-sm font-medium transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Create group</span>
          </button>
        </div>

        {error && (
          <div className="rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] px-4 py-3 flex items-start justify-between gap-3 text-xs text-[#9C3409]">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
            <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {notice && (
          <div className="rounded-xl bg-white border border-[#E5DDD0] px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-[#1F1A17]">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notice">
              <X className="w-3.5 h-3.5 text-[#8C8076]" />
            </button>
          </div>
        )}

        {/* Create Group Form */}
        {showCreateForm && (
          <form
            onSubmit={(e) => void handleCreateGroup(e)}
            className="rounded-2xl bg-white border border-[#E5DDD0] p-5 space-y-4 shadow-xs"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-[#1F1A17]">
                New group order ({profile?.city ?? 'Your city'})
              </h2>
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="text-xs text-[#8C8076] hover:text-[#1F1A17]"
              >
                Cancel
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="block text-xs text-[#665B52]">
                Group name
                <input
                  required
                  minLength={2}
                  maxLength={80}
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  placeholder="Friday Team Lunch"
                  className="mt-1 w-full rounded-xl border border-[#D8CEBE] bg-[#FAF7F2] px-3 py-2 text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#E05314]"
                />
              </label>
              <label className="block text-xs text-[#665B52]">
                Open restaurant
                <select
                  required
                  value={selectedRestaurantId}
                  onChange={(e) => setSelectedRestaurantId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#D8CEBE] bg-[#FAF7F2] px-3 py-2 text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#E05314]"
                >
                  {restaurants.length === 0 && <option value="">Loading open restaurants...</option>}
                  {restaurants.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.rating.toFixed(1)}★)
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs text-[#665B52]">
                Group budget limit (₹, optional)
                <input
                  type="number"
                  min={100}
                  max={200000}
                  value={groupBudgetInput}
                  onChange={(e) => setGroupBudgetInput(e.target.value)}
                  placeholder="e.g. 1500"
                  className="mt-1 w-full rounded-xl border border-[#D8CEBE] bg-[#FAF7F2] px-3 py-2 text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#E05314]"
                />
              </label>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy || !selectedRestaurantId}
                className="px-4 py-2 rounded-xl bg-[#E05314] hover:bg-[#C5440C] disabled:opacity-60 text-white text-sm font-medium transition-colors"
              >
                Create &amp; generate invite link
              </button>
            </div>
          </form>
        )}

        {/* Join via Invite Link */}
        <form
          onSubmit={(e) => void handleJoinGroup(e)}
          className="rounded-2xl bg-white border border-[#E5DDD0] p-4 flex flex-wrap items-center gap-3"
        >
          <Link2 className="w-4 h-4 text-[#E05314] shrink-0" />
          <input
            value={joinTokenInput}
            onChange={(e) => setJoinTokenInput(e.target.value)}
            placeholder="Paste a friend's group invite link or code..."
            className="flex-1 min-w-[200px] rounded-xl border border-[#D8CEBE] bg-[#FAF7F2] px-3 py-2 text-xs text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#E05314]"
          />
          <button
            type="submit"
            disabled={busy || !joinTokenInput.trim()}
            className="px-4 py-2 rounded-xl bg-[#1F1A17] hover:bg-[#332B26] disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap"
          >
            Join group
          </button>
        </form>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Group List */}
          <div className="lg:col-span-4 space-y-2.5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#8C8076] px-1">
              Your groups
            </h2>
            {loadingList ? (
              <div className="rounded-2xl bg-white border border-[#E5DDD0] p-4 text-xs text-[#665B52]">
                Loading groups...
              </div>
            ) : groups.length === 0 ? (
              <div className="rounded-2xl bg-white border border-dashed border-[#D8CEBE] p-5 text-xs text-[#665B52] leading-relaxed">
                No group orders yet. Create one or join a friend using an invite link.
              </div>
            ) : (
              <div className="space-y-2">
                {groups.map((g) => {
                  const active = g.id === selectedGroupId;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => {
                        setSelectedGroupId(g.id);
                        setFreshInviteUrl(null);
                      }}
                      className={`w-full text-left rounded-2xl border p-3.5 transition-colors ${
                        active
                          ? 'bg-white border-[#E05314] shadow-xs'
                          : 'bg-white border-[#E5DDD0] hover:border-[#D8CEBE]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-display text-sm font-semibold text-[#1F1A17] truncate">
                          {g.name}
                        </span>
                        <span className="text-[11px] font-medium text-[#C5440C] shrink-0">
                          {g.role === 'HOST' ? 'Host' : 'Member'}
                        </span>
                      </div>
                      <p className="text-xs text-[#665B52] truncate mt-0.5">{g.restaurant.name}</p>
                      <p className="text-[11px] text-[#8C8076] mt-1.5 tabular-nums">
                        {g.memberCount} member{g.memberCount === 1 ? '' : 's'} · {g.itemCount} item
                        {g.itemCount === 1 ? '' : 's'} · ₹{g.total} · {g.status}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Active Group Detail */}
          <div className="lg:col-span-8 space-y-4">
            {!detail && loadingDetail ? (
              <div className="rounded-2xl bg-white border border-[#E5DDD0] p-6 text-xs text-[#665B52]">
                Loading group details...
              </div>
            ) : !detail ? (
              <div className="rounded-2xl bg-white border border-dashed border-[#D8CEBE] p-8 text-center text-xs text-[#665B52]">
                Select a group order on the left to view selections and shares.
              </div>
            ) : (
              <>
                {/* Header & Shared Prep Disclaimer */}
                <div className="rounded-2xl bg-white border border-[#E5DDD0] p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="font-display text-xl font-bold text-[#1F1A17]">
                          {detail.name}
                        </h2>
                        <span className="text-[11px] font-semibold text-[#C5440C] bg-[#FFF3ED] px-2 py-0.5 rounded-lg">
                          {detail.status}
                        </span>
                      </div>
                      <p className="text-xs text-[#665B52] mt-1">
                        {detail.restaurant.name} · {detail.delivery.city}
                        {detail.groupBudgetLimit ? ` · Group cap ₹${detail.groupBudgetLimit}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {!isHost && detail.status !== 'PLACED' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleLeaveGroup()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E5DDD0] hover:bg-[#FAF7F2] text-xs font-medium text-[#665B52]"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          <span>Leave</span>
                        </button>
                      )}
                      {isHost && isEditable && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleCloseGroup()}
                          className="px-3 py-1.5 rounded-lg border border-[#E5DDD0] hover:bg-[#FFF3ED] hover:border-[#F4C4AE] text-xs font-medium text-[#9C3409]"
                        >
                          Close group
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Prominent Shared Preparation Disclaimer */}
                  <div className="rounded-xl bg-[#FFF8F3] border border-[#F4C4AE] px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-[#7D2B08]">
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[#E05314]" />
                    <span>{detail.sharedPrepDisclaimer}</span>
                  </div>

                  {/* Host Invite Management */}
                  {isHost && isEditable && (
                    <div className="rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#1F1A17]">
                          Invitation link ({detail.invite.usable ? 'Active' : detail.invite.reason ?? 'Inactive'})
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleToggleInvite()}
                            className="px-2.5 py-1 rounded-lg bg-white border border-[#D8CEBE] text-[11px] font-medium text-[#1F1A17] hover:bg-[#F2ECE3]"
                          >
                            {detail.invite.enabled ? 'Pause' : 'Resume'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRotateInvite()}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#D8CEBE] text-[11px] font-medium text-[#1F1A17] hover:bg-[#F2ECE3]"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>Rotate</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRevokeInvite()}
                            className="px-2.5 py-1 rounded-lg bg-white border border-[#F4C4AE] text-[11px] font-medium text-[#9C3409] hover:bg-[#FFF3ED]"
                          >
                            Revoke
                          </button>
                        </div>
                      </div>
                      {freshInviteUrl ? (
                        <div className="flex items-center gap-2">
                          <input
                            readOnly
                            value={freshInviteUrl}
                            className="flex-1 min-w-0 rounded-lg border border-[#D8CEBE] bg-white px-2.5 py-1.5 text-[11px] text-[#1F1A17] font-mono"
                          />
                          <button
                            type="button"
                            onClick={() => void handleCopyInvite()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#E05314] text-white text-[11px] font-medium shrink-0"
                          >
                            {copiedInvite ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{copiedInvite ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                      ) : (
                        <p className="text-[11px] text-[#665B52]">
                          Click Rotate to generate a fresh shareable link (links are stored hashed
                          server-side and never shown again after leaving).
                        </p>
                      )}
                    </div>
                  )}

                  {detail.placedOrder && (
                    <div className="rounded-xl bg-[#F0FBF4] border border-[#B7E4C7] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[#1B5E36]">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="w-4 h-4 shrink-0" />
                        <span>
                          Placed as <strong>{detail.placedOrder.orderNumber}</strong> · ₹
                          {detail.placedOrder.total} · {detail.placedOrder.status}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onGroupOrderPlaced(detail.placedOrder!.id)}
                        className="underline font-medium"
                      >
                        Track order
                      </button>
                    </div>
                  )}
                </div>

                {/* Participants & Individual Shares */}
                <div className="rounded-2xl bg-white border border-[#E5DDD0] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-base font-semibold text-[#1F1A17]">
                      Participants &amp; cost shares
                    </h3>
                    {isEditable && (
                      <form
                        onSubmit={(e) => void handleSaveMyBudget(e)}
                        className="flex items-center gap-2 text-xs"
                      >
                        <input
                          type="number"
                          min={50}
                          max={100000}
                          value={myBudgetInput}
                          onChange={(e) => setMyBudgetInput(e.target.value)}
                          placeholder="My max ₹"
                          className="w-24 rounded-lg border border-[#D8CEBE] bg-[#FAF7F2] px-2.5 py-1 text-xs text-[#1F1A17]"
                        />
                        <button
                          type="submit"
                          disabled={busy}
                          className="px-2.5 py-1 rounded-lg bg-[#FAF7F2] border border-[#D8CEBE] hover:bg-[#F2ECE3] text-[11px] font-medium"
                        >
                          Save cap
                        </button>
                      </form>
                    )}
                  </div>

                  <div className="space-y-3">
                    {detail.members.map((m) => (
                      <div
                        key={m.id}
                        className="rounded-xl border border-[#E5DDD0] bg-[#FAF7F2]/60 p-3.5 space-y-2.5"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-[#1F1A17]">
                              {m.displayName}
                              {m.isSelf ? ' (you)' : ''}
                            </span>
                            <span className="text-[11px] text-[#8C8076]">
                              {m.role === 'HOST' ? 'Host' : 'Participant'}
                            </span>
                          </div>
                          <span className="text-xs font-semibold text-[#1F1A17] tabular-nums">
                            ₹{m.totalShare}{' '}
                            <span className="font-normal text-[#8C8076]">
                              (items ₹{m.subtotal} · fee ₹{m.deliveryFeeShare} · tax ₹{m.taxShare})
                            </span>
                          </span>
                        </div>

                        {m.isSelf && m.selfViolationMessages.length > 0 && (
                          <div className="rounded-lg bg-[#FFF3ED] border border-[#F4C4AE] px-3 py-2 text-xs text-[#9C3409] space-y-1">
                            {m.selfViolationMessages.map((msg, idx) => (
                              <p key={idx}>{msg}</p>
                            ))}
                          </div>
                        )}
                        {!m.isSelf && m.hostSafeNotice && (
                          <p className="text-[11px] text-[#9C3409]">{m.hostSafeNotice}</p>
                        )}

                        {m.items.length === 0 ? (
                          <p className="text-xs text-[#8C8076]">No items selected yet.</p>
                        ) : (
                          <ul className="space-y-1.5">
                            {m.items.map((item) => (
                              <li
                                key={item.id}
                                className="flex items-center justify-between gap-2 text-xs"
                              >
                                <span className="text-[#1F1A17] truncate">
                                  {item.dishName} × {item.quantity}
                                </span>
                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="tabular-nums text-[#665B52]">
                                    ₹{item.lineTotal}
                                  </span>
                                  {m.isSelf && isEditable && (
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handleUpdateMyItem(item.id, item.quantity - 1)}
                                        aria-label={`Decrease ${item.dishName}`}
                                        className="p-1 rounded bg-white border border-[#D8CEBE] hover:bg-[#F2ECE3]"
                                      >
                                        <Minus className="w-3 h-3" />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handleUpdateMyItem(item.id, item.quantity + 1)}
                                        aria-label={`Increase ${item.dishName}`}
                                        className="p-1 rounded bg-white border border-[#D8CEBE] hover:bg-[#F2ECE3]"
                                      >
                                        <Plus className="w-3 h-3" />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handleUpdateMyItem(item.id, 0)}
                                        aria-label={`Remove ${item.dishName}`}
                                        className="p-1 rounded bg-white border border-[#F4C4AE] text-[#9C3409] hover:bg-[#FFF3ED]"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Add Your Items from Group Restaurant */}
                {isEditable && (
                  <div className="rounded-2xl bg-white border border-[#E5DDD0] p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-display text-base font-semibold text-[#1F1A17]">
                        Add your dishes ({detail.restaurant.name})
                      </h3>
                      <input
                        value={menuFilter}
                        onChange={(e) => setMenuFilter(e.target.value)}
                        placeholder="Search menu..."
                        className="rounded-xl border border-[#D8CEBE] bg-[#FAF7F2] px-3 py-1.5 text-xs text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#E05314]"
                      />
                    </div>
                    <p className="text-[11px] text-[#8C8076]">
                      Menu items are filtered against your own saved diet and allergens. Other
                      members cannot see your medical preferences.
                    </p>
                    {menuLoading ? (
                      <p className="text-xs text-[#665B52]">Loading menu...</p>
                    ) : filteredDishes.length === 0 ? (
                      <p className="text-xs text-[#665B52]">
                        No matching dishes available for your profile at this restaurant.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {filteredDishes.map((dish) => (
                          <div
                            key={dish.id}
                            className="rounded-xl border border-[#E5DDD0] px-3.5 py-2.5 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[#1F1A17] truncate">
                                {dish.name}
                              </p>
                              <p className="text-[11px] text-[#665B52] tabular-nums">
                                ₹{dish.price} · {dish.dietaryType}
                                {dish.jainCompatible ? ' · Jain' : ''}
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleAddMyDish(dish)}
                              className="px-2.5 py-1.5 rounded-lg bg-[#E05314] hover:bg-[#C5440C] text-white text-[11px] font-medium shrink-0"
                            >
                              Add
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Combined Cart & Host Checkout */}
                <div className="rounded-2xl bg-white border border-[#E5DDD0] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-base font-semibold text-[#1F1A17] flex items-center gap-2">
                      <ShoppingBag className="w-4 h-4 text-[#E05314]" />
                      <span>Combined cart summary</span>
                    </h3>
                    <span className="text-base font-bold text-[#1F1A17] tabular-nums">
                      ₹{detail.pricing.total}
                    </span>
                  </div>
                  <div className="text-xs text-[#665B52] space-y-1 tabular-nums">
                    <div className="flex justify-between">
                      <span>Subtotal</span>
                      <span>₹{detail.pricing.subtotal}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Delivery fee (split evenly)</span>
                      <span>₹{detail.pricing.deliveryFee}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Taxes (split proportionally)</span>
                      <span>₹{detail.pricing.taxes}</span>
                    </div>
                  </div>

                  {detail.blockingIssues.length > 0 && isEditable && (
                    <div className="rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] p-3 text-xs text-[#9C3409] space-y-1">
                      {detail.blockingIssues.map((issue, idx) => (
                        <p key={idx}>{issue.message}</p>
                      ))}
                    </div>
                  )}

                  {isHost && isEditable && !preview && (
                    <button
                      type="button"
                      disabled={busy || !detail.readyForCheckout}
                      onClick={() => void handlePreviewCheckout()}
                      className="w-full py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] disabled:opacity-50 text-white text-sm font-medium transition-colors"
                    >
                      Preview group order quote
                    </button>
                  )}

                  {!isHost && isEditable && (
                    <p className="text-xs text-[#8C8076]">
                      Only the host can review and place the final group order.
                    </p>
                  )}

                  {/* Explicit Host Confirmation Box */}
                  {isHost && preview && (
                    <div className="rounded-xl border-2 border-[#E05314] bg-[#FFFBF8] p-4 space-y-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[#1F1A17]">
                          Confirm final group order
                        </span>
                        <span className="inline-flex items-center gap-1 text-[#C5440C]">
                          <Clock className="w-3.5 h-3.5" />
                          <span>
                            Expires{' '}
                            {new Date(preview.expiresAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </span>
                      </div>
                      <p className="text-xs text-[#665B52] tabular-nums">
                        Payable total: <strong className="text-[#1F1A17]">₹{preview.pricing.total}</strong>{' '}
                        · Estimated delivery {preview.eta.totalEtaMinutes} min
                      </p>
                      {preview.requiresHighValueAck && (
                        <label className="flex items-start gap-2 rounded-lg bg-[#FFF3ED] border border-[#F4C4AE] p-2.5 text-xs text-[#9C3409] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={highValueChecked}
                            onChange={(e) => setHighValueChecked(e.target.checked)}
                            className="mt-0.5 accent-[#E05314]"
                          />
                          <span>
                            I explicitly acknowledge this high-value group order exceeds ₹
                            {preview.highValueThreshold} (total ₹{preview.pricing.total}).
                          </span>
                        </label>
                      )}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy || (preview.requiresHighValueAck && !highValueChecked)}
                          onClick={() => void handlePlaceOrder()}
                          className="flex-1 py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] disabled:opacity-50 text-white text-sm font-medium"
                        >
                          Confirm &amp; place order (₹{preview.pricing.total})
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setPreview(null)}
                          className="px-4 py-2.5 rounded-xl border border-[#D8CEBE] bg-white text-xs font-medium text-[#665B52]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
