import { useState, useMemo } from 'react';
import {
  Ban,
  Hand,
  Users,
  User as UserIcon,
  UserPlus,
  Check,
  Pause,
  Play,
  Trash2,
  Plus,
  RefreshCw,
  Dices,
} from 'lucide-react';
import type {
  BrandChatConfig,
  BrandMemberRule,
  ChatCareGroup,
  RotationStyle,
  User,
} from '../../types';
import { avatarUrl } from '../tasks/taskUtils';

interface BrandRotationPanelProps {
  brandSlug: string;
  brandLabel: string;
  brandColor: string;
  brandConfig: BrandChatConfig;
  onChangeBrandConfig: (updater: (prev: BrandChatConfig) => BrandChatConfig) => void;
  staffWithChatAccess: User[];
  brandGroups: ChatCareGroup[];
  activeCounts: Record<string, number>;
  epochCounts: Record<string, number>;
  activeGroupCounts: Record<string, number>;
  epochGroupCounts: Record<string, number>;
  onResetEpoch: () => void;
  onOpenRedistribute: () => void;
  onAddGroupForBrand: (name: string, agentIds: string[]) => Promise<void>;
  onUpdateGroupMembers: (groupId: string, agentIds: string[]) => Promise<void>;
  userBrandMap?: Record<string, Array<{ slug: string; label: string; bg: string }>>;
  saving: boolean;
}

const ROTATION_STYLES: Array<{ key: RotationStyle; label: string }> = [
  { key: 'ratio_number', label: 'สัดส่วนเลข (5 : 3 : 2)' },
  { key: 'percentage', label: 'เปอร์เซ็นต์ (%)' },
  { key: 'queue_quota', label: 'เรียงคิว + จำนวน/รอบ' },
];

export default function BrandRotationPanel({
  brandLabel,
  brandConfig,
  onChangeBrandConfig,
  staffWithChatAccess,
  brandGroups,
  activeCounts,
  epochCounts,
  activeGroupCounts,
  epochGroupCounts,
  onResetEpoch,
  onOpenRedistribute,
  onAddGroupForBrand,
  onUpdateGroupMembers,
  userBrandMap,
  saving,
}: BrandRotationPanelProps) {
  const [bottomTab, setBottomTab] = useState<'members' | 'ratio'>('members');
  const [selectedGroupId, setSelectedGroupId] = useState<string>(brandGroups[0]?.id || '');
  const [showAddStaffModal, setShowAddStaffModal] = useState(false);
  const [showAddGroupModal, setShowAddGroupModal] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupAgentIds, setNewGroupAgentIds] = useState<string[]>([]);
  const [groupMemberSearch, setGroupMemberSearch] = useState('');

  const isGroupMode = brandConfig.routing_target_mode === 'groups';

  const brandAgentEntries = useMemo(() => {
    return Object.entries(brandConfig.agent_configs || {})
      .map(([uid, rule]) => ({
        user: staffWithChatAccess.find((u) => u.id === uid),
        id: uid,
        rule,
      }))
      .filter((item): item is { user: User; id: string; rule: BrandMemberRule } => Boolean(item.user));
  }, [brandConfig.agent_configs, staffWithChatAccess]);

  const notInBrandStaff = useMemo(() => {
    const inSet = new Set(Object.keys(brandConfig.agent_configs || {}));
    return staffWithChatAccess.filter((u) => !inSet.has(u.id));
  }, [brandConfig.agent_configs, staffWithChatAccess]);

  const activeGroup = useMemo(() => {
    return brandGroups.find((g) => g.id === selectedGroupId) || brandGroups[0] || null;
  }, [brandGroups, selectedGroupId]);

  const updateAgentRule = (userId: string, patch: Partial<BrandMemberRule>) => {
    onChangeBrandConfig((prev) => {
      const current = prev.agent_configs[userId] || {
        weight: 1,
        pct: 0,
        order: Object.keys(prev.agent_configs).length + 1,
        quota_per_round: 1,
        max_active_chats: 0,
        is_paused: false,
      };
      return {
        ...prev,
        agent_configs: {
          ...prev.agent_configs,
          [userId]: { ...current, ...patch },
        },
      };
    });
  };

  const updateGroupRule = (groupId: string, patch: Partial<BrandMemberRule>) => {
    onChangeBrandConfig((prev) => {
      const current = prev.group_configs[groupId] || {
        weight: 1,
        pct: 0,
        order: Object.keys(prev.group_configs).length + 1,
        quota_per_round: 1,
        max_active_chats: 0,
        is_paused: false,
      };
      return {
        ...prev,
        group_configs: {
          ...prev.group_configs,
          [groupId]: { ...current, ...patch },
        },
      };
    });
  };

  const removeAgentFromBrand = (userId: string) => {
    onChangeBrandConfig((prev) => {
      const next = { ...prev.agent_configs };
      delete next[userId];
      return { ...prev, agent_configs: next };
    });
  };

  const addAgentToBrand = (userId: string) => {
    updateAgentRule(userId, {
      weight: 1,
      pct: 0,
      order: brandAgentEntries.length + 1,
      quota_per_round: 1,
      max_active_chats: 0,
      is_paused: false,
    });
  };

  const activeAgentIds = brandAgentEntries.filter((e) => !e.rule.is_paused).map((e) => e.id);
  const totalAgentWeight = activeAgentIds.reduce(
    (sum, id) => sum + Math.max(1, brandConfig.agent_configs[id]?.weight ?? 1),
    0
  );
  const totalAgentPct = activeAgentIds.reduce(
    (sum, id) => sum + Math.max(0, brandConfig.agent_configs[id]?.pct ?? 0),
    0
  );

  const activeGroupIds = brandGroups
    .filter((g) => !(brandConfig.group_configs[g.id]?.is_paused ?? false))
    .map((g) => g.id);
  const totalGroupWeight = activeGroupIds.reduce(
    (sum, id) => sum + Math.max(1, brandConfig.group_configs[id]?.weight ?? 1),
    0
  );
  const totalGroupPct = activeGroupIds.reduce(
    (sum, id) => sum + Math.max(0, brandConfig.group_configs[id]?.pct ?? 0),
    0
  );

  const handleEqualizeNumbers = () => {
    if (isGroupMode) {
      onChangeBrandConfig((prev) => {
        const next = { ...prev.group_configs };
        const activeIds = brandGroups.filter((g) => !next[g.id]?.is_paused).map((g) => g.id);
        const equalPct = activeIds.length > 0 ? Math.round((100 / activeIds.length) * 10) / 10 : 0;
        brandGroups.forEach((g, idx) => {
          const cur = next[g.id] || { weight: 1, max_active_chats: 0, is_paused: false };
          next[g.id] = {
            ...cur,
            weight: 1,
            pct: cur.is_paused ? 0 : equalPct,
            order: idx + 1,
            quota_per_round: 1,
          };
        });
        return { ...prev, group_configs: next };
      });
    } else {
      onChangeBrandConfig((prev) => {
        const next = { ...prev.agent_configs };
        const ids = Object.keys(next);
        const activeIds = ids.filter((id) => !next[id]?.is_paused);
        const equalPct = activeIds.length > 0 ? Math.round((100 / activeIds.length) * 10) / 10 : 0;
        ids.forEach((id, idx) => {
          next[id] = {
            ...next[id],
            weight: 1,
            pct: next[id].is_paused ? 0 : equalPct,
            order: idx + 1,
            quota_per_round: 1,
          };
        });
        return { ...prev, agent_configs: next };
      });
    }
  };

  const renderModeTile = (
    key: 'off' | 'manual' | 'groups' | 'agents',
    title: string,
    Icon: typeof Ban,
    isActive: boolean,
    onClick: () => void
  ) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      className={`flex items-center justify-between px-3.5 py-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
        isActive
          ? 'bg-sky-50/90 border-sky-200 text-sky-800 dark:bg-sky-950/40 dark:border-sky-800 dark:text-sky-200'
          : 'bg-slate-100/70 border-slate-200/80 text-slate-700 hover:bg-slate-100 dark:bg-zinc-800/60 dark:border-zinc-700/70 dark:text-zinc-300'
      }`}
    >
      <span className="flex items-center gap-2.5 text-xs font-medium">
        <Icon size={15} className={isActive ? 'text-sky-600 dark:text-sky-400' : 'text-slate-400'} />
        <span>{title}</span>
      </span>
      {isActive && <Check size={14} className="text-sky-600 dark:text-sky-400 shrink-0" />}
    </button>
  );

  return (
    <div className="space-y-4">
      {/* Card 1: Chat Rotation Mode (Clean Pancake 2x2) */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg p-4 space-y-3">
        <div>
          <div className="text-[13px] font-semibold text-slate-800 dark:text-zinc-100">
            การตั้งค่าโหมดการหมุนรอบแชท
          </div>
          <div className="text-xs text-slate-400">
            เลือกโหมดการหมุนรอบสนทนาสำหรับพนักงานในแบรนด์นี้
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {renderModeTile(
            'off',
            'ปิดระบบหมุนรอบแชท',
            Ban,
            !brandConfig.auto_routing_enabled,
            () => onChangeBrandConfig((prev) => ({ ...prev, auto_routing_enabled: false }))
          )}
          {renderModeTile(
            'manual',
            'กำหนดการมอบหมายแชทด้วยตัวเอง',
            Hand,
            brandConfig.auto_routing_enabled && brandConfig.routing_target_mode === 'manual',
            () =>
              onChangeBrandConfig((prev) => ({
                ...prev,
                auto_routing_enabled: true,
                routing_target_mode: 'manual',
              }))
          )}
          {renderModeTile(
            'groups',
            'กำหนดการมอบหมายแบ่งตามกลุ่ม',
            Users,
            brandConfig.auto_routing_enabled && brandConfig.routing_target_mode === 'groups',
            () =>
              onChangeBrandConfig((prev) => ({
                ...prev,
                auto_routing_enabled: true,
                routing_target_mode: 'groups',
              }))
          )}
          {renderModeTile(
            'agents',
            'กำหนดตามผู้ใช้งาน (พนักงาน)',
            UserIcon,
            brandConfig.auto_routing_enabled && brandConfig.routing_target_mode === 'agents',
            () =>
              onChangeBrandConfig((prev) => ({
                ...prev,
                auto_routing_enabled: true,
                routing_target_mode: 'agents',
              }))
          )}
        </div>
      </div>

      {/* Card 2: Users / Groups & Numeric Ratios */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg overflow-hidden">
        <div className="px-4 pt-3.5 pb-2">
          <div className="text-[13px] font-semibold text-slate-800 dark:text-zinc-100">
            รายชื่อผู้ใช้งาน
          </div>
          <div className="text-xs text-slate-400">
            เลือกผู้ใช้งานหรือกลุ่มสำหรับกำหนดรอบแชทใน {brandLabel}
          </div>
        </div>

        {/* Clean underline tabs + action */}
        <div className="px-4 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => setBottomTab('members')}
              className={`py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                bottomTab === 'members'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-zinc-400'
              }`}
            >
              {isGroupMode ? `กลุ่มพนักงาน` : `พนักงานในแบรนด์ (${brandAgentEntries.length})`}
            </button>
            <button
              type="button"
              onClick={() => setBottomTab('ratio')}
              className={`py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                bottomTab === 'ratio'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-zinc-400'
              }`}
            >
              {isGroupMode ? 'อัตราส่วนของกลุ่ม' : 'อัตราส่วนของพนักงาน'}
            </button>
          </div>

          <div className="flex items-center gap-2 py-1.5">
            <button
              type="button"
              onClick={onResetEpoch}
              disabled={saving}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-zinc-700 text-[11px] font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw size={11} />
              <span>นับรอบใหม่</span>
            </button>
            <button
              type="button"
              onClick={onOpenRedistribute}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-zinc-700 text-[11px] font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-50 cursor-pointer"
            >
              <Dices size={11} />
              <span>โอนย้าย / สุ่ม</span>
            </button>

            {isGroupMode ? (
              <button
                type="button"
                onClick={() => {
                  setNewGroupName('');
                  setNewGroupAgentIds([]);
                  setShowAddGroupModal(true);
                }}
                className="inline-flex items-center gap-1 px-3 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer"
              >
                <Plus size={13} />
                <span>เพิ่มกลุ่ม</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowAddStaffModal(true)}
                className="inline-flex items-center gap-1 px-3 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer"
              >
                <UserPlus size={13} />
                <span>เพิ่มพนักงาน</span>
              </button>
            )}
          </div>
        </div>

        {/* Tab 1: Groups or Staff */}
        {bottomTab === 'members' && isGroupMode && (
          <div className="grid grid-cols-1 md:grid-cols-12 min-h-[260px]">
            <div className="md:col-span-5 border-b md:border-b-0 md:border-r border-slate-200 dark:border-zinc-800">
              <div className="px-4 py-2 text-xs font-medium text-slate-400 border-b border-slate-100 dark:border-zinc-800">
                กลุ่ม
              </div>
              {brandGroups.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  ยังไม่มีกลุ่มใน {brandLabel}
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-zinc-800">
                  {brandGroups.map((g) => {
                    const selected = activeGroup?.id === g.id;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setSelectedGroupId(g.id)}
                        className={`w-full px-4 py-2.5 flex items-center justify-between text-left text-xs font-medium cursor-pointer ${
                          selected
                            ? 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300'
                            : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-50'
                        }`}
                      >
                        <span className="truncate">{g.name}</span>
                        {selected && <Check size={14} className="text-sky-600 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="md:col-span-7">
              <div className="px-4 py-2 text-xs font-medium text-slate-400 border-b border-slate-100 dark:border-zinc-800">
                ผู้ใช้ {activeGroup ? `(${activeGroup.name})` : ''}
              </div>
              {!activeGroup ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  เลือกกลุ่มทางซ้ายเพื่อจัดการสมาชิก
                </div>
              ) : (
                <div className="p-3 space-y-2">
                  <input
                    type="text"
                    value={groupMemberSearch}
                    onChange={(e) => setGroupMemberSearch(e.target.value)}
                    placeholder="ค้นหาพนักงาน..."
                    className="w-full px-3 py-1.5 rounded border border-slate-200 dark:border-zinc-700 text-xs focus:outline-none focus:border-blue-500"
                  />
                  <div className="divide-y divide-slate-100 dark:divide-zinc-800 max-h-60 overflow-y-auto">
                    {staffWithChatAccess
                      .filter((u) => {
                        const q = groupMemberSearch.toLowerCase().trim();
                        if (!q) return true;
                        return `${u.first_name} ${u.nickname || ''} ${u.email || ''}`.toLowerCase().includes(q);
                      })
                      .map((u) => {
                        const inGroup = (activeGroup.agent_ids || []).includes(u.id);
                        return (
                          <div key={u.id} className="py-2 px-2 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              {avatarUrl(u.avatar_url) ? (
                                <img
                                  src={avatarUrl(u.avatar_url)!}
                                  alt=""
                                  className="w-7 h-7 rounded-full object-cover shrink-0"
                                />
                              ) : (
                                <div className="w-7 h-7 rounded-full bg-slate-200 text-slate-700 text-[11px] font-semibold flex items-center justify-center shrink-0">
                                  {(u.nickname || u.first_name || 'U').charAt(0).toUpperCase()}
                                </div>
                              )}
                              <span className="text-xs font-medium text-slate-800 dark:text-zinc-100 truncate">
                                {u.first_name} {u.nickname ? `(${u.nickname})` : ''}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                const cur = activeGroup.agent_ids || [];
                                const next = inGroup ? cur.filter((id) => id !== u.id) : [...cur, u.id];
                                void onUpdateGroupMembers(activeGroup.id, next);
                              }}
                              className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                                inGroup
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-slate-100 text-slate-600 hover:bg-blue-50 hover:text-blue-600'
                              }`}
                            >
                              {inGroup ? 'อยู่ในกลุ่ม' : '+ เพิ่ม'}
                            </button>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {bottomTab === 'members' && !isGroupMode && (
          <div className="divide-y divide-slate-100 dark:divide-zinc-800">
            {brandAgentEntries.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                ยังไม่มีพนักงานในแบรนด์ {brandLabel} — กด &quot;+ เพิ่มพนักงาน&quot; ด้านบน
              </div>
            ) : (
              brandAgentEntries.map(({ user: u, id, rule }) => (
                <div key={id} className="px-4 py-2.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {avatarUrl(u.avatar_url) ? (
                      <img
                        src={avatarUrl(u.avatar_url)!}
                        alt=""
                        className="w-8 h-8 rounded-full object-cover shrink-0"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 text-xs font-semibold flex items-center justify-center shrink-0">
                        {(u.nickname || u.first_name || 'U').charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-800 dark:text-zinc-100 truncate">
                        {u.first_name} {u.nickname ? `(${u.nickname})` : ''}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        ถือ {activeCounts[id] || 0} แชท · รอบนี้ {epochCounts[id] || 0}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => updateAgentRule(id, { is_paused: !rule.is_paused })}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                        rule.is_paused
                          ? 'bg-amber-50 text-amber-700 border border-amber-200'
                          : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      }`}
                    >
                      {rule.is_paused ? <Play size={11} /> : <Pause size={11} />}
                      <span>{rule.is_paused ? 'พัก' : 'พร้อมรับ'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => removeAgentFromBrand(id)}
                      className="p-1.5 rounded text-slate-400 hover:text-rose-600 cursor-pointer"
                      title={`นำ ${u.nickname || u.first_name} ออกจาก ${brandLabel}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Tab 2: Numeric Ratio / % / Queue Order */}
        {bottomTab === 'ratio' && (
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap pb-2.5 border-b border-slate-100 dark:border-zinc-800">
              <div className="flex items-center gap-1.5 flex-wrap">
                {ROTATION_STYLES.map((st) => {
                  const active = (brandConfig.rotation_style || 'ratio_number') === st.key;
                  return (
                    <button
                      key={st.key}
                      type="button"
                      onClick={() =>
                        onChangeBrandConfig((prev) => ({ ...prev, rotation_style: st.key }))
                      }
                      className={`px-2.5 py-1 rounded text-xs font-medium border cursor-pointer transition-colors ${
                        active
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-300 border-slate-200 dark:border-zinc-700 hover:bg-slate-50'
                      }`}
                    >
                      {st.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2">
                {brandConfig.rotation_style === 'percentage' && (
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                      Math.round(isGroupMode ? totalGroupPct : totalAgentPct) === 100
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-amber-50 text-amber-700 border border-amber-200'
                    }`}
                  >
                    รวม {Math.round((isGroupMode ? totalGroupPct : totalAgentPct) * 10) / 10}%
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleEqualizeNumbers}
                  className="px-2.5 py-1 rounded border border-slate-200 dark:border-zinc-700 text-xs font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-50 cursor-pointer"
                >
                  ตั้งเท่ากัน 1:1
                </button>
              </div>
            </div>

            {isGroupMode ? (
              brandGroups.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  ยังไม่มีกลุ่มใน {brandLabel}
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-zinc-800">
                  {brandGroups.map((g, idx) => {
                    const rule = brandConfig.group_configs[g.id] || {
                      weight: 1,
                      pct: 0,
                      order: idx + 1,
                      quota_per_round: 1,
                      max_active_chats: 0,
                      is_paused: false,
                    };
                    const livePct = rule.is_paused
                      ? 0
                      : brandConfig.rotation_style === 'percentage'
                      ? rule.pct ?? 0
                      : totalGroupWeight > 0
                      ? Math.round((Math.max(1, rule.weight) / totalGroupWeight) * 100)
                      : 0;

                    return (
                      <div key={g.id} className="py-2.5 flex items-center justify-between gap-3 flex-wrap">
                        <div>
                          <div className="text-xs font-semibold text-slate-800 dark:text-zinc-100">{g.name}</div>
                          <div className="text-[11px] text-slate-400">
                            ถือ {activeGroupCounts[g.id] || 0} แชท · รอบนี้ {epochGroupCounts[g.id] || 0}
                          </div>
                        </div>

                        <div className="flex items-center gap-2.5 flex-wrap">
                          {brandConfig.rotation_style === 'queue_quota' ? (
                            <>
                              <label className="flex items-center gap-1 text-xs text-slate-500">
                                <span>ลำดับ</span>
                                <input
                                  type="number"
                                  min={1}
                                  value={rule.order ?? idx + 1}
                                  onChange={(e) =>
                                    updateGroupRule(g.id, { order: Math.max(1, Number(e.target.value) || 1) })
                                  }
                                  className="w-14 px-2 py-1 rounded border border-slate-200 dark:border-zinc-700 text-xs font-medium text-center"
                                />
                              </label>
                              <label className="flex items-center gap-1 text-xs text-slate-500">
                                <span>แชท/รอบ</span>
                                <input
                                  type="number"
                                  min={1}
                                  value={rule.quota_per_round ?? 1}
                                  onChange={(e) =>
                                    updateGroupRule(g.id, {
                                      quota_per_round: Math.max(1, Number(e.target.value) || 1),
                                    })
                                  }
                                  className="w-14 px-2 py-1 rounded border border-slate-200 dark:border-zinc-700 text-xs font-medium text-center"
                                />
                              </label>
                            </>
                          ) : brandConfig.rotation_style === 'percentage' ? (
                            <label className="flex items-center gap-1 text-xs text-slate-500">
                              <input
                                type="number"
                                min={0}
                                max={100}
                                value={rule.pct ?? 0}
                                onChange={(e) =>
                                  updateGroupRule(g.id, {
                                    pct: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                                  })
                                }
                                className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-zinc-700 text-xs font-medium text-center"
                              />
                              <span>%</span>
                            </label>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <input
                                type="number"
                                min={1}
                                value={rule.weight ?? 1}
                                onChange={(e) =>
                                  updateGroupRule(g.id, { weight: Math.max(1, Number(e.target.value) || 1) })
                                }
                                className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-zinc-700 text-xs font-medium text-center"
                              />
                              <span className="text-xs font-medium text-blue-600 w-10 text-right">
                                ({livePct}%)
                              </span>
                            </div>
                          )}

                          <label className="flex items-center gap-1 text-xs text-slate-400">
                            <span>สูงสุด</span>
                            <input
                              type="number"
                              min={0}
                              placeholder="∞"
                              value={rule.max_active_chats || ''}
                              onChange={(e) =>
                                updateGroupRule(g.id, { max_active_chats: Math.max(0, Number(e.target.value) || 0) })
                              }
                              className="w-12 px-1.5 py-1 rounded border border-slate-200 dark:border-zinc-700 text-xs text-center"
                            />
                          </label>

                          <button
                            type="button"
                            onClick={() => updateGroupRule(g.id, { is_paused: !rule.is_paused })}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                              rule.is_paused
                                ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            }`}
                          >
                            {rule.is_paused ? <Play size={11} /> : <Pause size={11} />}
                            <span>{rule.is_paused ? 'พัก' : 'พร้อมรับ'}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : brandAgentEntries.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                ยังไม่มีพนักงานในแบรนด์ {brandLabel}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-zinc-800">
                {brandAgentEntries.map(({ user: u, id, rule }, idx) => {
                  const livePct = rule.is_paused
                    ? 0
                    : brandConfig.rotation_style === 'percentage'
                    ? rule.pct ?? 0
                    : totalAgentWeight > 0
                    ? Math.round((Math.max(1, rule.weight) / totalAgentWeight) * 100)
                    : 0;

                  return (
                    <div key={id} className="py-2.5 flex items-center justify-between gap-3 flex-wrap">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {avatarUrl(u.avatar_url) ? (
                          <img
                            src={avatarUrl(u.avatar_url)!}
                            alt=""
                            className="w-7 h-7 rounded-full object-cover shrink-0"
                          />
                        ) : (
                          <div className="w-7 h-7 rounded-full bg-slate-200 text-slate-700 text-[11px] font-semibold flex items-center justify-center shrink-0">
                            {(u.nickname || u.first_name || 'U').charAt(0).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-800 dark:text-zinc-100 truncate">
                            {u.first_name} {u.nickname ? `(${u.nickname})` : ''}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            ถือ {activeCounts[id] || 0} แชท · รอบนี้ {epochCounts[id] || 0}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5 flex-wrap">
                        {brandConfig.rotation_style === 'queue_quota' ? (
                          <>
                            <label className="flex items-center gap-1 text-xs text-slate-500">
                              <span>ลำดับ</span>
                              <input
                                type="number"
                                min={1}
                                value={rule.order ?? idx + 1}
                                onChange={(e) =>
                                  updateAgentRule(id, { order: Math.max(1, Number(e.target.value) || 1) })
                                }
                                className="w-14 px-2 py-1 rounded border border-slate-200 dark:border-zinc-700 text-xs font-medium text-center"
                              />
                            </label>
                            <label className="flex items-center gap-1 text-xs text-slate-500">
                              <span>แชท/รอบ</span>
                              <input
                                type="number"
                                min={1}
                                value={rule.quota_per_round ?? 1}
                                onChange={(e) =>
                                  updateAgentRule(id, {
                                    quota_per_round: Math.max(1, Number(e.target.value) || 1),
                                  })
                                }
                                className="w-14 px-2 py-1 rounded border border-slate-200 dark:border-zinc-700 text-xs font-medium text-center"
                              />
                            </label>
                          </>
                        ) : brandConfig.rotation_style === 'percentage' ? (
                          <label className="flex items-center gap-1 text-xs text-slate-500">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              value={rule.pct ?? 0}
                              onChange={(e) =>
                                updateAgentRule(id, {
                                  pct: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                                })
                              }
                              className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-zinc-700 text-xs font-medium text-center"
                            />
                            <span>%</span>
                          </label>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min={1}
                              value={rule.weight ?? 1}
                              onChange={(e) =>
                                updateAgentRule(id, { weight: Math.max(1, Number(e.target.value) || 1) })
                              }
                              className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-zinc-700 text-xs font-medium text-center"
                            />
                            <span className="text-xs font-medium text-blue-600 w-10 text-right">
                              ({livePct}%)
                            </span>
                          </div>
                        )}

                        <label className="flex items-center gap-1 text-xs text-slate-400">
                          <span>สูงสุด</span>
                          <input
                            type="number"
                            min={0}
                            placeholder="∞"
                            value={rule.max_active_chats || ''}
                            onChange={(e) =>
                              updateAgentRule(id, { max_active_chats: Math.max(0, Number(e.target.value) || 0) })
                            }
                            className="w-12 px-1.5 py-1 rounded border border-slate-200 dark:border-zinc-700 text-xs text-center"
                          />
                        </label>

                        <button
                          type="button"
                          onClick={() => updateAgentRule(id, { is_paused: !rule.is_paused })}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                            rule.is_paused
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          }`}
                        >
                          {rule.is_paused ? <Play size={11} /> : <Pause size={11} />}
                          <span>{rule.is_paused ? 'พัก' : 'พร้อมรับ'}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal: Add Staff to this Brand */}
      {showAddStaffModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddStaffModal(false);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-zinc-100">
                เพิ่มพนักงานเข้า {brandLabel}
              </h3>
              <button
                type="button"
                onClick={() => setShowAddStaffModal(false)}
                className="text-xs font-medium text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                ปิด
              </button>
            </div>
            <div className="p-3 max-h-80 overflow-y-auto space-y-1.5">
              {notInBrandStaff.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  พนักงานทุกคนอยู่ในแบรนด์นี้แล้ว
                </div>
              ) : (
                notInBrandStaff.map((u) => {
                  const managedBrands = userBrandMap?.[u.id] || [];
                  return (
                    <div
                      key={u.id}
                      className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-slate-100 dark:border-zinc-800 hover:bg-slate-50/70 dark:hover:bg-zinc-800/40"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {avatarUrl(u.avatar_url) ? (
                          <img
                            src={avatarUrl(u.avatar_url)!}
                            alt=""
                            className="w-8 h-8 rounded-full object-cover shrink-0 border border-slate-200 dark:border-zinc-700"
                          />
                        ) : (
                          <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-zinc-700 text-slate-600 dark:text-zinc-200 text-xs font-semibold flex items-center justify-center shrink-0">
                            {(u.nickname || u.first_name || '?').slice(0, 1).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-800 dark:text-zinc-100 truncate">
                            {u.first_name} {u.nickname ? `(${u.nickname})` : ''}
                          </div>
                          <div className="flex items-center gap-1 flex-wrap mt-0.5">
                            {managedBrands.length > 0 ? (
                              <>
                                <span className="text-[10.5px] text-slate-400">ดูแลอยู่:</span>
                                {managedBrands.map((mb) => (
                                  <span
                                    key={mb.slug}
                                    className="px-1.5 py-0.2 rounded text-[10px] font-medium text-white"
                                    style={{ background: mb.bg }}
                                  >
                                    {mb.label}
                                  </span>
                                ))}
                              </>
                            ) : (
                              <span className="text-[10.5px] text-slate-400">ยังไม่ได้ดูแลแบรนด์ไหน</span>
                            )}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => addAgentToBrand(u.id)}
                        className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-medium cursor-pointer shrink-0"
                      >
                        + เพิ่ม
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Create Group inside this Brand */}
      {showAddGroupModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddGroupModal(false);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-zinc-100">
                สร้างกลุ่มใหม่ใน {brandLabel}
              </h3>
              <button
                type="button"
                onClick={() => setShowAddGroupModal(false)}
                className="text-xs font-medium text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                ปิด
              </button>
            </div>
            <div className="p-4 space-y-3">
              <input
                type="text"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder="ชื่อกลุ่ม เช่น ทีมขาย A, หัวหน้า..."
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-zinc-700 text-xs focus:outline-none focus:border-blue-500"
              />
              <div className="max-h-56 overflow-y-auto space-y-1">
                {staffWithChatAccess.map((u) => {
                  const checked = newGroupAgentIds.includes(u.id);
                  return (
                    <label
                      key={u.id}
                      className="flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-slate-50 dark:hover:bg-zinc-800 text-xs cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setNewGroupAgentIds((prev) =>
                            prev.includes(u.id) ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                          )
                        }
                        className="accent-blue-600"
                      />
                      {avatarUrl(u.avatar_url) ? (
                        <img
                          src={avatarUrl(u.avatar_url)!}
                          alt=""
                          className="w-6 h-6 rounded-full object-cover shrink-0 border border-slate-200 dark:border-zinc-700"
                        />
                      ) : (
                        <div className="w-6 h-6 rounded-full bg-slate-200 dark:bg-zinc-700 text-slate-600 dark:text-zinc-200 text-[10px] font-bold flex items-center justify-center shrink-0">
                          {(u.nickname || u.first_name || '?').slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <span>
                        {u.first_name} {u.nickname ? `(${u.nickname})` : ''}
                      </span>
                    </label>
                  );
                })}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddGroupModal(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!newGroupName.trim()) return;
                    await onAddGroupForBrand(newGroupName.trim(), newGroupAgentIds);
                    setShowAddGroupModal(false);
                  }}
                  disabled={!newGroupName.trim()}
                  className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  สร้างกลุ่ม
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
