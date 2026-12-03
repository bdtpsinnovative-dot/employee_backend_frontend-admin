import { useState, useEffect, useMemo } from 'react';
import {
  X,
  ArrowUp,
  ArrowDown,
  Users,
  Dices,
  UserMinus,
  ListOrdered,
  Check,
  AlertTriangle,
  Loader2,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import {
  computeRedistributionPlan,
  executeRedistributionPlan,
  getConversationAgentIds,
  normalizeBrandSlug,
  type ChatBrandOption,
  type RedistributeTargetMode,
} from '../../services/chatRoutingService';
import type { ChatAccessUser, ChatConversation, ChatSystemConfig, User } from '../../types';

interface ChatRedistributeModalProps {
  isOpen: boolean;
  onClose: () => void;
  users: User[];
  staffWithChatAccess: User[];
  accessUsers: ChatAccessUser[];
  systemConfig: ChatSystemConfig;
  brandOptions: ChatBrandOption[];
  activeCounts: Record<string, number>;
  epochCounts: Record<string, number>;
  onCompleted: (summary: { updatedCount: number; assignedCount: number; unassignedCount: number }) => void;
}

const MODE_OPTIONS: Array<{
  key: RedistributeTargetMode;
  title: string;
  desc: string;
  icon: typeof UserMinus;
}> = [
  {
    key: 'unassign',
    title: 'ถอดออกเป็นแชทว่าง',
    desc: 'นำผู้ดูแลออกจากเคสที่เลือกไว้ เพื่อรอจ่ายงานใหม่ภายหลัง',
    icon: UserMinus,
  },
  {
    key: 'ratio',
    title: 'สุ่มตามสัดส่วน % & แบรนด์',
    desc: 'กระจายเฉพาะเคสที่เลือกให้คนที่ "พร้อมรับ" ตาม % และแบรนด์ที่ตั้งค่าไว้',
    icon: Dices,
  },
  {
    key: 'ordered',
    title: 'เรียงคนวนแจกตามคิว',
    desc: 'เลือกคนรับและจัดลำดับคิว 1, 2, 3... เพื่อวนแจกทีละเคสตามลำดับ',
    icon: ListOrdered,
  },
];

export default function ChatRedistributeModal({
  isOpen,
  onClose,
  users,
  staffWithChatAccess,
  accessUsers,
  systemConfig,
  brandOptions,
  activeCounts,
  epochCounts,
  onCompleted,
}: ChatRedistributeModalProps) {
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [activeConvs, setActiveConvs] = useState<ChatConversation[]>([]);

  // Step 1: Source filter
  const [brandFilter, setBrandFilter] = useState<string>('all');
  const [selectedSources, setSelectedSources] = useState<string[]>([]);

  // Step 2: Target mode & ordered queue
  const [mode, setMode] = useState<RedistributeTargetMode>('ratio');
  const [orderedTargetIds, setOrderedTargetIds] = useState<string[]>([]);
  const [respectBrandLock, setRespectBrandLock] = useState<boolean>(true);

  useEffect(() => {
    if (!isOpen) return;

    // Reset selection every time modal opens so accidental clicks never happen
    setBrandFilter('all');
    setSelectedSources([]);
    setMode('ratio');
    setRespectBrandLock(true);

    const readyStaffIds = staffWithChatAccess
      .filter((u) => !systemConfig.agent_weights?.[u.id]?.is_paused)
      .map((u) => u.id);
    setOrderedTargetIds(readyStaffIds);

    let cancelled = false;
    async function loadActiveConversations() {
      try {
        setLoading(true);
        const { data, error } = await supabase
          .from('chat_conversations')
          .select('id,platform,platform_user_id,brand,customer_name,status,assigned_to,assigned_name,metadata,created_at,updated_at,unread_count')
          .neq('status', 'resolved')
          .order('created_at', { ascending: true });

        if (!cancelled && !error && data) {
          setActiveConvs(data as ChatConversation[]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadActiveConversations();
    return () => {
      cancelled = true;
    };
  }, [isOpen, staffWithChatAccess, systemConfig.agent_weights]);

  // Count active chats per owner (respecting selected brand filter)
  const sourceCounts = useMemo(() => {
    const counts: Record<string, number> = { __unassigned__: 0 };
    const normBrand = brandFilter === 'all' ? 'all' : normalizeBrandSlug(brandFilter);

    activeConvs.forEach((conv) => {
      if (normBrand !== 'all' && normalizeBrandSlug(conv.brand) !== normBrand) return;
      const ids = getConversationAgentIds(conv);
      if (ids.length === 0) {
        counts.__unassigned__ = (counts.__unassigned__ || 0) + 1;
      } else {
        ids.forEach((id) => {
          counts[id] = (counts[id] || 0) + 1;
        });
      }
    });
    return counts;
  }, [activeConvs, brandFilter]);

  const ownerList = useMemo(() => {
    const knownMap = new Map<string, User>();
    users.forEach((u) => knownMap.set(u.id, u));

    const idsWithChats = Object.keys(sourceCounts).filter((k) => k !== '__unassigned__' && sourceCounts[k] > 0);
    return idsWithChats
      .map((id) => {
        const u = knownMap.get(id);
        return {
          id,
          label: u ? `${u.first_name}${u.nickname ? ` (${u.nickname})` : ''}` : `รหัส ${id.slice(0, 6)}`,
          count: sourceCounts[id] || 0,
        };
      })
      .sort((a, b) => b.count - a.count);
  }, [users, sourceCounts]);

  const plan = useMemo(
    () =>
      computeRedistributionPlan({
        conversations: activeConvs,
        selectedSources,
        brandFilter,
        mode,
        orderedTargetIds,
        respectBrandLock,
        users,
        accessUsers,
        systemConfig,
        initialActiveCounts: activeCounts,
        initialEpochCounts: epochCounts,
      }),
    [
      activeConvs,
      selectedSources,
      brandFilter,
      mode,
      orderedTargetIds,
      respectBrandLock,
      users,
      accessUsers,
      systemConfig,
      activeCounts,
      epochCounts,
    ]
  );

  if (!isOpen) return null;

  const toggleSource = (key: string) => {
    setSelectedSources((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const selectAllSources = () => {
    const keys = ownerList.map((o) => o.id);
    if ((sourceCounts.__unassigned__ || 0) > 0) keys.unshift('__unassigned__');
    setSelectedSources(keys);
  };

  const toggleOrderedTarget = (userId: string) => {
    setOrderedTargetIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  const moveOrderedTarget = (userId: string, dir: -1 | 1) => {
    setOrderedTargetIds((prev) => {
      const idx = prev.indexOf(userId);
      if (idx === -1) return prev;
      const nextIdx = idx + dir;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
      return copy;
    });
  };

  const handleConfirm = async () => {
    if (plan.items.length === 0 || executing) return;
    try {
      setExecuting(true);
      const updatedCount = await executeRedistributionPlan(plan.items);
      onCompleted({
        updatedCount,
        assignedCount: plan.assignedCount,
        unassignedCount: plan.unassignedCount,
      });
      onClose();
    } catch (err) {
      console.error('executeRedistributionPlan error:', err);
      alert('เกิดข้อผิดพลาดระหว่างโอนย้ายแชท กรุณาลองใหม่อีกครั้ง');
    } finally {
      setExecuting(false);
    }
  };

  const orderedUsers = orderedTargetIds
    .map((id) => staffWithChatAccess.find((u) => u.id === id))
    .filter((u): u is User => Boolean(u));
  const unselectedOrderedUsers = staffWithChatAccess.filter((u) => !orderedTargetIds.includes(u.id));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 flex items-center justify-center">
              <Users size={18} />
            </div>
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-zinc-100">
                จัดการ / โอนย้าย &amp; สุ่มจ่ายแชทแบบเลือกเฉพาะกลุ่ม
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                เลือกเฉพาะผู้ดูแลต้นทางที่ต้องการย้ายหรือถอดออก — เซลส์คนอื่นที่ไม่ได้เลือกจะไม่ได้รับผลกระทบ
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={executing}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-500 text-xs">
              <Loader2 size={22} className="animate-spin text-blue-600" />
              <span>กำลังโหลดรายการแชทที่เปิดอยู่...</span>
            </div>
          ) : (
            <>
              {/* Step 1: Source Selection */}
              <div className="space-y-3 rounded-xl border border-slate-200 dark:border-zinc-800 p-4 bg-slate-50/50 dark:bg-zinc-950/30">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <span className="text-xs font-black text-slate-800 dark:text-zinc-100">
                    1. เลือกต้นทางที่จะดึงเคส (เฉพาะแชทที่เปิดอยู่ {activeConvs.length} เคส)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={selectAllSources}
                      className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
                    >
                      เลือกทั้งหมด
                    </button>
                    <span className="text-slate-300">|</span>
                    <button
                      type="button"
                      onClick={() => setSelectedSources([])}
                      className="text-[11px] font-bold text-slate-500 hover:underline cursor-pointer"
                    >
                      ล้างที่เลือก
                    </button>
                  </div>
                </div>

                {/* Brand Filter */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] font-bold text-slate-500 mr-1">กรองแบรนด์:</span>
                  <button
                    type="button"
                    onClick={() => setBrandFilter('all')}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-bold border cursor-pointer transition-all ${
                      brandFilter === 'all'
                        ? 'bg-slate-900 text-white border-slate-900 dark:bg-zinc-100 dark:text-zinc-900 dark:border-zinc-100'
                        : 'bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-300 border-slate-200 dark:border-zinc-700'
                    }`}
                  >
                    ทุกแบรนด์
                  </button>
                  {brandOptions.map((b) => {
                    const active = brandFilter === b.slug;
                    return (
                      <button
                        key={b.slug}
                        type="button"
                        onClick={() => setBrandFilter(b.slug)}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold border cursor-pointer transition-all ${
                          active
                            ? 'bg-slate-900 text-white border-slate-900 dark:bg-zinc-100 dark:text-zinc-900 dark:border-zinc-100'
                            : 'bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-300 border-slate-200 dark:border-zinc-700'
                        }`}
                      >
                        {b.shortLabel}
                      </button>
                    );
                  })}
                </div>

                {/* Source Owners Checkboxes */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto pr-1">
                  <label
                    className={`flex items-center justify-between px-3 py-2 rounded-lg border text-xs cursor-pointer transition-all ${
                      selectedSources.includes('__unassigned__')
                        ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/40'
                        : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900'
                    }`}
                  >
                    <span className="flex items-center gap-2 font-bold text-slate-700 dark:text-zinc-200">
                      <input
                        type="checkbox"
                        checked={selectedSources.includes('__unassigned__')}
                        onChange={() => toggleSource('__unassigned__')}
                        className="accent-blue-600"
                      />
                      <span>แชทว่าง (รอจ่ายงาน)</span>
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-zinc-800 text-[11px] font-bold text-slate-600 dark:text-zinc-300">
                      {sourceCounts.__unassigned__ || 0} เคส
                    </span>
                  </label>

                  {ownerList.map((owner) => {
                    const checked = selectedSources.includes(owner.id);
                    return (
                      <label
                        key={owner.id}
                        className={`flex items-center justify-between px-3 py-2 rounded-lg border text-xs cursor-pointer transition-all ${
                          checked
                            ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/40'
                            : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900'
                        }`}
                      >
                        <span className="flex items-center gap-2 font-bold text-slate-700 dark:text-zinc-200 truncate">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSource(owner.id)}
                            className="accent-blue-600 shrink-0"
                          />
                          <span className="truncate">{owner.label}</span>
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-zinc-800 text-[11px] font-bold text-slate-600 dark:text-zinc-300 shrink-0">
                          {owner.count} เคส
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Step 2: Target Mode */}
              <div className="space-y-3 rounded-xl border border-slate-200 dark:border-zinc-800 p-4">
                <span className="text-xs font-black text-slate-800 dark:text-zinc-100 block">
                  2. เลือกรูปแบบการจัดการปลายทาง
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {MODE_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const active = mode === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setMode(opt.key)}
                        className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
                          active
                            ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/30 ring-1 ring-blue-500'
                            : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-black text-slate-900 dark:text-zinc-100">
                          <Icon size={14} className={active ? 'text-blue-600' : 'text-slate-400'} />
                          <span>{opt.title}</span>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400 leading-relaxed">
                          {opt.desc}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {/* Ordered queue editor */}
                {mode === 'ordered' && (
                  <div className="mt-3 pt-3 border-t border-slate-100 dark:border-zinc-800 space-y-2.5">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <span className="text-[11px] font-bold text-slate-600 dark:text-zinc-300">
                        ลำดับคิวผู้รับงาน (กด ↑ ↓ เพื่อเรียงลำดับ):
                      </span>
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={respectBrandLock}
                          onChange={(e) => setRespectBrandLock(e.target.checked)}
                          className="accent-blue-600"
                        />
                        <span>เคารพสิทธิ์แบรนด์ที่ดูแลของแต่ละคน</span>
                      </label>
                    </div>

                    <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                      {orderedUsers.map((u, idx) => (
                        <div
                          key={u.id}
                          className="flex items-center justify-between px-3 py-1.5 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/20 text-xs"
                        >
                          <label className="flex items-center gap-2 font-bold text-slate-800 dark:text-zinc-100 cursor-pointer">
                            <input
                              type="checkbox"
                              checked
                              onChange={() => toggleOrderedTarget(u.id)}
                              className="accent-blue-600"
                            />
                            <span className="w-5 h-5 rounded-full bg-blue-600 text-white text-[10px] font-black inline-flex items-center justify-center">
                              {idx + 1}
                            </span>
                            <span>
                              {u.first_name}
                              {u.nickname ? ` (${u.nickname})` : ''}
                            </span>
                            {systemConfig.agent_weights?.[u.id]?.is_paused && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[10px] font-bold">
                                พักอยู่
                              </span>
                            )}
                          </label>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => moveOrderedTarget(u.id, -1)}
                              disabled={idx === 0}
                              className="p-1 rounded border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-slate-600 dark:text-zinc-300 disabled:opacity-30 cursor-pointer"
                              title="เลื่อนขึ้น"
                            >
                              <ArrowUp size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveOrderedTarget(u.id, 1)}
                              disabled={idx === orderedUsers.length - 1}
                              className="p-1 rounded border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-slate-600 dark:text-zinc-300 disabled:opacity-30 cursor-pointer"
                              title="เลื่อนลง"
                            >
                              <ArrowDown size={12} />
                            </button>
                          </div>
                        </div>
                      ))}

                      {unselectedOrderedUsers.map((u) => (
                        <label
                          key={u.id}
                          className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-xs font-medium text-slate-600 dark:text-zinc-300 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={false}
                            onChange={() => toggleOrderedTarget(u.id)}
                            className="accent-blue-600"
                          />
                          <span>
                            {u.first_name}
                            {u.nickname ? ` (${u.nickname})` : ''}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Step 3: Live Preview */}
              <div className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/60 dark:bg-amber-950/20 p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-black text-amber-900 dark:text-amber-200">
                  <AlertTriangle size={14} />
                  <span>3. ตัวอย่างผลลัพธ์ก่อนกดยืนยัน ({plan.matchedConvs.length} เคสที่เลือก)</span>
                </div>

                {plan.matchedConvs.length === 0 ? (
                  <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80">
                    กรุณาเลือกผู้ดูแลต้นทางหรือแบรนด์อย่างน้อย 1 รายการเพื่อดูตัวอย่างผลลัพธ์
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {Object.entries(plan.targetCounts).map(([agentId, count]) => {
                      const u = users.find((usr) => usr.id === agentId);
                      const label = u ? u.nickname || u.first_name : agentId.slice(0, 6);
                      return (
                        <span
                          key={agentId}
                          className="px-2.5 py-1 rounded-lg bg-white dark:bg-zinc-900 border border-emerald-200 dark:border-emerald-800 text-[11px] font-bold text-emerald-700 dark:text-emerald-300"
                        >
                          {label}: +{count} เคส
                        </span>
                      );
                    })}
                    {plan.unassignedCount > 0 && (
                      <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-[11px] font-bold text-slate-600 dark:text-zinc-300">
                        ว่าง (รอจ่ายงาน): {plan.unassignedCount} เคส
                      </span>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/50 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={executing}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold text-slate-600 dark:text-zinc-300 cursor-pointer"
          >
            ยกเลิก
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={executing || plan.matchedConvs.length === 0}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-all"
          >
            {executing ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
            <span>
              {executing ? 'กำลังดำเนินการ...' : `ยืนยันโอนย้าย (${plan.matchedConvs.length} เคส)`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
