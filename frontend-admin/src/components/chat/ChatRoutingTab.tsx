import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  UserCheck,
  Search,
  Plus,
  Trash2,
  Check,
  RefreshCw,
  X,
  AlertCircle,
  ArrowLeft,
  ArrowRight,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { fetchUsers } from '../../services/adminApi';
import {
  fetchChatCareGroups,
  saveChatCareGroups,
  upsertExclusiveCareGroup,
  fetchChatAccessUsers,
  fetchChatSystemConfig,
  saveChatSystemConfig,
  getChannelBrandOptions,
  getConversationAgentIds,
  detectAutoCareGroups,
  buildAutoGroupDefaultName,
  getSortedChatStaff,
  assignConversation,
} from '../../services/chatRoutingService';
import type {
  ChatCareGroup,
  ChatSystemConfig,
  User,
  ChatConversation,
  ChatAccessUser,
  ChatChannel,
} from '../../types';
import { avatarUrl } from '../tasks/taskUtils';
import { LineIcon, FacebookIcon, InstagramIcon } from '../../pages/ChatSettings';
import BrandLockSelector from './BrandLockSelector';
import { useQueryParams, useDebouncedUrlSearch } from '../../utils/urlParams';

const BRAND_PRESETS: Record<string, { label: string; shortLabel: string; bg: string }> = {
  terrahome: { label: 'Terra Home Studio', shortLabel: 'TERRA', bg: '#B45309' },
  zenslab: { label: 'Zenslab by Woodden', shortLabel: 'ZENSLAB', bg: '#065F46' },
  emberandash: { label: 'Ember and Ash', shortLabel: 'EMBER', bg: '#9A3412' },
  wallcraft: { label: 'Wallcraft Thailand', shortLabel: 'WALLCRAFT', bg: '#1E3A8A' },
};

function getBrandDisplay(brandSlug?: string, channelsList?: ChatChannel[]) {
  const raw = (brandSlug || 'terrahome').toLowerCase().trim();
  const slug = raw.replace(/[^a-z0-9]/g, '');
  const matchedChannel = channelsList?.find((c) => c.brand_slug.toLowerCase().replace(/[^a-z0-9]/g, '') === slug);
  const preset =
    BRAND_PRESETS[slug] ||
    Object.entries(BRAND_PRESETS).find(([k]) => slug.includes(k) || k.includes(slug))?.[1];

  return {
    label: matchedChannel?.brand_name || preset?.label || brandSlug?.toUpperCase() || 'ทั่วไป',
    shortLabel: preset?.shortLabel || matchedChannel?.brand_name?.slice(0, 10) || brandSlug?.toUpperCase() || 'ทั่วไป',
    bg: preset?.bg || '#374151',
    logo: matchedChannel?.brand_logo || null,
  };
}

function StaffAvatarImg({ url, name, size = 28 }: { url?: string | null; name: string; size?: number }) {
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
        fontSize: size <= 22 ? '0.65rem' : '0.78rem',
        flexShrink: 0,
      }}
    >
      {(name || 'U').charAt(0).toUpperCase()}
    </div>
  );
}

function CustomerAvatarWithBadge({
  conv,
  size = 34,
}: {
  conv: ChatConversation;
  size?: number;
}) {
  const isLine = conv.platform === 'line';
  const isIg = conv.platform === 'instagram';
  const avatarBg = isLine ? '#D1FAE5' : isIg ? '#FCE7F3' : '#DBEAFE';
  const avatarColor = isLine ? '#065F46' : isIg ? '#9D174D' : '#1E40AF';

  return (
    <div style={{ position: 'relative', flexShrink: 0 }}>
      <div
        style={{
          width: `${size}px`,
          height: `${size}px`,
          borderRadius: '50%',
          background: avatarBg,
          color: avatarColor,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontWeight: 700,
          fontSize: size <= 24 ? '0.65rem' : size <= 30 ? '0.75rem' : '0.85rem',
          overflow: 'hidden',
          boxShadow: '0 1px 2px rgba(0,0,0,0.08)',
        }}
      >
        {conv.customer_avatar ? (
          <img
            src={avatarUrl(conv.customer_avatar) || conv.customer_avatar}
            alt=""
            referrerPolicy="no-referrer"
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          conv.customer_name.charAt(0).toUpperCase() || 'C'
        )}
      </div>

      <span
        style={{
          position: 'absolute',
          bottom: '-2px',
          right: '-2px',
          width: size <= 24 ? '12px' : '15px',
          height: size <= 24 ? '12px' : '15px',
          borderRadius: '50%',
          background: '#ffffff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          border: '1.5px solid #ffffff',
          boxShadow: '0 1px 2px rgba(0,0,0,0.2)',
          overflow: 'hidden',
          zIndex: 2,
        }}
      >
        {isLine ? (
          <LineIcon size={size <= 24 ? 8 : 10} />
        ) : isIg ? (
          <InstagramIcon size={size <= 24 ? 8 : 10} />
        ) : (
          <FacebookIcon size={size <= 24 ? 8 : 10} />
        )}
      </span>
    </div>
  );
}

const GROUP_AVATAR_PRESETS = [
  { url: '/group-default.jpg', label: 'ฟ้าพาสเทล' },
  { url: '/group-botanical.jpg', label: 'เขียวมินต์' },
  { url: '/group-cats.jpg', label: 'ครีมอบอุ่น' },
  { url: '/group-planes.jpg', label: 'ม่วงลาเวนเดอร์' },
];

interface DisplayChatGroup {
  id: string;
  name: string; // Empty string if unnamed Auto-Group
  avatarUrl?: string;
  isAuto: boolean;
  isIncludedInRouting: boolean;
  customerIds: string[];
  agentIds: string[];
  allowedBrands?: string[];
}

interface DisplayIndividualAgent {
  user: User;
  customers: ChatConversation[];
  allowedBrands: string[];
  isPaused: boolean;
  weight: number;
  maxActiveChats: number;
}

interface ChatRoutingTabProps {
  onNavigateToAccess?: () => void;
}

export default function ChatRoutingTab(_props: ChatRoutingTabProps) {
  const [careGroups, setCareGroups] = useState<ChatCareGroup[]>([]);
  const [systemConfig, setSystemConfig] = useState<ChatSystemConfig | null>(null);
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [channels, setChannels] = useState<ChatChannel[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [accessUsers, setAccessUsers] = useState<ChatAccessUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [successToast, setSuccessToast] = useState<string | null>(null);

  // Modal State
  const [showModal, setShowModal] = useState(false);
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create');
  const [modalStep, setModalStep] = useState<1 | 2>(1);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingIsAuto, setEditingIsAuto] = useState(false);
  const [prevCustomerIds, setPrevCustomerIds] = useState<string[]>([]);

  const [formName, setFormName] = useState('');
  const [formAvatarUrl, setFormAvatarUrl] = useState('/group-default.jpg');
  const [formCustomerIds, setFormCustomerIds] = useState<string[]>([]);
  const [formAgentIds, setFormAgentIds] = useState<string[]>([]);
  const [formAllowedBrands, setFormAllowedBrands] = useState<string[]>([]);
  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState('');

  // Modal Search Filters
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerFilter, setCustomerFilter] = useState<'all' | 'unassigned' | 'selected'>('all');
  const [agentSearch, setAgentSearch] = useState('');

  // List Filter & Inline Rename State (persisted in URL search params)
  const { patchParams, getEnumParam } = useQueryParams();
  const {
    value: listSearch,
    setValue: setListSearch,
    flush: flushListSearch,
    clear: clearListSearch,
  } = useDebouncedUrlSearch('q', 150);
  const listFilter = getEnumParam('filter', ['all', 'named', 'auto'] as const, 'all');
  const viewMode = getEnumParam('view', ['all', 'groups', 'agents'] as const, 'all');
  const setViewMode = useCallback(
    (val: 'all' | 'groups' | 'agents') => patchParams({ view: val === 'all' ? null : val }),
    [patchParams]
  );
  const agentFilter = getEnumParam('agent_filter', ['all', 'has_customers', 'no_customers'] as const, 'all');

  // Individual Agent Assignment Modal State
  const [showAgentModal, setShowAgentModal] = useState(false);
  const [selectedAgentUser, setSelectedAgentUser] = useState<User | null>(null);
  const [agentFormCustomerIds, setAgentFormCustomerIds] = useState<string[]>([]);
  const [agentPrevCustomerIds, setAgentPrevCustomerIds] = useState<string[]>([]);
  const [agentCustomerFilter, setAgentCustomerFilter] = useState<'assigned' | 'unassigned' | 'all'>('assigned');
  const [agentCustomerSearch, setAgentCustomerSearch] = useState('');
  const [agentFormSaving, setAgentFormSaving] = useState(false);
  const [agentFormError, setAgentFormError] = useState('');

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [savedCareGroups, sysCfg, userList, accessList, convsRes, chRes] = await Promise.all([
        fetchChatCareGroups(),
        fetchChatSystemConfig(),
        fetchUsers().catch(() => []),
        fetchChatAccessUsers().catch(() => []),
        supabase
          .from('chat_conversations')
          .select('*')
          .order('last_message_at', { ascending: false })
          .limit(300),
        supabase
          .from('chat_channels')
          .select('*')
          .order('created_at', { ascending: true }),
      ]);

      setCareGroups(savedCareGroups);
      setSystemConfig(sysCfg);
      setUsers(userList);
      setAccessUsers(accessList);
      setConversations((convsRes.data || []) as ChatConversation[]);
      setChannels((chRes.data || []) as ChatChannel[]);
    } catch (err: any) {
      console.error('Failed to load chat groups data:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const showNotification = (msg: string) => {
    setSuccessToast(msg);
    setTimeout(() => setSuccessToast(null), 3500);
  };

  // Permitted staff (sales first, Super Admins at the bottom)
  const chatStaffUsers = useMemo(() => getSortedChatStaff(users, accessUsers), [users, accessUsers]);

  // Combine saved care groups + ad-hoc groups + automatically detected multi-caretaker teams
  const displayGroups = useMemo<DisplayChatGroup[]>(() => {
    const result: DisplayChatGroup[] = [];
    const { unsavedAutoGroups, extraCustomersBySavedAutoGroupId, adhocGroups } = detectAutoCareGroups(
      conversations,
      careGroups,
      users
    );

    // 1. Saved care groups (named groups or promoted is_auto groups)
    careGroups.forEach((grp) => {
      const linkedConvs = conversations.filter((c) => {
        const liveGid = c.metadata?.assigned_group_id;
        if (liveGid) return liveGid === grp.id;
        return grp.customer_ids.includes(c.id);
      });
      const extraIds = extraCustomersBySavedAutoGroupId[grp.id] || [];
      const customerIds = Array.from(new Set([...linkedConvs.map((c) => c.id), ...extraIds]));
      const isAuto = Boolean(grp.is_auto);
      const isIncluded = !(systemConfig?.group_weights?.[grp.id]?.is_paused ?? false);

      result.push({
        id: grp.id,
        name: isAuto ? '' : grp.name,
        avatarUrl: grp.avatar_url,
        isAuto,
        isIncludedInRouting: isIncluded,
        customerIds,
        agentIds: grp.agent_ids || [],
        allowedBrands: grp.allowed_brands || [],
      });
    });

    // 2. Conversations with explicit assigned_group_id/name not yet in chat_care_groups
    adhocGroups.forEach((val) => {
      result.push({
        id: val.id,
        name: val.name,
        isAuto: false,
        isIncludedInRouting: false,
        customerIds: val.customerIds,
        agentIds: val.agentIds,
      });
    });

    // 3. Unsaved Auto-Groups (default: dimmed & NOT counted in random routing until ticked)
    unsavedAutoGroups.forEach((val) => {
      result.push({
        id: val.id,
        name: '',
        isAuto: true,
        isIncludedInRouting: false,
        customerIds: val.customerIds,
        agentIds: val.agentIds,
      });
    });

    return result;
  }, [careGroups, conversations, users, systemConfig]);

  // Calculate individual caretakers (single sales agent assigned without group)
  const displayAgents = useMemo<DisplayIndividualAgent[]>(() => {
    return chatStaffUsers
      .map((u) => {
        const singleCustomers = conversations.filter((c) => {
          if (c.metadata?.assigned_group_id) return false;
          const agentIds = getConversationAgentIds(c);
          if (agentIds.length === 1 && agentIds[0] === u.id) return true;
          if (agentIds.length === 0 && c.assigned_to === u.id) return true;
          return false;
        });

        const weightCfg = systemConfig?.agent_weights?.[u.id];
        return {
          user: u,
          customers: singleCustomers,
          allowedBrands: weightCfg?.allowed_brands || [],
          isPaused: weightCfg?.is_paused ?? false,
          weight: weightCfg?.weight ?? 1,
          maxActiveChats: weightCfg?.max_active_chats ?? 0,
        };
      })
      .sort((a, b) => {
        if (b.customers.length !== a.customers.length) {
          return b.customers.length - a.customers.length;
        }
        return (a.user.first_name || '').localeCompare(b.user.first_name || '');
      });
  }, [chatStaffUsers, conversations, systemConfig]);

  const handleOpenAgentModal = (item: DisplayIndividualAgent) => {
    setSelectedAgentUser(item.user);
    const cIds = item.customers.map((c) => c.id);
    setAgentFormCustomerIds(cIds);
    setAgentPrevCustomerIds(cIds);
    setAgentCustomerFilter('assigned');
    setAgentCustomerSearch('');
    setAgentFormError('');
    setShowAgentModal(true);
  };

  const toggleAgentCustomer = (convId: string) => {
    setAgentFormCustomerIds((prev) =>
      prev.includes(convId) ? prev.filter((id) => id !== convId) : [...prev, convId]
    );
  };

  const handleSaveAgentCustomers = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!selectedAgentUser) return;
    setAgentFormSaving(true);
    setAgentFormError('');
    try {
      const toAdd = agentFormCustomerIds.filter((id) => !agentPrevCustomerIds.includes(id));
      const toRemove = agentPrevCustomerIds.filter((id) => !agentFormCustomerIds.includes(id));

      const agentName = `${selectedAgentUser.first_name} ${selectedAgentUser.last_name}`.trim();
      const agentAvatar = selectedAgentUser.avatar_url || null;

      await Promise.all(
        toAdd.map((convId) =>
          assignConversation(convId, {
            id: selectedAgentUser.id,
            name: agentName,
            avatar: agentAvatar,
            groupId: null,
            groupName: null,
            assignedAgentIds: [selectedAgentUser.id],
          })
        )
      );

      await Promise.all(
        toRemove.map((convId) =>
          assignConversation(convId, {
            id: null,
            name: null,
            avatar: null,
            groupId: null,
            groupName: null,
            assignedAgentIds: [],
          })
        )
      );

      await loadData();
      setShowAgentModal(false);
      showNotification(
        `บันทึกการมอบหมายลูกค้าให้ ${selectedAgentUser.first_name} ${selectedAgentUser.nickname ? `(${selectedAgentUser.nickname})` : ''} เรียบร้อยแล้ว (เพิ่ม ${toAdd.length}, ถอด ${toRemove.length})`
      );
    } catch (err: any) {
      console.error('Failed to assign customers to agent:', err);
      setAgentFormError(err.message || 'ไม่สามารถบันทึกการมอบหมายได้');
    } finally {
      setAgentFormSaving(false);
    }
  };

  // Open Create Modal
  const handleOpenCreate = () => {
    setModalMode('create');
    setModalStep(1);
    setEditingGroupId(null);
    setEditingIsAuto(false);
    setPrevCustomerIds([]);
    setFormName('');
    setFormAvatarUrl('/group-default.jpg');
    setFormCustomerIds([]);
    setFormAgentIds([]);
    setFormAllowedBrands([]);
    setFormError('');
    setCustomerSearch('');
    setCustomerFilter('all');
    setAgentSearch('');
    setShowModal(true);
  };

  // Open Edit / Name Modal
  const handleOpenEdit = (grp: DisplayChatGroup) => {
    setModalMode('edit');
    setModalStep(1);
    setEditingGroupId(grp.id);
    setEditingIsAuto(grp.isAuto);
    setPrevCustomerIds(grp.customerIds);
    setFormName(grp.name);
    setFormAvatarUrl(grp.avatarUrl || '/group-default.jpg');
    setFormCustomerIds(grp.customerIds);
    setFormAgentIds(grp.agentIds);
    setFormAllowedBrands(grp.allowedBrands || []);
    setFormError('');
    setCustomerSearch('');
    setCustomerFilter('all');
    setAgentSearch('');
    setShowModal(true);
  };

  const toggleCustomer = (convId: string) => {
    setFormCustomerIds((prev) =>
      prev.includes(convId) ? prev.filter((id) => id !== convId) : [...prev, convId]
    );
  };

  const toggleAgent = (userId: string) => {
    setFormAgentIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  // Shared persistence helper for both Modal Save and Inline Rename
  const persistGroup = async (opts: {
    mode: 'create' | 'edit';
    existingGroupId: string | null;
    isAuto: boolean;
    name: string;
    avatarUrl?: string;
    customerIds: string[];
    prevIds: string[];
    agentIds: string[];
    allowedBrands?: string[];
  }) => {
    const trimmedName = opts.name.trim();
    const isBecomingNamed = trimmedName.length > 0;
    const existsInCare = opts.existingGroupId ? careGroups.some((g) => g.id === opts.existingGroupId) : false;
    const newId = () => 'cgrp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const targetGroupId =
      opts.mode === 'create'
        ? newId()
        : opts.isAuto && isBecomingNamed && !existsInCare
        ? newId()
        : opts.existingGroupId!;

    const agentNames = opts.agentIds
      .map((id) => users.find((u) => u.id === id))
      .filter((u): u is User => !!u)
      .map((u) => u.first_name);

    await Promise.all(
      opts.customerIds.map(async (convId) => {
        const primaryUser = users.find((u) => u.id === opts.agentIds[0]);
        await assignConversation(convId, {
          id: opts.agentIds[0] || null,
          name: isBecomingNamed ? trimmedName : agentNames.join(', '),
          avatar: primaryUser?.avatar_url,
          groupId: isBecomingNamed ? targetGroupId : null,
          groupName: isBecomingNamed ? trimmedName : null,
          assignedAgentIds: opts.agentIds,
        });
      })
    );

    const removedCustomerIds = opts.prevIds.filter((id) => !opts.customerIds.includes(id));
    await Promise.all(
      removedCustomerIds.map(async (convId) => {
        const conv = conversations.find((c) => c.id === convId);
        const remainingIds = getConversationAgentIds(conv);
        const primaryUser = users.find((u) => u.id === remainingIds[0]);
        await assignConversation(convId, {
          id: remainingIds[0] || null,
          name: primaryUser ? primaryUser.first_name : null,
          groupId: null,
          groupName: null,
          assignedAgentIds: remainingIds,
        });
      })
    );

    if (isBecomingNamed || existsInCare) {
      const resolvedName = isBecomingNamed ? trimmedName : buildAutoGroupDefaultName(opts.agentIds, users);
      const updatedCareGroups = upsertExclusiveCareGroup(careGroups, {
        id: targetGroupId,
        name: resolvedName,
        customerIds: opts.customerIds,
        agentIds: opts.agentIds,
        allowedBrands: opts.allowedBrands,
        avatarUrl: opts.avatarUrl,
        isAuto: isBecomingNamed ? false : true,
      });
      await saveChatCareGroups(updatedCareGroups);

      // Sync group's brand lock into chat_system_config.group_weights
      if (opts.allowedBrands !== undefined) {
        const sysCfg = await fetchChatSystemConfig();
        const prevEntry = sysCfg.group_weights?.[targetGroupId] || {
          weight: 1,
          max_active_chats: 0,
          is_paused: false,
        };
        await saveChatSystemConfig({
          ...sysCfg,
          group_weights: {
            ...(sysCfg.group_weights || {}),
            [targetGroupId]: {
              ...prevEntry,
              allowed_brands: opts.allowedBrands,
            },
          },
        });
      }
    } else {
      // Ensure customers saved into an unnamed Auto-Group do not linger in an old named group's customer_ids
      const movedSet = new Set(opts.customerIds);
      const nowIso = new Date().toISOString();
      let changed = false;
      const cleaned = careGroups.map((g) => {
        const filtered = (g.customer_ids || []).filter((cid) => !movedSet.has(cid));
        if (filtered.length !== (g.customer_ids || []).length) {
          changed = true;
          return { ...g, customer_ids: filtered, updated_at: nowIso };
        }
        return g;
      });
      if (changed) {
        await saveChatCareGroups(cleaned);
      }
    }

    await loadData();
    showNotification(
      isBecomingNamed
        ? `บันทึกกลุ่ม "${trimmedName}" เรียบร้อยแล้ว`
        : 'อัปเดตกลุ่มดูแลลูกค้าเรียบร้อยแล้ว'
    );
  };

  // Validate Step 1 (Group Info + Sales Agents)
  const validateStep1 = (): boolean => {
    const trimmedName = formName.trim();
    if (!editingIsAuto && !trimmedName) {
      setFormError('กรุณาระบุชื่อกลุ่มแชทให้เรียบร้อยก่อนดำเนินการต่อ');
      return false;
    }
    if (formAgentIds.length === 0) {
      setFormError('กรุณาเลือกเซลล์ผู้ดูแลอย่างน้อย 1 ท่านก่อนดำเนินการต่อ');
      return false;
    }
    setFormError('');
    return true;
  };

  const handleNextStep = (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (validateStep1()) {
      setModalStep(2);
    }
  };

  // Save Group from Modal
  const handleSaveGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (modalStep === 1) {
      handleNextStep();
      return;
    }

    const trimmedName = formName.trim();
    if (!validateStep1()) {
      setModalStep(1);
      return;
    }
    if (!trimmedName && formCustomerIds.length === 0) {
      setFormError('กรุณาระบุชื่อกลุ่มแชท หรือเลือกลูกค้าเข้ากลุ่มอย่างน้อย 1 ราย');
      return;
    }

    try {
      setFormSaving(true);
      setFormError('');
      await persistGroup({
        mode: modalMode,
        existingGroupId: editingGroupId,
        isAuto: editingIsAuto,
        name: trimmedName,
        avatarUrl: formAvatarUrl,
        customerIds: formCustomerIds,
        prevIds: prevCustomerIds,
        agentIds: formAgentIds,
        allowedBrands: formAllowedBrands,
      });
      setShowModal(false);
    } catch (err: any) {
      setFormError(err.message || 'เกิดข้อผิดพลาดในการบันทึกกลุ่ม');
    } finally {
      setFormSaving(false);
    }
  };

  // Disband / Delete Group
  const handleDeleteGroup = async (grp: DisplayChatGroup) => {
    const label = grp.name || 'กลุ่มอัตโนมัติ (ยังไม่มีชื่อ)';
    if (!window.confirm(`ต้องการยุบ "${label}" และถอดการจัดกลุ่มออกจากลูกค้าในกลุ่มนี้ใช่หรือไม่?`)) return;

    try {
      await Promise.all(
        grp.customerIds.map(async (convId) => {
          await assignConversation(convId, {
            id: null,
            name: null,
            groupId: null,
            groupName: null,
            assignedAgentIds: [],
          });
        })
      );

      const existsInCare = careGroups.some((g) => g.id === grp.id);
      if (existsInCare) {
        const nextGroups = careGroups.filter((g) => g.id !== grp.id);
        await saveChatCareGroups(nextGroups);
      }
      if (systemConfig?.group_weights?.[grp.id]) {
        const nextGroupWeights = { ...(systemConfig.group_weights || {}) };
        delete nextGroupWeights[grp.id];
        await saveChatSystemConfig({ ...systemConfig, group_weights: nextGroupWeights });
      }

      await loadData();
      showNotification(`ยุบกลุ่ม "${label}" เรียบร้อยแล้ว`);
    } catch (err: any) {
      alert('ไม่สามารถลบกลุ่มได้: ' + (err.message || 'Unknown error'));
    }
  };

  const hasCustomerCaretaker = useCallback(
    (c: ChatConversation) =>
      Boolean(c.metadata?.assigned_group_id) ||
      Boolean(c.metadata?.assigned_group_name) ||
      getConversationAgentIds(c).length > 0,
    []
  );

  const unassignedCustomerCount = useMemo(
    () => conversations.filter((c) => !hasCustomerCaretaker(c)).length,
    [conversations, hasCustomerCaretaker]
  );

  // Filtered customers for modal picker (unassigned customers ALWAYS appear first)
  const filteredCustomers = useMemo(() => {
    let list = [...conversations].sort(
      (a, b) => Number(hasCustomerCaretaker(a)) - Number(hasCustomerCaretaker(b))
    );
    if (customerFilter === 'unassigned') {
      list = list.filter((c) => !hasCustomerCaretaker(c));
    } else if (customerFilter === 'selected') {
      list = list.filter((c) => formCustomerIds.includes(c.id));
    }
    const q = customerSearch.toLowerCase().trim();
    if (!q) return list;
    return list.filter((c) => {
      const cName = (c.customer_name || '').toLowerCase();
      const bName = (c.brand || '').toLowerCase();
      const gName = (c.metadata?.assigned_group_name || '').toLowerCase();
      return cName.includes(q) || bName.includes(q) || gName.includes(q);
    });
  }, [conversations, customerFilter, formCustomerIds, customerSearch, hasCustomerCaretaker]);

  // Filtered sales staff for modal picker
  const filteredStaff = useMemo(() => {
    const q = agentSearch.toLowerCase().trim();
    if (!q) return chatStaffUsers;
    return chatStaffUsers.filter((u) => {
      const name = `${u.first_name} ${u.last_name} ${u.nickname || ''}`.toLowerCase();
      const dept = (u.department || u.position || '').toLowerCase();
      return name.includes(q) || dept.includes(q);
    });
  }, [chatStaffUsers, agentSearch]);

  // Filtered groups for compact list display
  const filteredDisplayGroups = useMemo(() => {
    let list = displayGroups;
    if (listFilter === 'named') {
      list = list.filter((g) => !g.isAuto && Boolean(g.name?.trim()));
    } else if (listFilter === 'auto') {
      list = list.filter((g) => g.isAuto || !g.name?.trim());
    }
    const q = listSearch.toLowerCase().trim();
    if (!q) return list;
    return list.filter((grp) => {
      if (grp.name.toLowerCase().includes(q)) return true;
      const hasCust = conversations.some(
        (c) =>
          grp.customerIds.includes(c.id) &&
          ((c.customer_name || '').toLowerCase().includes(q) || (c.brand || '').toLowerCase().includes(q))
      );
      if (hasCust) return true;
      const hasAgent = users.some(
        (u) =>
          grp.agentIds.includes(u.id) &&
          `${u.first_name || ''} ${u.last_name || ''} ${u.nickname || ''}`.toLowerCase().includes(q)
      );
      return hasAgent;
    });
  }, [displayGroups, listFilter, listSearch, conversations, users]);

  // Filtered individual agents for compact list display
  const filteredDisplayAgents = useMemo(() => {
    let list = displayAgents;
    if (agentFilter === 'has_customers') {
      list = list.filter((a) => a.customers.length > 0);
    } else if (agentFilter === 'no_customers') {
      list = list.filter((a) => a.customers.length === 0);
    }
    const q = listSearch.toLowerCase().trim();
    if (!q) return list;
    return list.filter((item) => {
      const u = item.user;
      const fullName = `${u.first_name || ''} ${u.last_name || ''} ${u.nickname || ''}`.toLowerCase();
      const dept = (u.department || u.position || '').toLowerCase();
      if (fullName.includes(q) || dept.includes(q)) return true;
      return item.customers.some((c) => {
        const cName = (c.customer_name || '').toLowerCase();
        const bName = (c.brand || '').toLowerCase();
        return cName.includes(q) || bName.includes(q);
      });
    });
  }, [displayAgents, agentFilter, listSearch]);

  // Filtered customers for individual agent assignment modal
  const filteredAgentCustomers = useMemo(() => {
    let list = [...conversations].sort((a, b) => {
      const aSelected = agentFormCustomerIds.includes(a.id);
      const bSelected = agentFormCustomerIds.includes(b.id);
      if (aSelected !== bSelected) return aSelected ? -1 : 1;
      return Number(hasCustomerCaretaker(a)) - Number(hasCustomerCaretaker(b));
    });

    if (agentCustomerFilter === 'assigned') {
      list = list.filter((c) => agentFormCustomerIds.includes(c.id));
    } else if (agentCustomerFilter === 'unassigned') {
      list = list.filter((c) => !hasCustomerCaretaker(c) || agentFormCustomerIds.includes(c.id));
    }

    const q = agentCustomerSearch.toLowerCase().trim();
    if (!q) return list;
    return list.filter((c) => {
      const cName = (c.customer_name || '').toLowerCase();
      const bName = (c.brand || '').toLowerCase();
      return cName.includes(q) || bName.includes(q);
    });
  }, [conversations, agentCustomerFilter, agentFormCustomerIds, agentCustomerSearch, hasCustomerCaretaker]);

  return (
    <div className="space-y-3">
      {/* Toast Notification */}
      {successToast && (
        <div className="fixed top-5 right-5 z-[9999] bg-emerald-600 text-white px-4 py-2.5 rounded-xl shadow-lg flex items-center gap-2 text-xs font-bold animate-fadeIn">
          <Check size={16} />
          <span>{successToast}</span>
        </div>
      )}

      {/* Single Clean Card Toolbar + Flat List */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200/90 dark:border-zinc-800 rounded-xl overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-100 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 flex-1 flex-wrap">
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={listSearch}
                onChange={(e) => setListSearch(e.target.value)}
                onBlur={flushListSearch}
                placeholder="ค้นหากลุ่ม, ชื่อพนักงาน, ลูกค้า..."
                className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-slate-50/70 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 text-xs text-slate-800 dark:text-zinc-100 outline-none focus:border-blue-500"
              />
              {listSearch && (
                <button
                  type="button"
                  onClick={clearListSearch}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            <select
              value={viewMode}
              onChange={(e) => setViewMode(e.target.value as 'all' | 'groups' | 'agents')}
              className="px-2.5 py-1.5 bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 rounded-lg text-xs text-slate-700 dark:text-zinc-200 focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              <option value="all">ทั้งหมด ({displayGroups.length + displayAgents.length})</option>
              <option value="groups">รายกลุ่ม ({displayGroups.length})</option>
              <option value="agents">รายบุคคล ({displayAgents.length})</option>
            </select>
          </div>

          <button
            type="button"
            onClick={handleOpenCreate}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0"
          >
            <Plus size={14} />
            <span>สร้างกลุ่ม</span>
          </button>
        </div>

        {loading ? (
          <div className="py-12 text-center text-slate-400">
            <RefreshCw size={20} className="animate-spin mx-auto mb-2 text-blue-600" />
            <p className="text-xs">กำลังโหลดข้อมูล...</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-zinc-800">
            {/* Groups Rows */}
            {(viewMode === 'all' || viewMode === 'groups') && filteredDisplayGroups.map((grp) => {
              const groupCustomers = conversations.filter((c) => grp.customerIds.includes(c.id));
              const groupAgents = users.filter((u) => grp.agentIds.includes(u.id));
              const title = grp.name?.trim() || (grp.isAuto ? 'กลุ่มอัตโนมัติ' : 'กลุ่มไม่มีชื่อ');
              return (
                <div
                  key={grp.id}
                  className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-zinc-800/30 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <img
                      src={grp.avatarUrl || '/group-default.jpg'}
                      alt={title}
                      className="w-8 h-8 rounded-full object-cover shrink-0 border border-slate-200/80 dark:border-zinc-700"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                          {title}
                        </span>
                        <span className="px-1.5 py-0.2 rounded bg-slate-100 dark:bg-zinc-800 text-[10px] font-medium text-slate-600 dark:text-zinc-300">
                          กลุ่ม · {groupAgents.length} คน
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-400 truncate mt-0.5">
                        {groupAgents.length > 0 && (
                          <div className="flex -space-x-1 shrink-0">
                            {groupAgents.slice(0, 4).map((ag) => (
                              <div key={ag.id} className="rounded-full ring-1 ring-white dark:ring-zinc-900">
                                <StaffAvatarImg url={ag.avatar_url} name={ag.first_name} size={14} />
                              </div>
                            ))}
                          </div>
                        )}
                        <span className="truncate">
                          {groupAgents.map((a) => a.nickname || a.first_name).join(', ') || 'ยังไม่มีเซลล์'} · {groupCustomers.length} ลูกค้า
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(grp)}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 text-xs font-medium text-slate-700 dark:text-zinc-200 cursor-pointer"
                    >
                      จัดการ
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteGroup(grp)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                      title="ลบกลุ่ม"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              );
            })}

            {/* Individual Agent Rows */}
            {(viewMode === 'all' || viewMode === 'agents') && filteredDisplayAgents.map((item) => {
              const u = item.user;
              return (
                <div
                  key={u.id}
                  className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-zinc-800/30 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <StaffAvatarImg url={u.avatar_url} name={u.first_name} size={30} />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-900 dark:text-zinc-100 truncate">
                        {u.first_name}
                        {u.nickname && <span className="text-slate-400 font-normal ml-1">({u.nickname})</span>}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {[
                          u.department || u.position || 'ทีมขาย',
                          item.allowedBrands.length > 0
                            ? item.allowedBrands.map((b) => getBrandDisplay(b, channels).shortLabel).join(', ')
                            : 'ทุกแบรนด์',
                          `${item.customers.length} ลูกค้า`,
                        ].join(' · ')}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleOpenAgentModal(item)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 text-xs font-medium text-slate-700 dark:text-zinc-200 cursor-pointer shrink-0"
                  >
                    <UserCheck size={12} className="text-slate-500" />
                    <span>จัดการลูกค้า</span>
                  </button>
                </div>
              );
            })}

            {((viewMode === 'groups' && filteredDisplayGroups.length === 0) ||
              (viewMode === 'agents' && filteredDisplayAgents.length === 0) ||
              (viewMode === 'all' && filteredDisplayGroups.length === 0 && filteredDisplayAgents.length === 0)) && (
              <div className="py-10 text-center text-xs text-slate-400">
                ไม่พบข้อมูลที่ตรงกับคำค้นหา
              </div>
            )}
          </div>
        )}
      </div>

      {/* ================= MODAL: CREATE / EDIT CHAT GROUP ================= */}
      {showModal && (
        <div
          className="fixed inset-0 z-[9999] bg-black/40 flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !formSaving) setShowModal(false);
          }}
        >
          <form
            onSubmit={handleSaveGroup}
            className="w-full max-w-3xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl shadow-xl flex flex-col h-[86vh] max-h-[780px] overflow-hidden"
          >
            {/* Clean Modal Header + Step Indicator */}
            <div className="px-5 py-3.5 border-b border-slate-200/80 dark:border-zinc-800 shrink-0 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  {modalMode === 'create'
                    ? 'สร้างกลุ่มแชท'
                    : editingIsAuto
                    ? 'ตั้งชื่อและจัดการสมาชิกกลุ่ม'
                    : 'แก้ไขกลุ่มแชท'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  disabled={formSaving}
                  className="p-1 rounded-md hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>

              {/* 2-Step Wizard Bar */}
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100/80 dark:bg-zinc-800/80">
                <button
                  type="button"
                  onClick={() => {
                    setFormError('');
                    setModalStep(1);
                  }}
                  className={`py-1.5 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    modalStep === 1
                      ? 'bg-white dark:bg-zinc-900 text-blue-600 shadow-xs'
                      : 'text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center ${
                      modalStep === 1
                        ? 'bg-blue-600 text-white'
                        : 'bg-emerald-500 text-white'
                    }`}
                  >
                    {modalStep > 1 ? <Check size={11} strokeWidth={3} /> : '1'}
                  </span>
                  <span>ตั้งค่ากลุ่ม & เลือกเซลล์ ({formAgentIds.length})</span>
                </button>

                <button
                  type="button"
                  onClick={handleNextStep}
                  className={`py-1.5 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    modalStep === 2
                      ? 'bg-white dark:bg-zinc-900 text-blue-600 shadow-xs'
                      : 'text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center ${
                      modalStep === 2
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-300 dark:bg-zinc-700 text-slate-600 dark:text-zinc-300'
                    }`}
                  >
                    2
                  </span>
                  <span>เลือกลูกค้าเข้ากลุ่ม ({formCustomerIds.length})</span>
                </button>
              </div>
            </div>

            {/* ================= STEP 1: GROUP INFO + SALES AGENTS ================= */}
            {modalStep === 1 ? (
              <div className="flex-1 flex flex-col overflow-hidden">
                {/* Compact Group Info Strip: Name + Icon on Row 1, Brand on Row 2 */}
                <div className="px-5 py-3 border-b border-slate-200/80 dark:border-zinc-800 bg-slate-50/40 dark:bg-zinc-900/40 shrink-0 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                    <div className="flex-1 flex items-center gap-2 min-w-0">
                      <label className="text-xs font-semibold text-slate-700 dark:text-zinc-200 shrink-0">
                        ชื่อกลุ่ม {!editingIsAuto && <span className="text-red-500">*</span>}
                      </label>
                      <input
                        type="text"
                        placeholder="เช่น ทีมดูแล VIP, ลูกค้าโครงการบ้าน A..."
                        value={formName}
                        onChange={(e) => setFormName(e.target.value)}
                        className="flex-1 min-w-0 px-3 py-1.5 text-xs bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-lg focus:outline-none focus:border-blue-500 font-medium text-slate-900 dark:text-zinc-100"
                      />
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {GROUP_AVATAR_PRESETS.map((preset) => {
                        const selected = formAvatarUrl === preset.url;
                        return (
                          <button
                            key={preset.url}
                            type="button"
                            onClick={() => setFormAvatarUrl(preset.url)}
                            title={preset.label}
                            className={`relative rounded-full p-0.5 transition-all cursor-pointer ${
                              selected
                                ? 'ring-2 ring-blue-600 scale-105'
                                : 'opacity-70 hover:opacity-100 ring-1 ring-slate-200 dark:ring-zinc-700'
                            }`}
                          >
                            <img
                              src={preset.url}
                              alt={preset.label}
                              className="w-7 h-7 rounded-full object-cover"
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <BrandLockSelector
                    brands={getChannelBrandOptions(channels)}
                    selected={formAllowedBrands}
                    onChange={setFormAllowedBrands}
                    label="แบรนด์ที่ดูแล:"
                  />
                </div>

                {/* Full-Width Sales Agent Picker */}
                <div className="flex-1 px-5 py-3 flex flex-col overflow-hidden bg-white dark:bg-zinc-900">
                  <div className="pb-2.5 border-b border-slate-200/80 dark:border-zinc-800 flex items-center gap-3 shrink-0">
                    <div className="relative flex-1">
                      <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        value={agentSearch}
                        onChange={(e) => setAgentSearch(e.target.value)}
                        placeholder={`ค้นหาเซลล์ผู้ดูแล (${formAgentIds.length} คนที่เลือก)...`}
                        className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50/70 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-lg focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div className="flex items-center gap-2 text-xs shrink-0">
                      <button
                        type="button"
                        onClick={() => setFormAgentIds(chatStaffUsers.map((u) => u.id))}
                        className="text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
                      >
                        เลือกทั้งหมด
                      </button>
                      <span className="text-slate-300 dark:text-zinc-700">|</span>
                      <button
                        type="button"
                        onClick={() => setFormAgentIds([])}
                        className="text-slate-400 hover:text-red-500 font-medium cursor-pointer"
                      >
                        ล้าง
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto pt-1">
                    {filteredStaff.length === 0 ? (
                      <div className="py-12 text-center text-xs text-slate-400">
                        ไม่พบพนักงานตามคำค้นหา
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                        {filteredStaff.map((u) => {
                          const isSelected = formAgentIds.includes(u.id);
                          const isAdmin = u.role === 'admin';
                          return (
                            <div
                              key={u.id}
                              onClick={() => toggleAgent(u.id)}
                              className={`py-2.5 px-3 flex items-center justify-between gap-3 cursor-pointer select-none transition-colors rounded-xl ${
                                isSelected
                                  ? 'bg-blue-50/60 dark:bg-blue-950/20'
                                  : 'hover:bg-slate-50/80 dark:hover:bg-zinc-800/40'
                              }`}
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <div
                                  className={`w-4 h-4 rounded flex items-center justify-center shrink-0 transition-colors ${
                                    isSelected
                                      ? 'bg-blue-600 text-white'
                                      : 'border border-slate-300 dark:border-zinc-600 bg-white dark:bg-zinc-800'
                                  }`}
                                >
                                  {isSelected && <Check size={11} strokeWidth={3} />}
                                </div>

                                <StaffAvatarImg url={u.avatar_url} name={u.first_name} size={30} />

                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-xs font-bold text-slate-900 dark:text-zinc-100 truncate">
                                    {u.first_name}
                                  </span>
                                  {isAdmin && (
                                    <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400 shrink-0">
                                      Admin
                                    </span>
                                  )}
                                </div>
                              </div>

                              <span className="text-[11px] text-slate-400 shrink-0">
                                {u.department || u.position || 'ทีมงาน'}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              /* ================= STEP 2: PICK CUSTOMERS FOR THE GROUP ================= */
              <div className="flex-1 flex flex-col overflow-hidden bg-slate-50/40 dark:bg-zinc-900/40">
                {/* Compact Group Summary Bar */}
                <div className="px-5 py-2.5 border-b border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <img
                      src={formAvatarUrl}
                      alt=""
                      className="w-7 h-7 rounded-full object-cover ring-1 ring-slate-200 dark:ring-zinc-700 shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 dark:text-zinc-100 truncate">
                        {formName.trim() || 'กลุ่มอัตโนมัติ'}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                        เซลล์ผู้ดูแล {formAgentIds.length} คน
                        {formAllowedBrands.length > 0
                          ? ` • แบรนด์: ${formAllowedBrands.join(', ')}`
                          : ' • ทุกแบรนด์'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setFormError('');
                      setModalStep(1);
                    }}
                    className="text-[11px] font-semibold text-blue-600 hover:text-blue-700 shrink-0 cursor-pointer"
                  >
                    แก้ไขข้อมูลกลุ่ม / เซลล์
                  </button>
                </div>

                {/* Full-Width Customer Picker */}
                <div className="flex-1 p-4 px-5 flex flex-col overflow-hidden">
                  <div className="pb-3 border-b border-slate-200/80 dark:border-zinc-800 space-y-2.5 shrink-0">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-slate-800 dark:text-zinc-200">
                        เลือกลูกค้าที่จะให้กลุ่มนี้ดูแล ({formCustomerIds.length} คน) —{' '}
                        <span className="font-normal text-slate-500">ไม่บังคับเลือก สามารถข้ามไปสร้างกลุ่มได้เลย</span>
                      </span>
                      <div className="flex items-center gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() =>
                            setFormCustomerIds((prev) =>
                              Array.from(new Set([...prev, ...filteredCustomers.map((c) => c.id)]))
                            )
                          }
                          className="text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
                        >
                          เลือกทั้งหมด
                        </button>
                        <span className="text-slate-300 dark:text-zinc-700">|</span>
                        <button
                          type="button"
                          onClick={() => setFormCustomerIds([])}
                          className="text-slate-400 hover:text-red-500 font-medium cursor-pointer"
                        >
                          ล้าง
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                          type="text"
                          value={customerSearch}
                          onChange={(e) => setCustomerSearch(e.target.value)}
                          placeholder="ค้นหาชื่อลูกค้า, แบรนด์..."
                          className="w-full pl-8 pr-3 py-1.5 text-xs bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-lg focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      <select
                        value={customerFilter}
                        onChange={(e) => setCustomerFilter(e.target.value as 'all' | 'unassigned' | 'selected')}
                        className="px-2.5 py-1.5 text-xs bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-lg text-slate-700 dark:text-zinc-200 focus:outline-none focus:border-blue-500 cursor-pointer"
                      >
                        <option value="all">ทั้งหมด ({conversations.length})</option>
                        <option value="unassigned">ยังไม่มีผู้ดูแล ({unassignedCustomerCount})</option>
                        <option value="selected">ที่เลือกไว้ ({formCustomerIds.length})</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800/80 pt-1">
                    {filteredCustomers.length === 0 ? (
                      <div className="py-12 text-center text-xs text-slate-400">
                        ไม่พบลูกค้าตามคำค้นหา
                      </div>
                    ) : (
                      filteredCustomers.map((c) => {
                        const isSelected = formCustomerIds.includes(c.id);
                        const bInfo = getBrandDisplay(c.brand, channels);
                        const existingAgentCount = getConversationAgentIds(c).length;
                        const existingGrp = c.metadata?.assigned_group_name;

                        return (
                          <div
                            key={c.id}
                            onClick={() => toggleCustomer(c.id)}
                            className={`py-2.5 px-3 flex items-center justify-between gap-3 cursor-pointer select-none transition-colors rounded-xl ${
                              isSelected
                                ? 'bg-white dark:bg-zinc-850'
                                : 'hover:bg-white/70 dark:hover:bg-zinc-800/50'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <div
                                className={`w-4 h-4 rounded flex items-center justify-center shrink-0 transition-colors ${
                                  isSelected
                                    ? 'bg-blue-600 text-white'
                                    : 'border border-slate-300 dark:border-zinc-600 bg-white dark:bg-zinc-800'
                                }`}
                              >
                                {isSelected && <Check size={11} strokeWidth={3} />}
                              </div>

                              <CustomerAvatarWithBadge conv={c} size={34} />

                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-xs font-bold text-slate-900 dark:text-zinc-100 truncate">
                                    {c.customer_name}
                                  </span>
                                  <span
                                    style={{
                                      fontSize: '0.66rem',
                                      fontWeight: 700,
                                      color: bInfo.bg,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '3px',
                                      flexShrink: 0,
                                    }}
                                  >
                                    {bInfo.logo ? (
                                      <img
                                        src={bInfo.logo}
                                        alt=""
                                        style={{ width: '11px', height: '11px', borderRadius: '50%', objectFit: 'cover' }}
                                      />
                                    ) : (
                                      <span
                                        style={{
                                          width: '6px',
                                          height: '6px',
                                          borderRadius: '50%',
                                          background: bInfo.bg,
                                          display: 'inline-block',
                                        }}
                                      />
                                    )}
                                    <span>{bInfo.shortLabel}</span>
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-400 truncate mt-0.5">
                                  {existingGrp
                                    ? `กลุ่มเดิม: ${existingGrp}`
                                    : existingAgentCount > 0
                                    ? `มีผู้ดูแลอยู่ ${existingAgentCount} คน`
                                    : c.last_message || 'ยังไม่มีผู้ดูแล'}
                                </p>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Sticky Modal Footer */}
            <div className="px-6 py-3.5 border-t border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 flex items-center justify-between gap-3 shrink-0">
              <div className="text-xs text-slate-500 dark:text-zinc-400">
                เซลล์ผู้ดูแล <b className="text-slate-800 dark:text-zinc-200">{formAgentIds.length}</b> คน • ลูกค้า <b className="text-slate-800 dark:text-zinc-200">{formCustomerIds.length}</b> คน
              </div>

              <div className="flex items-center gap-2.5">
                {modalStep === 2 && (
                  <button
                    type="button"
                    onClick={() => {
                      setFormError('');
                      setModalStep(1);
                    }}
                    disabled={formSaving}
                    className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-200 hover:bg-slate-50 cursor-pointer disabled:opacity-40 inline-flex items-center gap-1.5"
                  >
                    <ArrowLeft size={13} />
                    <span>ย้อนกลับ</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  disabled={formSaving}
                  className="px-5 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-200 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
                >
                  ยกเลิก
                </button>

                {modalStep === 1 ? (
                  <button
                    key="btn-next-step"
                    type="button"
                    onClick={handleNextStep}
                    className="px-6 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs hover:shadow-sm transition-all cursor-pointer inline-flex items-center gap-1.5"
                  >
                    <span>ถัดไป: เลือกลูกค้า</span>
                    <ArrowRight size={13} />
                  </button>
                ) : (
                  <button
                    key="btn-submit-group"
                    type="submit"
                    disabled={formSaving}
                    className="px-6 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs hover:shadow-sm transition-all cursor-pointer disabled:opacity-50"
                  >
                    {formSaving
                      ? 'กำลังบันทึก...'
                      : modalMode === 'create'
                      ? 'สร้างกลุ่มแชท'
                      : 'บันทึกการเปลี่ยนแปลง'}
                  </button>
                )}
              </div>
            </div>
          </form>

          {/* Formal Validation Alert Modal */}
          {formError && (
            <div
              className="fixed inset-0 z-[10000] bg-black/50 flex items-center justify-center p-4"
              onClick={() => setFormError('')}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-sm bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-6 text-center space-y-4"
              >
                <div className="w-11 h-11 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
                  <AlertCircle size={22} />
                </div>
                <div className="space-y-1.5">
                  <h4 className="text-sm font-bold text-slate-900 dark:text-zinc-100">
                    กรุณาตรวจสอบข้อมูล
                  </h4>
                  <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                    {formError}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setFormError('')}
                  className="w-full py-2 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  ตกลง
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================= MODAL: INDIVIDUAL AGENT ASSIGNMENT ================= */}
      {showAgentModal && selectedAgentUser && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.72)',
            backdropFilter: 'blur(4px)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget && !agentFormSaving) setShowAgentModal(false);
          }}
        >
          <div className="w-full max-w-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl flex flex-col h-[85vh] max-h-[720px] overflow-hidden animate-fadeIn">
            {/* Header */}
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between shrink-0 bg-slate-50/70 dark:bg-zinc-850/60">
              <div className="flex items-center gap-3">
                <StaffAvatarImg
                  url={selectedAgentUser.avatar_url}
                  name={selectedAgentUser.first_name}
                  size={36}
                />
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-zinc-100 flex items-center gap-1.5">
                    <span>จัดการลูกค้าของ {selectedAgentUser.first_name} {selectedAgentUser.last_name}</span>
                    {selectedAgentUser.nickname && (
                      <span className="text-blue-600 font-bold">({selectedAgentUser.nickname})</span>
                    )}
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                    เลือกลูกค้าที่จะมอบหมายให้ดูแลเดี่ยว (ระบบจะถอดออกจากกลุ่มเดิมอัตโนมัติหากมี)
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={agentFormSaving}
                onClick={() => setShowAgentModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200 dark:hover:bg-zinc-700 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {/* Filter & Search Bar */}
            <div className="p-4 border-b border-slate-100 dark:border-zinc-800 space-y-2.5 bg-white dark:bg-zinc-900 shrink-0">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                {/* Tabs */}
                <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-zinc-800 border border-slate-200/70 dark:border-zinc-700">
                  <button
                    type="button"
                    onClick={() => setAgentCustomerFilter('assigned')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                      agentCustomerFilter === 'assigned'
                        ? 'bg-white dark:bg-zinc-900 text-blue-600 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                    }`}
                  >
                    ลูกค้าของคนนี้ ({agentFormCustomerIds.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAgentCustomerFilter('unassigned')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                      agentCustomerFilter === 'unassigned'
                        ? 'bg-white dark:bg-zinc-900 text-amber-700 dark:text-amber-400 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                    }`}
                  >
                    ยังไม่มีผู้ดูแล ({unassignedCustomerCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAgentCustomerFilter('all')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                      agentCustomerFilter === 'all'
                        ? 'bg-white dark:bg-zinc-900 text-slate-900 dark:text-white shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                    }`}
                  >
                    ลูกค้าทั้งหมด ({conversations.length})
                  </button>
                </div>

                {/* Quick actions */}
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() =>
                      setAgentFormCustomerIds((prev) =>
                        Array.from(new Set([...prev, ...filteredAgentCustomers.map((c) => c.id)]))
                      )
                    }
                    className="text-blue-600 hover:text-blue-700 font-bold cursor-pointer"
                  >
                    เลือกทั้งหมดในหน้านี้
                  </button>
                  <span className="text-slate-300 dark:text-zinc-700">|</span>
                  <button
                    type="button"
                    onClick={() => setAgentFormCustomerIds([])}
                    className="text-slate-400 hover:text-red-500 font-medium cursor-pointer"
                  >
                    ล้างทั้งหมด
                  </button>
                </div>
              </div>

              {/* Search input */}
              <div className="relative">
                <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={agentCustomerSearch}
                  onChange={(e) => setAgentCustomerSearch(e.target.value)}
                  placeholder="ค้นหาชื่อลูกค้า, แบรนด์..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-50 dark:bg-zinc-800/80 border border-slate-200 dark:border-zinc-700 text-xs outline-none focus:border-blue-500"
                />
              </div>
            </div>

            {/* Customer List (scrollable) */}
            <div className="flex-1 overflow-y-auto p-4 space-y-1.5 divide-y divide-slate-100 dark:divide-zinc-800/60">
              {filteredAgentCustomers.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  ไม่พบลูกค้าที่ตรงกับเงื่อนไขการค้นหา
                </div>
              ) : (
                filteredAgentCustomers.map((c) => {
                  const isSelected = agentFormCustomerIds.includes(c.id);
                  const bInfo = getBrandDisplay(c.brand, channels);
                  const cAgentIds = getConversationAgentIds(c);
                  const isCurrentAssignedToMe = cAgentIds.length === 1 && cAgentIds[0] === selectedAgentUser.id;
                  const isUnassigned = !hasCustomerCaretaker(c);

                  let currentOwnerLabel = '';
                  if (c.metadata?.assigned_group_name) {
                    currentOwnerLabel = `กลุ่ม: ${c.metadata.assigned_group_name}`;
                  } else if (cAgentIds.length > 1) {
                    currentOwnerLabel = `กลุ่ม (${cAgentIds.length} คน)`;
                  } else if (cAgentIds.length === 1 && !isCurrentAssignedToMe) {
                    const owner = users.find((u) => u.id === cAgentIds[0]);
                    currentOwnerLabel = owner ? `${owner.first_name} ${owner.nickname ? `(${owner.nickname})` : ''}` : 'เซลล์คนอื่น';
                  }

                  return (
                    <label
                      key={c.id}
                      className={`flex items-center gap-3 p-2.5 rounded-xl cursor-pointer transition-all ${
                        isSelected
                          ? 'bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800/80'
                          : 'hover:bg-slate-50 dark:hover:bg-zinc-800/50 border border-transparent'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleAgentCustomer(c.id)}
                        className="sr-only"
                      />
                      <div
                        className={`w-4 h-4 rounded-[4px] flex items-center justify-center border transition-colors shrink-0 ${
                          isSelected
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'border-slate-300 dark:border-zinc-600 bg-white dark:bg-zinc-800'
                        }`}
                      >
                        {isSelected && <Check size={11} strokeWidth={3} />}
                      </div>

                      <CustomerAvatarWithBadge conv={c} size={30} />

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-xs font-bold text-slate-900 dark:text-zinc-100 truncate">
                            {c.customer_name}
                          </span>
                          <span
                            style={{
                              fontSize: '0.62rem',
                              fontWeight: 700,
                              color: bInfo.bg,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '3px',
                              flexShrink: 0,
                            }}
                          >
                            {bInfo.logo ? (
                              <img
                                src={bInfo.logo}
                                alt=""
                                style={{ width: '9px', height: '9px', borderRadius: '50%', objectFit: 'cover' }}
                              />
                            ) : (
                              <span
                                style={{
                                  width: '5px',
                                  height: '5px',
                                  borderRadius: '50%',
                                  background: bInfo.bg,
                                  display: 'inline-block',
                                }}
                              />
                            )}
                            <span>{bInfo.shortLabel}</span>
                          </span>
                        </div>

                        <div className="text-[10px] text-slate-400 flex items-center gap-1.5 mt-0.5">
                          {isUnassigned ? (
                            <span className="text-amber-600 dark:text-amber-400 font-semibold">
                              ● ยังไม่มีผู้ดูแล (รอจ่ายงาน)
                            </span>
                          ) : isCurrentAssignedToMe ? (
                            <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                              ● ผู้ดูแลปัจจุบันคือ {selectedAgentUser.first_name}
                            </span>
                          ) : (
                            <span className="text-slate-500">
                              ดูแลโดย: {currentOwnerLabel} (ติ๊กเลือกเพื่อย้ายมาให้ {selectedAgentUser.first_name})
                            </span>
                          )}
                        </div>
                      </div>
                    </label>
                  );
                })
              )}
            </div>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-slate-200 dark:border-zinc-800 flex items-center justify-between shrink-0 bg-slate-50/70 dark:bg-zinc-850/60">
              <div className="text-xs font-bold text-slate-700 dark:text-zinc-300">
                เลือกแล้ว {agentFormCustomerIds.length} คน
              </div>

              {agentFormError && (
                <div className="text-xs text-red-500 flex items-center gap-1">
                  <AlertCircle size={13} />
                  <span>{agentFormError}</span>
                </div>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={agentFormSaving}
                  onClick={() => setShowAgentModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-zinc-400 hover:bg-slate-200 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  disabled={agentFormSaving}
                  onClick={() => void handleSaveAgentCustomers()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {agentFormSaving && <RefreshCw size={13} className="animate-spin" />}
                  <span>บันทึกการมอบหมาย ({agentFormCustomerIds.length})</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
