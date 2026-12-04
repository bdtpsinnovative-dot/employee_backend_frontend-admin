import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Lock,
  Globe,
  Check,
  RefreshCw,
  Save,
  Dices,
  Settings,
  Tag,
  Shield,
  Plus,
  X,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { fetchUsers } from '../../services/adminApi';
import {
  fetchChatSystemConfig,
  getBrandChatConfig,
  getBrandTags,
  DEFAULT_LEAD_STAGE_TAGS,
  DEFAULT_CUSTOMER_TYPE_TAGS,
  DEFAULT_QUICK_REPLIES,
  saveChatSystemConfig,
  fetchChatAccessUsers,
  fetchChatCareGroups,
  saveChatCareGroups,
  upsertExclusiveCareGroup,
  detectAutoCareGroups,
  getSortedChatStaff,
  fetchRoutingWorkloadCounts,
  getChannelBrandOptions,
  isBrandAllowed,
  normalizeBrandSlug,
  DEFAULT_CHAT_SYSTEM_CONFIG,
} from '../../services/chatRoutingService';
import type { DetectedAutoCareGroup } from '../../services/chatRoutingService';
import type { BrandChatConfig, ChatSystemConfig, User, ChatAccessUser, ChatCareGroup, ChatChannel, AgentWeightConfig } from '../../types';
import { avatarUrl } from '../tasks/taskUtils';
import ChatDistributionModal from './ChatDistributionModal';
import ChatRedistributeModal from './ChatRedistributeModal';
import ChatAccessTab from './ChatAccessTab';
import ChatRoutingTab from './ChatRoutingTab';
import BrandRotationPanel from './BrandRotationPanel';
import { useQueryParams } from '../../utils/urlParams';

function StaffAvatar({ url, name, size = 32 }: { url?: string | null; name: string; size?: number }) {
  const [error, setError] = useState(false);
  const src = avatarUrl(url);

  if (src && !error) {
    return (
      <img
        src={src}
        alt=""
        onError={() => setError(true)}
        style={{ width: `${size}px`, height: `${size}px`, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
      />
    );
  }

  return (
    <div
      style={{
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: '50%',
        background: '#3B82F6',
        color: '#fff',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontWeight: 800,
        fontSize: size <= 24 ? '0.65rem' : '0.8rem',
        flexShrink: 0,
      }}
    >
      {(name || 'U').charAt(0).toUpperCase()}
    </div>
  );
}

interface ChatSystemConfigTabProps {
  onNavigateToAccess?: () => void;
  onNavigateToGroups?: () => void;
}

export default function ChatSystemConfigTab({ onNavigateToAccess: _onNavigateToAccess, onNavigateToGroups: _onNavigateToGroups }: ChatSystemConfigTabProps) {
  const [config, setConfig] = useState<ChatSystemConfig>(DEFAULT_CHAT_SYSTEM_CONFIG);
  const [initialWeightsKey, setInitialWeightsKey] = useState<string>('');
  const [initialGroupWeightsKey, setInitialGroupWeightsKey] = useState<string>('');
  const [users, setUsers] = useState<User[]>([]);
  const [accessUsers, setAccessUsers] = useState<ChatAccessUser[]>([]);
  const [careGroups, setCareGroups] = useState<ChatCareGroup[]>([]);
  const [detectedAutoGroups, setDetectedAutoGroups] = useState<DetectedAutoCareGroup[]>([]);
  const [channels, setChannels] = useState<ChatChannel[]>([]);
  const [workload, setWorkload] = useState<{
    activeCounts: Record<string, number>;
    epochCounts: Record<string, number>;
    activeGroupCounts: Record<string, number>;
    epochGroupCounts: Record<string, number>;
  }>({
    activeCounts: {},
    epochCounts: {},
    activeGroupCounts: {},
    epochGroupCounts: {},
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const { patchParams, getParam, getEnumParam } = useQueryParams();
  const rawBrandParam = getParam('brand', 'all') || 'all';
  const selectedBrandSlug = rawBrandParam === 'all' ? 'all' : normalizeBrandSlug(rawBrandParam);
  const [showAddToBrandModal, setShowAddToBrandModal] = useState(false);
  const [tagModalGroup, setTagModalGroup] = useState<'lead' | 'customer' | 'quick_reply' | null>(null);
  const [modalTagLabel, setModalTagLabel] = useState('');
  const [modalTagColor, setModalTagColor] = useState('#2563EB');
  const [modalTagDesc, setModalTagDesc] = useState('');
  const rawSectionParam = getParam('section', 'routing');
  const settingsSection = (
    ['general', 'routing', 'tags', 'access'] as const
  ).includes(rawSectionParam as any)
    ? (rawSectionParam as 'general' | 'routing' | 'tags' | 'access')
    : rawSectionParam === 'reply'
    ? 'general'
    : rawSectionParam === 'groups'
    ? 'access'
    : 'routing';
  const [accessSubTab, setAccessSubTab] = useState<'users' | 'groups'>(
    rawSectionParam === 'groups' ? 'groups' : 'users'
  );
  const setSettingsSection = useCallback(
    (val: 'general' | 'routing' | 'tags' | 'access') => patchParams({ section: val === 'routing' ? null : val }),
    [patchParams]
  );
  const ratioSubTab = getEnumParam('sub', ['agents', 'groups'] as const, 'agents');
  const setRatioSubTab = useCallback(
    (val: 'agents' | 'groups') => patchParams({ sub: val === 'agents' ? null : val }),
    [patchParams]
  );
  const didInitSubRef = useRef(false);
  const [showDistributionModal, setShowDistributionModal] = useState(false);
  const [showRedistributeModal, setShowRedistributeModal] = useState(false);
  const [distributionLaunchMode, setDistributionLaunchMode] = useState<'agents' | 'groups'>('agents');

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [cfg, userList, accessList, careGroupList, chRes, convsRes] = await Promise.all([
        fetchChatSystemConfig(),
        fetchUsers().catch(() => []),
        fetchChatAccessUsers().catch(() => []),
        fetchChatCareGroups().catch(() => []),
        supabase.from('chat_channels').select('*').order('created_at', { ascending: true }),
        supabase
          .from('chat_conversations')
          .select('id, assigned_to, metadata')
          .order('last_message_at', { ascending: false })
          .limit(300),
      ]);
      const counts = await fetchRoutingWorkloadCounts(cfg.routing_epoch_at);
      const { unsavedAutoGroups } = detectAutoCareGroups(
        (convsRes.data || []) as Array<{ id: string; assigned_to?: string | null; metadata?: Record<string, any> }>,
        careGroupList,
        userList
      );
      setConfig(cfg);
      setInitialWeightsKey(JSON.stringify(cfg.agent_weights || {}));
      setInitialGroupWeightsKey(JSON.stringify(cfg.group_weights || {}));
      if (!didInitSubRef.current) {
        didInitSubRef.current = true;
        if (!new URLSearchParams(window.location.search).get('sub') && cfg.routing_target_mode === 'groups') {
          setRatioSubTab('groups');
        }
      }
      setUsers(userList);
      setAccessUsers(accessList);
      setCareGroups(careGroupList);
      setDetectedAutoGroups(unsavedAutoGroups);
      setChannels((chRes.data || []) as ChatChannel[]);
      setWorkload(counts);
    } catch (err: any) {
      console.error('Failed to load chat system config:', err);
    } finally {
      setLoading(false);
    }
  }, [setRatioSubTab]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const showNotification = (msg: string) => {
    setSuccessToast(msg);
    setTimeout(() => setSuccessToast(null), 4500);
  };

  // Sales/staff first, Super Admins at the bottom
  const staffWithChatAccess = getSortedChatStaff(users, accessUsers);

  const hasActiveMember = (agentIds: string[]) =>
    (agentIds || []).some((id) => users.some((u) => u.id === id && (!u.status || u.status === 'active')));

  // Saved care groups (named + promoted auto-groups) + unsaved auto-groups
  const eligibleCareGroups = careGroups.filter((g) => hasActiveMember(g.agent_ids));
  const eligibleAutoGroups = detectedAutoGroups.filter((a) => hasActiveMember(a.agentIds));

  const brandOptions = getChannelBrandOptions(channels);

  // Shared weight map normalizer covering every eligible agent or group ID explicitly
  const buildNormalizedWeights = (
    ids: string[],
    source: Record<string, AgentWeightConfig> | undefined
  ): Record<string, AgentWeightConfig> => {
    const normalized: Record<string, AgentWeightConfig> = { ...(source || {}) };
    ids.forEach((id) => {
      const existing = normalized[id];
      normalized[id] = {
        weight: Math.max(1, existing?.weight ?? 1),
        max_active_chats: Math.max(0, existing?.max_active_chats ?? 0),
        is_paused: Boolean(existing?.is_paused ?? false),
        allowed_brands: Array.isArray(existing?.allowed_brands) ? existing.allowed_brands : [],
      };
    });
    return normalized;
  };

  // Promote any ticked unsaved auto-groups & sync allowed_brands cleanly before persisting
  const resolvePersistedGroupsAndWeights = () => {
    const promotedAutoGroups = eligibleAutoGroups.filter(
      (a) => config.group_weights?.[a.id]?.is_paused === false
    );
    const untickedUnsavedIds = new Set(
      eligibleAutoGroups
        .filter((a) => config.group_weights?.[a.id]?.is_paused !== false)
        .map((a) => a.id)
    );

    let nextCareGroups = [...careGroups];
    promotedAutoGroups.forEach((a) => {
      nextCareGroups = upsertExclusiveCareGroup(nextCareGroups, {
        id: a.id,
        name: a.defaultName,
        customerIds: a.customerIds,
        agentIds: a.agentIds,
        allowedBrands: config.group_weights?.[a.id]?.allowed_brands || [],
        isAuto: true,
      });
    });

    const filteredSourceWeights: Record<string, AgentWeightConfig> = {};
    Object.entries(config.group_weights || {}).forEach(([k, v]) => {
      if (!untickedUnsavedIds.has(k)) filteredSourceWeights[k] = v;
    });

    const allPersistedGroupIds = [
      ...eligibleCareGroups.map((g) => g.id),
      ...promotedAutoGroups.map((a) => a.id),
    ];
    const normalizedGroupWeights = buildNormalizedWeights(allPersistedGroupIds, filteredSourceWeights);

    const syncedCareGroups = nextCareGroups.map((grp) => {
      const weightBrands = normalizedGroupWeights[grp.id]?.allowed_brands;
      const resolvedBrands = weightBrands !== undefined ? weightBrands : grp.allowed_brands || [];
      if (normalizedGroupWeights[grp.id]) {
        normalizedGroupWeights[grp.id].allowed_brands = resolvedBrands;
      }
      return { ...grp, allowed_brands: resolvedBrands };
    });

    return { syncedCareGroups, normalizedGroupWeights, promotedAutoGroups, allPersistedGroupIds };
  };

  // Handle Save
  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    try {
      setSaving(true);
      const normalizedAgentWeights = buildNormalizedWeights(
        staffWithChatAccess.map((u) => u.id),
        config.agent_weights
      );
      const { syncedCareGroups, normalizedGroupWeights, promotedAutoGroups, allPersistedGroupIds } =
        resolvePersistedGroupsAndWeights();

      const weightsChanged =
        JSON.stringify(normalizedAgentWeights) !== initialWeightsKey ||
        JSON.stringify(normalizedGroupWeights) !== initialGroupWeightsKey;
      const nextEpochAt =
        weightsChanged || !config.routing_epoch_at
          ? new Date().toISOString()
          : config.routing_epoch_at;

      const configToSave: ChatSystemConfig = {
        ...config,
        routing_target_mode: config.routing_target_mode || 'agents',
        routing_working_hours_only: Boolean(config.routing_working_hours_only),
        default_fallback_agent_id: null,
        routing_epoch_at: nextEpochAt,
        agent_weights: normalizedAgentWeights,
        group_weights: normalizedGroupWeights,
      };

      const [ok] = await Promise.all([
        saveChatSystemConfig(configToSave),
        syncedCareGroups.length > 0 ? saveChatCareGroups(syncedCareGroups) : Promise.resolve(true),
      ]);
      if (ok) {
        const promotedIds = new Set(promotedAutoGroups.map((a) => a.id));
        setConfig(configToSave);
        setCareGroups(syncedCareGroups);
        setDetectedAutoGroups((prev) => prev.filter((a) => !promotedIds.has(a.id)));
        setInitialWeightsKey(JSON.stringify(normalizedAgentWeights));
        setInitialGroupWeightsKey(JSON.stringify(normalizedGroupWeights));
        const counts = await fetchRoutingWorkloadCounts(nextEpochAt);
        setWorkload(counts);
        if (configToSave.routing_target_mode === 'groups') {
          const activeGrpCount = allPersistedGroupIds.filter(
            (id) => !normalizedGroupWeights[id]?.is_paused
          ).length;
          showNotification(
            `บันทึกการตั้งค่าเรียบร้อยแล้ว! ระบบพร้อมจ่ายแชทใหม่ให้กลุ่มแชท ${activeGrpCount} กลุ่ม ตามสัดส่วน % และแบรนด์ที่ล็อคไว้อัตโนมัติ`
          );
        } else {
          const activeCount = staffWithChatAccess.filter((u) => !normalizedAgentWeights[u.id]?.is_paused).length;
          showNotification(
            `บันทึกการตั้งค่าเรียบร้อยแล้ว! ระบบพร้อมจ่ายแชทใหม่ให้ทีมงาน ${activeCount} คน ตามสัดส่วน % และแบรนด์ที่ล็อคไว้อัตโนมัติ`
          );
        }
      } else {
        alert('บันทึกข้อมูลไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
      }
    } catch (err: any) {
      alert('เกิดข้อผิดพลาด: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  // Reset % balancing epoch counter cleanly
  const handleResetEpoch = async () => {
    const nextEpoch = new Date().toISOString();
    const normalizedAgentWeights = buildNormalizedWeights(
      staffWithChatAccess.map((u) => u.id),
      config.agent_weights
    );
    const { syncedCareGroups, normalizedGroupWeights, promotedAutoGroups } =
      resolvePersistedGroupsAndWeights();
    const updatedCfg: ChatSystemConfig = {
      ...config,
      routing_target_mode: config.routing_target_mode || 'agents',
      default_fallback_agent_id: null,
      routing_epoch_at: nextEpoch,
      agent_weights: normalizedAgentWeights,
      group_weights: normalizedGroupWeights,
    };
    setSaving(true);
    const [ok] = await Promise.all([
      saveChatSystemConfig(updatedCfg),
      promotedAutoGroups.length > 0 ? saveChatCareGroups(syncedCareGroups) : Promise.resolve(true),
    ]);
    setSaving(false);
    if (ok) {
      const promotedIds = new Set(promotedAutoGroups.map((a) => a.id));
      setConfig(updatedCfg);
      setCareGroups(syncedCareGroups);
      setDetectedAutoGroups((prev) => prev.filter((a) => !promotedIds.has(a.id)));
      setInitialWeightsKey(JSON.stringify(normalizedAgentWeights));
      setInitialGroupWeightsKey(JSON.stringify(normalizedGroupWeights));
      setWorkload((prev) => ({ ...prev, epochCounts: {}, epochGroupCounts: {} }));
      showNotification('เริ่มนับรอบสัดส่วน % ใหม่เรียบร้อยแล้ว (เคสใหม่จะนับ 0 ใหม่ทั้งหมด)');
    }
  };

  if (loading) {
    return (
      <div style={{ padding: '60px', textAlign: 'center', color: 'var(--text-secondary)' }}>
        <RefreshCw size={22} style={{ animation: 'spin 1s linear infinite', margin: '0 auto 8px' }} />
        <p style={{ margin: 0, fontSize: '0.85rem' }}>กำลังโหลดการตั้งค่าระบบแชท...</p>
      </div>
    );
  }

  const activeBrandConfig =
    selectedBrandSlug !== 'all' ? getBrandChatConfig(config, selectedBrandSlug) : null;

  const updateActiveBrandConfig = (updater: (prev: BrandChatConfig) => BrandChatConfig) => {
    if (selectedBrandSlug === 'all') return;
    setConfig((prev) => {
      const current = getBrandChatConfig(prev, selectedBrandSlug);
      const nextBrandCfg = updater(current);
      return {
        ...prev,
        brand_configs: {
          ...(prev.brand_configs || {}),
          [selectedBrandSlug]: nextBrandCfg,
        },
      };
    });
  };

  const brandCareGroups =
    selectedBrandSlug === 'all'
      ? eligibleCareGroups
      : eligibleCareGroups.filter((g) => isBrandAllowed(g.allowed_brands, selectedBrandSlug));

  const handleAddGroupForBrand = async (name: string, agentIds: string[]) => {
    if (selectedBrandSlug === 'all') return;
    const newGrp: ChatCareGroup = {
      id: `cgrp_${Date.now().toString(36)}`,
      name,
      customer_ids: [],
      agent_ids: agentIds,
      allowed_brands: [selectedBrandSlug],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const nextGroups = [...careGroups, newGrp];
    const ok = await saveChatCareGroups(nextGroups);
    if (ok) {
      setCareGroups(nextGroups);
      updateActiveBrandConfig((prev) => ({
        ...prev,
        group_configs: {
          ...prev.group_configs,
          [newGrp.id]: {
            weight: 1,
            pct: 0,
            order: Object.keys(prev.group_configs).length + 1,
            quota_per_round: 1,
            max_active_chats: 0,
            is_paused: false,
          },
        },
      }));
      showNotification(`สร้างกลุ่ม "${name}" เรียบร้อยแล้ว`);
    }
  };

  const handleUpdateGroupMembers = async (groupId: string, agentIds: string[]) => {
    const nextGroups = careGroups.map((g) =>
      g.id === groupId ? { ...g, agent_ids: agentIds, updated_at: new Date().toISOString() } : g
    );
    const ok = await saveChatCareGroups(nextGroups);
    if (ok) {
      setCareGroups(nextGroups);
    }
  };

  const sectionMeta: Record<'general' | 'routing' | 'tags' | 'access', { title: string; subtitle: string }> = {
    general: { title: 'การตั้งค่าทั่วไป', subtitle: 'กำหนดสิทธิ์การมองเห็นแชท เวลาทำการ และการตอบกลับลูกค้า' },
    routing: { title: 'ระบบการหมุนรอบแชท', subtitle: 'เลือกโหมดการสุ่มจ่ายแชทใหม่และกำหนดสัดส่วน % / แบรนด์ที่ดูแล' },
    tags: { title: 'แท็กการสนทนา', subtitle: 'รายการแท็กสถานะลูกค้าและประเภทลูกค้าที่ใช้ในหน้ารวมแชท' },
    access: { title: 'การตั้งค่าสิทธิ์ & กลุ่มดูแลลูกค้า', subtitle: 'จัดการผู้มีสิทธิ์เข้าใช้งานหน้ารวมแชท แอดมินประจำแบรนด์ และกลุ่มดูแลลูกค้า' },
  };

  return (
    <form onSubmit={handleSave} className="pb-8">
      {/* Toast Notification */}
      {successToast && (
        <div className="fixed top-5 right-5 z-[9999] bg-emerald-600 text-white px-4 py-2.5 rounded-xl shadow-lg flex items-center gap-2 text-xs font-bold animate-fadeIn">
          <Check size={16} />
          <span>{successToast}</span>
        </div>
      )}

      <div className="flex flex-col md:flex-row gap-4 items-start">
        {/* LEFT SETTINGS SIDEBAR (Pancake Style) */}
        <aside className="w-full md:w-52 shrink-0 bg-white dark:bg-zinc-900 border border-slate-200/90 dark:border-zinc-800 rounded-xl p-2 space-y-1 md:sticky md:top-16">
          <div className="px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            การตั้งค่า
          </div>
          {[
            { key: 'general' as const, label: 'การตั้งค่าทั่วไป', icon: Settings },
            { key: 'routing' as const, label: 'ระบบการหมุนรอบแชท', icon: RefreshCw },
            { key: 'tags' as const, label: 'แท็กการสนทนา', icon: Tag },
            { key: 'access' as const, label: 'การตั้งค่าสิทธิ์', icon: Shield },
          ].map((item) => {
            const Icon = item.icon;
            const active = settingsSection === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setSettingsSection(item.key)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-bold text-left transition-all cursor-pointer ${
                  active
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                    : 'text-slate-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800/60'
                }`}
              >
                <Icon size={14} className={active ? 'text-blue-600 dark:text-blue-400 shrink-0' : 'text-slate-400 shrink-0'} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </aside>

        {/* RIGHT SETTINGS PANEL */}
        <div className="flex-1 min-w-0 w-full space-y-4">
          {/* Brand Scope Switcher Bar (distinguishes Global /chat-settings/system vs Per-brand ?brand=...) */}
          <div className="bg-white dark:bg-zinc-900 border border-slate-200/90 dark:border-zinc-800 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] font-semibold text-slate-400 mr-1">ขอบเขตการตั้งค่า:</span>
              <button
                type="button"
                onClick={() => patchParams({ brand: null })}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  selectedBrandSlug === 'all'
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 shadow-2xs'
                    : 'bg-slate-100/80 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-200/70'
                }`}
              >
                <Globe size={12} />
                <span>ทุกแบรนด์ (ค่ากลางระบบ)</span>
              </button>
              {brandOptions.map((b) => {
                const isSelected = selectedBrandSlug === b.slug;
                return (
                  <button
                    key={b.slug}
                    type="button"
                    onClick={() => patchParams({ brand: b.slug })}
                    style={isSelected ? { background: b.bg, color: '#fff' } : undefined}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                      isSelected
                        ? 'shadow-2xs'
                        : 'bg-slate-100/80 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-200/70'
                    }`}
                  >
                    {b.logo && (
                      <img src={b.logo} alt="" className="w-3.5 h-3.5 rounded-full object-cover" />
                    )}
                    <span>{b.label}</span>
                  </button>
                );
              })}
            </div>
            <span className="text-[11px] text-slate-400">
              {selectedBrandSlug === 'all'
                ? 'ตั้งค่าเริ่มต้นสำหรับทั้งระบบ (ใช้เมื่อแบรนด์ไม่ได้ตั้งแยก)'
                : 'กำลังตั้งค่าแยกเฉพาะแบรนด์นี้'}
            </span>
          </div>

          {/* Flat Pancake-style Page Header (no redundant stacked card boxes) */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
                {sectionMeta[settingsSection].title}
              </h2>
              {selectedBrandSlug === 'all' ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/80 dark:bg-zinc-800 text-slate-700 dark:text-zinc-200">
                  <Globe size={11} />
                  <span>ทุกแบรนด์ (ค่ากลาง)</span>
                </span>
              ) : (() => {
                const activeBrandObj = brandOptions.find((b) => b.slug === selectedBrandSlug);
                return (
                  <span
                    className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium text-white"
                    style={{ background: activeBrandObj?.bg || '#2563EB' }}
                  >
                    {activeBrandObj?.logo && (
                      <img src={activeBrandObj.logo} alt="" className="w-3.5 h-3.5 rounded-full object-cover" />
                    )}
                    <span>{activeBrandObj?.label || selectedBrandSlug.toUpperCase()}</span>
                  </span>
                );
              })()}
            </div>

            {settingsSection !== 'access' && (
              <div className="flex items-center gap-2 shrink-0">
                {settingsSection === 'routing' && (
                  <button
                    type="button"
                    onClick={() => {
                      setDistributionLaunchMode(ratioSubTab);
                      setShowDistributionModal(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 hover:bg-slate-50 text-slate-600 dark:text-zinc-200 text-xs font-medium transition-colors cursor-pointer"
                  >
                    <Dices size={13} className="text-slate-500" />
                    <span>สุ่มกระจายแชทค้าง</span>
                  </button>
                )}

                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                >
                  {saving ? <RefreshCw size={13} className="animate-spin" /> : <Save size={13} />}
                  <span>{saving ? 'กำลังบันทึก...' : 'บันทึก'}</span>
                </button>
              </div>
            )}
          </div>

          {/* PANEL 1: GENERAL (includes reply settings) */}
          {settingsSection === 'general' && (() => {
            const effVis = activeBrandConfig ? activeBrandConfig.visibility_policy : (config.visibility_policy || 'all');
            const effWorkHoursOnly = activeBrandConfig ? activeBrandConfig.routing_working_hours_only : Boolean(config.routing_working_hours_only);
            const effStart = activeBrandConfig ? activeBrandConfig.working_hours_start : (config.working_hours_start || '08:30');
            const effEnd = activeBrandConfig ? activeBrandConfig.working_hours_end : (config.working_hours_end || '18:00');
            const effReply = activeBrandConfig ? activeBrandConfig.reply_policy : config.reply_policy;
            const effAutoFirst = activeBrandConfig ? activeBrandConfig.auto_assign_first_responder : config.auto_assign_first_responder;
            const setVis = (val: 'all' | 'mine_and_unassigned' | 'mine_only') => {
              if (activeBrandConfig) updateActiveBrandConfig((p) => ({ ...p, visibility_policy: val }));
              else setConfig((prev) => ({ ...prev, visibility_policy: val }));
            };
            const setWorkHoursOnly = (val: boolean) => {
              if (activeBrandConfig) updateActiveBrandConfig((p) => ({ ...p, routing_working_hours_only: val }));
              else setConfig((prev) => ({ ...prev, routing_working_hours_only: val }));
            };
            const setStart = (val: string) => {
              if (activeBrandConfig) updateActiveBrandConfig((p) => ({ ...p, working_hours_start: val }));
              else setConfig((prev) => ({ ...prev, working_hours_start: val }));
            };
            const setEnd = (val: string) => {
              if (activeBrandConfig) updateActiveBrandConfig((p) => ({ ...p, working_hours_end: val }));
              else setConfig((prev) => ({ ...prev, working_hours_end: val }));
            };
            const setReply = (val: 'everyone' | 'assigned_only') => {
              if (activeBrandConfig) updateActiveBrandConfig((p) => ({ ...p, reply_policy: val }));
              else setConfig((prev) => ({ ...prev, reply_policy: val }));
            };
            const setAutoFirst = (val: boolean) => {
              if (activeBrandConfig) updateActiveBrandConfig((p) => ({ ...p, auto_assign_first_responder: val }));
              else setConfig((prev) => ({ ...prev, auto_assign_first_responder: val }));
            };
            return (
            <div className="bg-white dark:bg-zinc-900 border border-slate-200/90 dark:border-zinc-800 rounded-xl divide-y divide-slate-100 dark:divide-zinc-800">
              <div className="px-4 py-3.5 flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <div className="text-xs font-bold text-slate-800 dark:text-zinc-100">
                    สิทธิ์การมองเห็นแชท (เซลส์)
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {effVis === 'mine_only'
                      ? 'เซลล์เห็นเฉพาะแชทที่ตัวเองหรือกลุ่มตัวเองดูแล (Admin เห็นทั้งหมด)'
                      : effVis === 'mine_and_unassigned'
                      ? 'เซลล์เห็นแชทของตัวเอง + แชทที่รอจ่ายงาน (ซ่อนแชทคนอื่น)'
                      : 'เซลล์เห็นรายชื่อลูกค้าทุกห้องในระบบ'}
                  </div>
                </div>

                <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-zinc-800 border border-slate-200/70 dark:border-zinc-700 shrink-0">
                  <button
                    type="button"
                    onClick={() => setVis('all')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                      effVis === 'all'
                        ? 'bg-white dark:bg-zinc-900 text-blue-600 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                    }`}
                  >
                    เห็นทั้งหมด
                  </button>
                  <button
                    type="button"
                    onClick={() => setVis('mine_and_unassigned')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                      effVis === 'mine_and_unassigned'
                        ? 'bg-white dark:bg-zinc-900 text-indigo-600 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                    }`}
                  >
                    ของฉัน + รอจ่ายงาน
                  </button>
                  <button
                    type="button"
                    onClick={() => setVis('mine_only')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                      effVis === 'mine_only'
                        ? 'bg-white dark:bg-zinc-900 text-indigo-600 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                    }`}
                  >
                    เฉพาะของฉัน
                  </button>
                </div>
              </div>

              <div className="px-4 py-3.5 flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <div className="text-xs font-bold text-slate-800 dark:text-zinc-100">
                    สุ่มจ่ายงานเฉพาะในเวลาทำการ
                  </div>
                  <div className="text-[11px] text-slate-400">
                    หากเปิดใช้งาน ระบบจะสุ่มจ่ายงานอัตโนมัติเฉพาะช่วงเวลาที่กำหนด (เวลาไทย)
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  {effWorkHoursOnly && (
                    <div className="flex items-center gap-1.5 text-xs">
                      <input
                        type="time"
                        value={effStart}
                        onChange={(e) => setStart(e.target.value)}
                        className="px-2 py-1 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                      />
                      <span className="text-slate-400">-</span>
                      <input
                        type="time"
                        value={effEnd}
                        onChange={(e) => setEnd(e.target.value)}
                        className="px-2 py-1 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                      />
                    </div>
                  )}
                  <label className="relative inline-flex items-center cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={effWorkHoursOnly}
                      onChange={(e) =>
                        setWorkHoursOnly(e.target.checked)
                      }
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-slate-300 peer-focus:outline-none rounded-full peer dark:bg-zinc-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600" />
                  </label>
                </div>
              </div>

              <div className="px-4 py-3.5 flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <div className="text-xs font-bold text-slate-800 dark:text-zinc-100">
                    สิทธิ์พิมพ์ตอบลูกค้า
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {effReply === 'everyone'
                      ? 'พนักงานที่มีสิทธิ์เข้าแชทช่วยตอบได้ทุกห้อง'
                      : 'ตอบได้เฉพาะผู้ดูแลที่รับผิดชอบ / คนในกลุ่ม / Admin'}
                  </div>
                </div>

                <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-zinc-800 border border-slate-200/70 dark:border-zinc-700 shrink-0">
                  <button
                    type="button"
                    onClick={() => setReply('everyone')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                      effReply === 'everyone'
                        ? 'bg-white dark:bg-zinc-900 text-blue-600 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                    }`}
                  >
                    <Globe size={12} />
                    <span>ทุกคนตอบได้</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setReply('assigned_only')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                      effReply === 'assigned_only'
                        ? 'bg-white dark:bg-zinc-900 text-indigo-600 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                    }`}
                  >
                    <Lock size={12} />
                    <span>เฉพาะผู้ดูแล</span>
                  </button>
                </div>
              </div>

              <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold text-slate-800 dark:text-zinc-100">
                    คนตอบคนแรกเป็นผู้ดูแลทันที
                  </div>
                  <div className="text-[11px] text-slate-400">
                    เมื่อแชทยังว่าง เซลล์ที่พิมพ์ตอบคนแรกจะถูกตั้งเป็นผู้ดูแลอัตโนมัติ
                  </div>
                </div>

                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={effAutoFirst}
                    onChange={(e) =>
                      setAutoFirst(e.target.checked)
                    }
                    className="sr-only peer"
                  />
                  <div className="w-9 h-5 bg-slate-300 peer-focus:outline-none rounded-full peer dark:bg-zinc-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600" />
                </label>
              </div>
            </div>
            );
          })()}

          {/* PANEL 3: TAGS (Clean list + Add Modal, per-brand or global) */}
          {settingsSection === 'tags' && (() => {
            const { leadTags, customerTypeTags, quickReplies } = getBrandTags(
              config,
              selectedBrandSlug === 'all' ? undefined : selectedBrandSlug
            );

            const updateTagList = (field: 'lead_tags' | 'customer_type_tags', nextList: typeof leadTags) => {
              if (activeBrandConfig) {
                updateActiveBrandConfig((p) => ({ ...p, [field]: nextList }));
              } else {
                setConfig((prev) => ({ ...prev, [field]: nextList }));
              }
            };

            const updateQuickReplies = (nextList: string[]) => {
              if (activeBrandConfig) {
                updateActiveBrandConfig((p) => ({ ...p, quick_replies: nextList }));
              } else {
                setConfig((prev) => ({ ...prev, quick_replies: nextList }));
              }
            };

            const TAG_SWATCHES = ['#2563EB', '#D97706', '#059669', '#DC2626', '#4F46E5', '#DB2777', '#0D9488', '#7C3AED', '#EA580C', '#475569'];

            const openAddTagModal = (group: 'lead' | 'customer' | 'quick_reply') => {
              setTagModalGroup(group);
              setModalTagLabel('');
              setModalTagDesc('');
              setModalTagColor(group === 'lead' ? '#2563EB' : '#4F46E5');
            };

            const handleConfirmAddTag = () => {
              const label = modalTagLabel.trim();
              if (!label || !tagModalGroup) return;
              if (tagModalGroup === 'quick_reply') {
                if (quickReplies.some((q) => q.trim().toLowerCase() === label.toLowerCase())) return;
                updateQuickReplies([...quickReplies, label]);
              } else if (tagModalGroup === 'lead') {
                if (leadTags.some((t) => t.label.toLowerCase() === label.toLowerCase())) return;
                updateTagList('lead_tags', [
                  ...leadTags,
                  { label, color: modalTagColor, ...(modalTagDesc.trim() ? { desc: modalTagDesc.trim() } : {}) },
                ]);
              } else {
                if (customerTypeTags.some((t) => t.label.toLowerCase() === label.toLowerCase())) return;
                updateTagList('customer_type_tags', [
                  ...customerTypeTags,
                  { label, color: modalTagColor },
                ]);
              }
              setTagModalGroup(null);
            };

            return (
              <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg p-4 space-y-5">
                {/* Group 1: Lead Stage Tags */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-slate-800 dark:text-zinc-100">
                      Lead Stage
                    </h3>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => updateTagList('lead_tags', DEFAULT_LEAD_STAGE_TAGS)}
                        className="text-[11px] font-medium text-slate-400 hover:text-blue-600 cursor-pointer"
                      >
                        Reset default
                      </button>
                      <button
                        type="button"
                        onClick={() => openAddTagModal('lead')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-medium cursor-pointer"
                      >
                        <Plus size={12} />
                        <span>เพิ่มแท็ก</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {leadTags.map((t) => (
                      <span
                        key={t.label}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold text-white"
                        style={{ background: t.color }}
                      >
                        <span>{t.label}</span>
                        <button
                          type="button"
                          onClick={() =>
                            updateTagList(
                              'lead_tags',
                              leadTags.filter((item) => item.label !== t.label)
                            )
                          }
                          className="opacity-80 hover:opacity-100 cursor-pointer"
                          title="Delete tag"
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>

                {/* Group 2: Customer Type Tags */}
                <div className="pt-4 border-t border-slate-100 dark:border-zinc-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-slate-800 dark:text-zinc-100">
                      Customer Type
                    </h3>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => updateTagList('customer_type_tags', DEFAULT_CUSTOMER_TYPE_TAGS)}
                        className="text-[11px] font-medium text-slate-400 hover:text-blue-600 cursor-pointer"
                      >
                        Reset default
                      </button>
                      <button
                        type="button"
                        onClick={() => openAddTagModal('customer')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-medium cursor-pointer"
                      >
                        <Plus size={12} />
                        <span>เพิ่มแท็ก</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {customerTypeTags.map((t) => (
                      <span
                        key={t.label}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold text-white"
                        style={{ background: t.color }}
                      >
                        <span>{t.label}</span>
                        <button
                          type="button"
                          onClick={() =>
                            updateTagList(
                              'customer_type_tags',
                              customerTypeTags.filter((item) => item.label !== t.label)
                            )
                          }
                          className="opacity-80 hover:opacity-100 cursor-pointer"
                          title="ลบแท็กนี้"
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>

                {/* Group 3: Quick Replies */}
                <div className="pt-4 border-t border-slate-100 dark:border-zinc-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-slate-800 dark:text-zinc-100">
                      ข้อความตอบด่วน (Quick Replies)
                    </h3>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => updateQuickReplies(DEFAULT_QUICK_REPLIES)}
                        className="text-[11px] font-medium text-slate-400 hover:text-blue-600 cursor-pointer"
                      >
                        Reset default
                      </button>
                      <button
                        type="button"
                        onClick={() => openAddTagModal('quick_reply')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-medium cursor-pointer"
                      >
                        <Plus size={12} />
                        <span>เพิ่มข้อความ</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {quickReplies.map((reply, idx) => (
                      <span
                        key={`${idx}-${reply}`}
                        title={reply}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-700"
                      >
                        <span className="max-w-[260px] truncate">{reply}</span>
                        <button
                          type="button"
                          onClick={() =>
                            updateQuickReplies(quickReplies.filter((_, i) => i !== idx))
                          }
                          className="text-slate-400 hover:text-rose-600 cursor-pointer"
                          title="ลบข้อความนี้"
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>

                {/* Modal: Add Tag / Quick Reply */}
                {tagModalGroup && (
                  <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
                    onClick={(e) => {
                      if (e.target === e.currentTarget) setTagModalGroup(null);
                    }}
                  >
                    <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xl overflow-hidden">
                      <div className="px-4 py-3 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-slate-800 dark:text-zinc-100">
                          {tagModalGroup === 'quick_reply'
                            ? 'เพิ่มข้อความตอบด่วน'
                            : tagModalGroup === 'lead'
                            ? 'เพิ่มแท็ก Lead Stage'
                            : 'เพิ่มแท็ก Customer Type'}
                        </h3>
                        <button
                          type="button"
                          onClick={() => setTagModalGroup(null)}
                          className="text-slate-400 hover:text-slate-700 cursor-pointer"
                        >
                          <X size={16} />
                        </button>
                      </div>

                      <div className="p-4 space-y-3.5">
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-zinc-300 mb-1">
                            {tagModalGroup === 'quick_reply' ? 'ข้อความตอบด่วน' : 'Tag Name'}
                          </label>
                          {tagModalGroup === 'quick_reply' ? (
                            <textarea
                              autoFocus
                              rows={3}
                              value={modalTagLabel}
                              onChange={(e) => setModalTagLabel(e.target.value)}
                              placeholder="เช่น สวัสดีครับ ยินดีให้บริการครับ..."
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-zinc-700 text-xs focus:outline-none focus:border-blue-500"
                            />
                          ) : (
                            <input
                              type="text"
                              autoFocus
                              value={modalTagLabel}
                              onChange={(e) => setModalTagLabel(e.target.value)}
                              placeholder={tagModalGroup === 'lead' ? 'e.g. Follow Up, Quotation, VIP' : 'e.g. Dealer, Project, Hotel'}
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-zinc-700 text-xs focus:outline-none focus:border-blue-500"
                            />
                          )}
                        </div>

                        {tagModalGroup === 'lead' && (
                          <div>
                            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-300 mb-1">
                              Description (optional)
                            </label>
                            <input
                              type="text"
                              value={modalTagDesc}
                              onChange={(e) => setModalTagDesc(e.target.value)}
                              placeholder="Short note..."
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-zinc-700 text-xs focus:outline-none focus:border-blue-500"
                            />
                          </div>
                        )}

                        {tagModalGroup !== 'quick_reply' && (
                          <div>
                            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-300 mb-1.5">
                              Color
                            </label>
                            <div className="flex items-center gap-2 flex-wrap">
                              {TAG_SWATCHES.map((c) => (
                                <button
                                  key={c}
                                  type="button"
                                  onClick={() => setModalTagColor(c)}
                                  className="w-6 h-6 rounded-full cursor-pointer transition-transform"
                                  style={{
                                    background: c,
                                    transform: modalTagColor === c ? 'scale(1.15)' : 'scale(1)',
                                    outline: modalTagColor === c ? '2px solid #0F172A' : 'none',
                                    outlineOffset: '2px',
                                  }}
                                />
                              ))}
                            </div>
                          </div>
                        )}

                        {modalTagLabel.trim() && tagModalGroup !== 'quick_reply' && (
                          <div className="pt-1 flex items-center gap-2">
                            <span className="text-[11px] text-slate-400">Preview:</span>
                            <span
                              className="px-3 py-0.5 rounded-full text-xs font-semibold text-white"
                              style={{ background: modalTagColor }}
                            >
                              {modalTagLabel.trim()}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="px-4 py-3 bg-slate-50/70 dark:bg-zinc-950/40 border-t border-slate-100 dark:border-zinc-800 flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setTagModalGroup(null)}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 cursor-pointer"
                        >
                          ยกเลิก
                        </button>
                        <button
                          type="button"
                          onClick={handleConfirmAddTag}
                          disabled={!modalTagLabel.trim()}
                          className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
                        >
                          {tagModalGroup === 'quick_reply' ? 'เพิ่มข้อความ' : 'เพิ่มแท็ก'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* PANEL 4: ACCESS & CARE GROUPS (Clean Underline Tabs) */}
          {settingsSection === 'access' && (
            <div className="space-y-3">
              <div className="flex items-center gap-5 border-b border-slate-200 dark:border-zinc-800 px-1">
                <button
                  type="button"
                  onClick={() => setAccessSubTab('users')}
                  className={`pb-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                    accessSubTab === 'users'
                      ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                  }`}
                >
                  ผู้มีสิทธิ์เข้าใช้งาน ({accessUsers.length + users.filter((u) => u.role === 'admin').length})
                </button>
                <button
                  type="button"
                  onClick={() => setAccessSubTab('groups')}
                  className={`pb-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                    accessSubTab === 'groups'
                      ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                  }`}
                >
                  กลุ่มดูแลลูกค้า ({careGroups.length})
                </button>
              </div>

              {accessSubTab === 'users' ? (
                <ChatAccessTab selectedBrandSlug={selectedBrandSlug} />
              ) : (
                <ChatRoutingTab onNavigateToAccess={() => setAccessSubTab('users')} />
              )}
            </div>
          )}

          {/* PANEL 5: ROUTING MODE + RATIO TABLE */}
          {settingsSection === 'routing' && (
            activeBrandConfig ? (
              <BrandRotationPanel
                brandSlug={selectedBrandSlug}
                brandLabel={brandOptions.find((b) => b.slug === selectedBrandSlug)?.label || selectedBrandSlug.toUpperCase()}
                brandColor={brandOptions.find((b) => b.slug === selectedBrandSlug)?.bg || '#2563EB'}
                brandConfig={activeBrandConfig}
                onChangeBrandConfig={updateActiveBrandConfig}
                staffWithChatAccess={staffWithChatAccess}
                brandGroups={brandCareGroups}
                activeCounts={workload.activeCounts}
                epochCounts={workload.epochCounts}
                activeGroupCounts={workload.activeGroupCounts}
                epochGroupCounts={workload.epochGroupCounts}
                onResetEpoch={handleResetEpoch}
                onOpenRedistribute={() => setShowRedistributeModal(true)}
                onAddGroupForBrand={handleAddGroupForBrand}
                onUpdateGroupMembers={handleUpdateGroupMembers}
                userBrandMap={Object.fromEntries(
                  staffWithChatAccess.map((u) => [
                    u.id,
                    brandOptions
                      .filter((b) => Boolean(config.brand_configs?.[b.slug]?.agent_configs?.[u.id]))
                      .map((b) => ({ slug: b.slug, label: b.shortLabel, bg: b.bg })),
                  ])
                )}
                saving={saving}
              />
            ) : (
            <>
              <div className="bg-white dark:bg-zinc-900 border border-slate-200/90 dark:border-zinc-800 rounded-xl overflow-hidden">
                <div className="px-4 py-3.5 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-zinc-100">
                      ภาพรวมระบบการหมุนรอบแชทแยกตามแบรนด์
                    </div>
                    <div className="text-[11px] text-slate-400">
                      แต่ละแบรนด์มีระบบหมุนรอบแชทและรายชื่อพนักงานแยกอิสระ เลือกแบรนด์ที่ต้องการเพื่อจัดการสัดส่วนและรายชื่อ
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowRedistributeModal(true)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 text-xs font-medium text-slate-700 dark:text-zinc-200 cursor-pointer"
                  >
                    <Dices size={13} className="text-slate-500" />
                    <span>โอนย้าย / สุ่มแบบเลือก</span>
                  </button>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-zinc-800">
                  {brandOptions.map((b) => {
                    const bCfg = config.brand_configs?.[b.slug];
                    const mode = bCfg
                      ? !bCfg.auto_routing_enabled
                        ? "ปิดระบบหมุนรอบแชท"
                        : bCfg.routing_target_mode === "groups"
                        ? "แบ่งตามกลุ่ม"
                        : "กำหนดตามผู้ใช้งาน"
                      : "ใช้ค่าเริ่มต้นระบบ";

                    const memberIds = Object.keys(bCfg?.agent_configs || {});
                    const readyMembers = memberIds
                      .filter((uid) => !bCfg?.agent_configs?.[uid]?.is_paused)
                      .map((uid) => staffWithChatAccess.find((u) => u.id === uid))
                      .filter((u): u is User => Boolean(u));

                    return (
                      <div
                        key={b.slug}
                        className="px-4 py-3 flex items-center justify-between gap-3 flex-wrap hover:bg-slate-50/70 dark:hover:bg-zinc-800/30 transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {b.logo ? (
                            <img
                              src={b.logo}
                              alt=""
                              className="w-9 h-9 rounded-lg object-cover border border-slate-200/80 dark:border-zinc-700 shrink-0"
                            />
                          ) : (
                            <div
                              className="w-9 h-9 rounded-lg flex items-center justify-center text-white text-xs font-semibold shrink-0"
                              style={{ background: b.bg }}
                            >
                              {b.shortLabel.slice(0, 2)}
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                                {b.label}
                              </span>
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-zinc-800 text-[10.5px] font-medium text-slate-600 dark:text-zinc-300">
                                {mode}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                              {readyMembers.length > 0
                                ? `พร้อมรับ ${readyMembers.length} คน (${readyMembers.map((u) => u.nickname || u.first_name).join(", ")})`
                                : memberIds.length > 0
                                ? `มีพนักงาน ${memberIds.length} คน (พักรับทั้งหมด)`
                                : "ยังไม่ได้เพิ่มพนักงานเข้าแบรนด์นี้"}
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => patchParams({ brand: b.slug })}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800/60 bg-blue-50/60 dark:bg-blue-950/30 hover:bg-blue-100 text-blue-700 dark:text-blue-300 text-xs font-medium cursor-pointer transition-colors shrink-0"
                        >
                          <span>ตั้งค่าแบรนด์นี้ →</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
            )
          )}
        </div>
      </div>

      {showAddToBrandModal && selectedBrandSlug !== 'all' && (() => {
        const activeBrandObj = brandOptions.find((b) => b.slug === selectedBrandSlug);
        const brandLabel = activeBrandObj?.label || selectedBrandSlug.toUpperCase();
        const notInBrandStaff = staffWithChatAccess.filter((u) => {
          const cfg = config.agent_weights?.[u.id];
          const brands = (cfg?.allowed_brands || []).map(normalizeBrandSlug).filter(Boolean);
          if (brands.length > 0) return !brands.includes(selectedBrandSlug);
          return cfg?.is_paused ?? true;
        });

        const handleAddStaffToBrand = (userId: string) => {
          setConfig((prev) => {
            const existing = prev.agent_weights?.[userId] || {
              weight: 1,
              max_active_chats: 0,
              is_paused: false,
              allowed_brands: [],
            };
            const curBrands = (existing.allowed_brands || []).map(normalizeBrandSlug).filter(Boolean);
            const nextBrands = curBrands.includes(selectedBrandSlug)
              ? curBrands
              : [...curBrands, selectedBrandSlug];
            return {
              ...prev,
              agent_weights: {
                ...(prev.agent_weights || {}),
                [userId]: {
                  ...existing,
                  is_paused: false,
                  allowed_brands: nextBrands,
                },
              },
            };
          });
        };

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowAddToBrandModal(false);
            }}
          >
            <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-zinc-100">
                    เพิ่มผู้รับแชทเข้า {brandLabel}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    เลือกพนักงานเพื่อเปิดรับแชทเฉพาะแบรนด์นี้ (อย่าลืมกด "บันทึก" หลังเลือกเสร็จ)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAddToBrandModal(false)}
                  className="px-2 py-1 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  ปิด
                </button>
              </div>
              <div className="p-3 max-h-80 overflow-y-auto space-y-1.5">
                {notInBrandStaff.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-400">
                    พนักงานที่มีสิทธิ์ทุกคนอยู่ในแบรนด์นี้แล้ว
                  </div>
                ) : (
                  notInBrandStaff.map((u) => (
                    <div
                      key={u.id}
                      className="flex items-center justify-between px-3 py-2 rounded-xl border border-slate-100 dark:border-zinc-800 hover:bg-slate-50 dark:hover:bg-zinc-800/50"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <StaffAvatar url={u.avatar_url} name={u.nickname || u.first_name} size={28} />
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-800 dark:text-zinc-100 truncate">
                            {u.first_name} {u.nickname ? `(${u.nickname})` : ''}
                          </div>
                          <div className="text-[10.5px] text-slate-400 truncate">
                            {u.position || u.department || u.email}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleAddStaffToBrand(u.id)}
                        className="px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-600 text-blue-600 hover:text-white text-[11px] font-semibold transition-all cursor-pointer shrink-0"
                      >
                        + เพิ่ม
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {showDistributionModal && (
        <ChatDistributionModal
          isOpen={showDistributionModal}
          onClose={() => setShowDistributionModal(false)}
          onSuccess={() => {
            void loadData();
          }}
          initialMode={distributionLaunchMode}
        />
      )}

      {showRedistributeModal && (
        <ChatRedistributeModal
          isOpen={showRedistributeModal}
          onClose={() => setShowRedistributeModal(false)}
          users={users}
          staffWithChatAccess={staffWithChatAccess}
          accessUsers={accessUsers}
          systemConfig={config}
          brandOptions={brandOptions}
          activeCounts={workload.activeCounts}
          epochCounts={workload.epochCounts}
          onCompleted={(summary) => {
            showNotification(
              `ดำเนินการสำเร็จ ${summary.updatedCount} เคส (จ่ายให้ผู้รับ ${summary.assignedCount} • ว่าง ${summary.unassignedCount})`
            );
            void loadData();
          }}
        />
      )}
    </form>
  );
}
