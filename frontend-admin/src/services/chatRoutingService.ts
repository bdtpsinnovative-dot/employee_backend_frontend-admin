import { supabase } from '../lib/supabase';
import type { ChatRoutingGroup, ChatCareGroup, ChatAccessUser, ChatChannel, User, ChatConversation, ChatSystemConfig, AgentWeightConfig, BrandChatConfig, BrandMemberRule, ChatTagOption } from '../types';

export const BRAND_OPTIONS = [
  { slug: 'all', label: '🌐 ทุกแบรนด์ (กลุ่มรวม / ค่าเริ่มต้น)' },
  { slug: 'wallcraft', label: 'Wallcraft Thailand' },
  { slug: 'terrahome', label: 'Terra Home Studio' },
  { slug: 'zenslab', label: 'Zenslab by Woodden' },
  { slug: 'emberandash', label: 'Ember and Ash' },
  { slug: 'wooddendoor', label: 'Interior Door by Woodden' },
  { slug: 'sesia', label: 'Sesia' },
  { slug: 'wooddenfur', label: 'WoodDen เฟอร์นิเจอร์ไม้สัก' },
  { slug: 'wooddenfloor', label: 'WoodDen พื้นไม้สัก, พื้นไม้เอนจิเนียร์' },
  { slug: 'craftisan', label: 'Craftisan' },
];

export interface ChatBrandOption {
  slug: string;
  label: string;
  shortLabel: string;
  bg: string;
  logo: string | null;
}

export const DEFAULT_BRAND_STYLES: Record<string, { label: string; shortLabel: string; bg: string; logo?: string }> = {
  terrahome: { label: 'Terra Home Studio', shortLabel: 'TERRA', bg: '#B45309' },
  zenslab: { label: 'Zenslab by Woodden', shortLabel: 'ZENSLAB', bg: '#065F46' },
  emberandash: { label: 'Ember and Ash', shortLabel: 'EMBER & ASH', bg: '#9A3412' },
  wallcraft: { label: 'Wallcraft Thailand', shortLabel: 'WALLCRAFT', bg: '#1E3A8A' },
  wooddendoor: { label: 'Interior Door by Woodden', shortLabel: 'WOODDEN DOOR', bg: '#5C3A21', logo: 'https://pub-2a877f7cc07b481ca09dec82cb240465.r2.dev/brands/wooddendoor.jpg' },
  sesia: { label: 'Sesia', shortLabel: 'SESIA', bg: '#334155' },
  wooddenfur: { label: 'WoodDen เฟอร์นิเจอร์ไม้สัก', shortLabel: 'WOODDEN FUR', bg: '#854D0E', logo: 'https://pub-2a877f7cc07b481ca09dec82cb240465.r2.dev/brands/wooddenfur.jpg' },
  wooddenfloor: { label: 'WoodDen พื้นไม้สัก, พื้นไม้เอนจิเนียร์', shortLabel: 'WOODDEN FLOOR', bg: '#4B5563', logo: 'https://pub-2a877f7cc07b481ca09dec82cb240465.r2.dev/brands/wooddenfloor.jpg' },
  craftisan: { label: 'Craftisan', shortLabel: 'CRAFTISAN', bg: '#3F6212', logo: 'https://pub-2a877f7cc07b481ca09dec82cb240465.r2.dev/brands/craftisan.jpg' },
};

// Build distinct normalized brand options dynamically from chat_channels and merge configured defaults
export function getChannelBrandOptions(channels: ChatChannel[]): ChatBrandOption[] {
  const map = new Map<string, ChatBrandOption>();

  channels.forEach((ch) => {
    const slug = normalizeBrandSlug(ch.brand_slug);
    if (!slug || map.has(slug)) return;
    const preset = DEFAULT_BRAND_STYLES[slug];
    map.set(slug, {
      slug,
      label: ch.brand_name || preset?.label || slug.toUpperCase(),
      shortLabel: preset?.shortLabel || ch.brand_name?.slice(0, 10) || slug.toUpperCase(),
      bg: preset?.bg || '#374151',
      logo: ch.brand_logo || preset?.logo || null,
    });
  });

  Object.entries(DEFAULT_BRAND_STYLES).forEach(([slug, style]) => {
    if (!map.has(slug)) {
      map.set(slug, { slug, label: style.label, shortLabel: style.shortLabel, bg: style.bg, logo: style.logo || null });
    }
  });

  return Array.from(map.values());
}

export function getBrandDisplay(brandSlug?: string, channelsList?: ChatChannel[]) {
  const slug = normalizeBrandSlug(brandSlug || 'terrahome') || 'terrahome';
  const matchedChannel = channelsList?.find((c) => normalizeBrandSlug(c.brand_slug) === slug);
  const preset = DEFAULT_BRAND_STYLES[slug];

  return {
    label: matchedChannel?.brand_name || preset?.label || brandSlug?.toUpperCase() || 'ทั่วไป',
    shortLabel: preset?.shortLabel || matchedChannel?.brand_name?.slice(0, 12) || brandSlug?.toUpperCase() || 'ทั่วไป',
    bg: preset?.bg || '#374151',
    color: '#FFFFFF',
    logo: matchedChannel?.brand_logo || preset?.logo || null,
  };
}

// Check whether an agent or care group is permitted to handle a conversation's brand
export function isBrandAllowed(allowedBrands: string[] | undefined | null, brand?: string | null): boolean {
  if (!allowedBrands || allowedBrands.length === 0) return true;
  if (allowedBrands.some((b) => b.toLowerCase().trim() === 'all')) return true;
  const target = normalizeBrandSlug(brand);
  if (!target) return false;
  return allowedBrands.some((b) => normalizeBrandSlug(b) === target);
}

// Helper: Normalize brand slug consistently across groups, channels, and conversations
export function normalizeBrandSlug(brand?: string | null): string {
  const cleaned = (brand || '').toLowerCase().trim().replace(/[^a-z0-9]/g, '');
  if (cleaned === 'terra' || cleaned === 'terrahome') return 'terrahome';
  if (cleaned === 'ember' || cleaned === 'emberandash' || cleaned === 'emberandashliving') return 'emberandash';
  if (cleaned === 'wooddendoor' || cleaned === 'interiordoor' || cleaned === 'interiordoorbywoodden') return 'wooddendoor';
  if (cleaned === 'wooddenfur' || cleaned === 'wooddenfurniture') return 'wooddenfur';
  if (cleaned === 'wooddenfloor' || cleaned === 'wooddenflooring') return 'wooddenfloor';
  return cleaned;
}

// Helper: Check whether a conversation is already assigned to any caretaker
export function isConversationAssigned(conv?: Partial<ChatConversation> | null): boolean {
  if (!conv) return false;
  if (conv.assigned_to) return true;
  const meta = conv.metadata || {};
  if (Array.isArray(meta.assigned_agent_ids) && meta.assigned_agent_ids.filter(Boolean).length > 0) return true;
  if (Array.isArray(meta.assigned_agents) && meta.assigned_agents.filter(Boolean).length > 0) return true;
  return false;
}

// 1. Routing Groups
export async function fetchChatRoutingGroups(): Promise<ChatRoutingGroup[]> {
  try {
    const { data, error } = await supabase
      .from('settings')
      .select('value')
      .eq('key', 'chat_routing_groups')
      .maybeSingle();

    if (error) throw error;
    if (!data?.value) return [];
    return typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
  } catch (err) {
    console.error('fetchChatRoutingGroups error:', err);
    return [];
  }
}

export async function saveChatRoutingGroups(groups: ChatRoutingGroup[]): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('settings')
      .upsert(
        {
          key: 'chat_routing_groups',
          value: JSON.stringify(groups),
        },
        { onConflict: 'key' }
      );

    if (error) throw error;
    return true;
  } catch (err) {
    console.error('saveChatRoutingGroups error:', err);
    return false;
  }
}

// 1B. Chat Care Groups (Customer + Multiple Caretakers Team Groups)
export async function fetchChatCareGroups(): Promise<ChatCareGroup[]> {
  try {
    const { data, error } = await supabase
      .from('settings')
      .select('value')
      .eq('key', 'chat_care_groups')
      .maybeSingle();

    if (error) throw error;
    if (!data?.value) return [];
    return typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
  } catch (err) {
    console.error('fetchChatCareGroups error:', err);
    return [];
  }
}

export async function saveChatCareGroups(groups: ChatCareGroup[]): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('settings')
      .upsert(
        {
          key: 'chat_care_groups',
          value: JSON.stringify(groups),
        },
        { onConflict: 'key' }
      );

    if (error) throw error;
    return true;
  } catch (err) {
    console.error('saveChatCareGroups error:', err);
    return false;
  }
}

export function haveSameAgentSet(a: string[], b: string[]): boolean {
  const sa = Array.from(new Set(a.filter(Boolean))).sort();
  const sb = Array.from(new Set(b.filter(Boolean))).sort();
  return sa.length === sb.length && sa.every((id, idx) => id === sb[idx]);
}

export interface DetectedAutoCareGroup {
  id: string;
  defaultName: string;
  agentIds: string[];
  customerIds: string[];
}

export function getConversationAgentIds(
  conv?: { assigned_to?: string | null; metadata?: Record<string, any> } | null
): string[] {
  if (!conv) return [];
  const ids = new Set<string>();
  if (Array.isArray(conv.metadata?.assigned_agent_ids)) {
    conv.metadata.assigned_agent_ids.forEach((id: string) => {
      if (id) ids.add(id);
    });
  }
  if (conv.assigned_to) {
    ids.add(conv.assigned_to);
  }
  return Array.from(ids);
}

export function buildAutoCareGroupId(agentIds: string[]): string {
  const sorted = Array.from(new Set(agentIds.filter(Boolean))).sort();
  return `cgrp_auto_${sorted.join('__')}`;
}

export function buildAutoGroupDefaultName(agentIds: string[], users: User[]): string {
  const names = agentIds
    .map((id) => users.find((u) => u.id === id))
    .filter((u): u is User => !!u)
    .map((u) => u.first_name || u.nickname || 'เซลล์');
  return names.length > 0 ? `กลุ่มออโต้ (${names.join(', ')})` : 'กลุ่มออโต้';
}

type AutoGroupConvInput = { id: string; assigned_to?: string | null; metadata?: Record<string, any> };

// Detect multi-caretaker teams (>1 agent) from conversations not already saved as care groups
export function detectAutoCareGroups(
  conversations: AutoGroupConvInput[],
  existingCareGroups: ChatCareGroup[],
  users: User[]
): {
  unsavedAutoGroups: DetectedAutoCareGroup[];
  extraCustomersBySavedAutoGroupId: Record<string, string[]>;
  adhocGroups: Array<{ id: string; name: string; customerIds: string[]; agentIds: string[] }>;
} {
  const coveredConvIds = new Set<string>();

  existingCareGroups.forEach((grp) => {
    conversations.forEach((c) => {
      const liveGid = c.metadata?.assigned_group_id;
      if (liveGid ? liveGid === grp.id : grp.customer_ids.includes(c.id)) {
        coveredConvIds.add(c.id);
      }
    });
  });

  const adhocGroupMap = new Map<string, { name: string; convs: AutoGroupConvInput[] }>();
  conversations.forEach((c) => {
    if (coveredConvIds.has(c.id)) return;
    const gId = c.metadata?.assigned_group_id;
    const gName = c.metadata?.assigned_group_name;
    if (gId && gName) {
      const entry = adhocGroupMap.get(gId) || { name: gName, convs: [] as AutoGroupConvInput[] };
      entry.convs.push(c);
      adhocGroupMap.set(gId, entry);
      coveredConvIds.add(c.id);
    }
  });

  const adhocGroups: Array<{ id: string; name: string; customerIds: string[]; agentIds: string[] }> = [];
  adhocGroupMap.forEach((val, gId) => {
    const agentSet = new Set<string>();
    val.convs.forEach((c) => getConversationAgentIds(c).forEach((aid) => agentSet.add(aid)));
    adhocGroups.push({
      id: gId,
      name: val.name,
      customerIds: val.convs.map((c) => c.id),
      agentIds: Array.from(agentSet),
    });
  });

  const savedAutoGroups = existingCareGroups.filter((g) => g.is_auto);
  const extraCustomersBySavedAutoGroupId: Record<string, string[]> = {};
  const autoTeamMap = new Map<string, { agentIds: string[]; customerIds: string[] }>();

  conversations.forEach((c) => {
    if (coveredConvIds.has(c.id)) return;
    const agentIds = getConversationAgentIds(c);
    if (agentIds.length <= 1) return;

    const matchingSavedAuto = savedAutoGroups.find((g) => haveSameAgentSet(g.agent_ids || [], agentIds));
    if (matchingSavedAuto) {
      if (!extraCustomersBySavedAutoGroupId[matchingSavedAuto.id]) {
        extraCustomersBySavedAutoGroupId[matchingSavedAuto.id] = [];
      }
      extraCustomersBySavedAutoGroupId[matchingSavedAuto.id].push(c.id);
      return;
    }

    const sortedIds = Array.from(new Set(agentIds)).sort();
    const teamKey = sortedIds.join('__');
    const entry = autoTeamMap.get(teamKey) || { agentIds: sortedIds, customerIds: [] };
    entry.customerIds.push(c.id);
    autoTeamMap.set(teamKey, entry);
  });

  const unsavedAutoGroups: DetectedAutoCareGroup[] = [];
  autoTeamMap.forEach((val) => {
    unsavedAutoGroups.push({
      id: buildAutoCareGroupId(val.agentIds),
      defaultName: buildAutoGroupDefaultName(val.agentIds, users),
      agentIds: val.agentIds,
      customerIds: val.customerIds,
    });
  });

  return { unsavedAutoGroups, extraCustomersBySavedAutoGroupId, adhocGroups };
}

export function toggleBrandSelection(current: string[] | undefined | null, slug: string): string[] {
  if (slug === 'all') return [];
  const target = normalizeBrandSlug(slug);
  if (!target) return [];
  const existing = (current || []).map((b) => normalizeBrandSlug(b)).filter(Boolean);
  if (existing.includes(target)) {
    return existing.filter((b) => b !== target);
  }
  return [...existing, target];
}

// Keep 1 customer exclusively in 1 named care group by removing moved customer IDs from other groups
export function upsertExclusiveCareGroup(
  groups: ChatCareGroup[],
  target: {
    id: string;
    name: string;
    customerIds: string[];
    agentIds: string[];
    allowedBrands?: string[];
    avatarUrl?: string;
    isAuto?: boolean;
    mergeCustomers?: boolean;
    mergeAgents?: boolean;
  }
): ChatCareGroup[] {
  const nowIso = new Date().toISOString();
  const targetCustomerSet = new Set(target.customerIds);

  const cleaned = groups.map((g) => {
    if (g.id === target.id) return g;
    const filtered = (g.customer_ids || []).filter((cid) => !targetCustomerSet.has(cid));
    return filtered.length === (g.customer_ids || []).length
      ? g
      : { ...g, customer_ids: filtered, updated_at: nowIso };
  });

  const exists = cleaned.some((g) => g.id === target.id);
  if (exists) {
    return cleaned.map((g) => {
      if (g.id !== target.id) return g;
      return {
        ...g,
        name: target.name,
        customer_ids: target.mergeCustomers
          ? Array.from(new Set([...(g.customer_ids || []), ...target.customerIds]))
          : target.customerIds,
        agent_ids: target.mergeAgents
          ? Array.from(new Set([...(g.agent_ids || []), ...target.agentIds]))
          : target.agentIds,
        allowed_brands: target.allowedBrands !== undefined ? target.allowedBrands : g.allowed_brands,
        ...(target.avatarUrl !== undefined ? { avatar_url: target.avatarUrl } : {}),
        ...(target.isAuto !== undefined ? { is_auto: target.isAuto } : {}),
        updated_at: nowIso,
      };
    });
  }

  return [
    ...cleaned,
    {
      id: target.id,
      name: target.name,
      customer_ids: target.customerIds,
      agent_ids: target.agentIds,
      allowed_brands: target.allowedBrands || [],
      ...(target.avatarUrl !== undefined ? { avatar_url: target.avatarUrl } : {}),
      ...(target.isAuto !== undefined ? { is_auto: target.isAuto } : {}),
      created_at: nowIso,
      updated_at: nowIso,
    },
  ];
}

// 2. Chat Access Users (Whitelist)
export async function fetchChatAccessUsers(): Promise<ChatAccessUser[]> {
  try {
    const { data, error } = await supabase
      .from('settings')
      .select('value')
      .eq('key', 'chat_access_users')
      .maybeSingle();

    if (error) throw error;
    if (!data?.value) return [];
    return typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
  } catch (err) {
    console.error('fetchChatAccessUsers error:', err);
    return [];
  }
}

export async function saveChatAccessUsers(accessUsers: ChatAccessUser[]): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('settings')
      .upsert(
        {
          key: 'chat_access_users',
          value: JSON.stringify(accessUsers),
        },
        { onConflict: 'key' }
      );

    if (error) throw error;
    return true;
  } catch (err) {
    console.error('saveChatAccessUsers error:', err);
    return false;
  }
}

// Check if a user has access to Chat Inbox
export function hasChatAccess(
  currentUser: User | null,
  accessUsers: ChatAccessUser[],
  routingGroups?: ChatRoutingGroup[]
): boolean {
  if (!currentUser) return false;
  if (currentUser.role === 'admin') return true;

  const entry = accessUsers.find(
    (u) => u.user_id === currentUser.id || (currentUser.auth_id && u.user_id === currentUser.auth_id)
  );
  if (entry && entry.is_enabled) return true;

  if (routingGroups && Array.isArray(routingGroups)) {
    const isGroupMember = routingGroups.some(
      (g) =>
        g.is_active &&
        (g.agent_ids || []).some((id) => id === currentUser.id || id === currentUser.auth_id)
    );
    if (isGroupMember) return true;
  }

  return false;
}

/** Return normalized brand slugs that the user is configured as Brand Admin for. */
export function getUserAdminBrands(
  currentUser: User | null,
  accessUsers: ChatAccessUser[]
): string[] {
  if (!currentUser || currentUser.role === 'admin') return [];
  const entry = accessUsers.find(
    (u) =>
      (u.user_id === currentUser.id || (currentUser.auth_id && u.user_id === currentUser.auth_id)) &&
      u.is_enabled !== false
  );
  if (!entry || !Array.isArray(entry.admin_brands)) return [];
  return entry.admin_brands.map(normalizeBrandSlug).filter(Boolean);
}

/** Return true if user is Super Admin or Brand Admin for the specified brand. */
export function isBrandAdminFor(
  currentUser: User | null,
  accessUsers: ChatAccessUser[],
  brand?: string | null
): boolean {
  if (!currentUser) return false;
  if (currentUser.role === 'admin') return true;
  const adminBrands = getUserAdminBrands(currentUser, accessUsers);
  if (adminBrands.length === 0) return false;
  return adminBrands.includes(normalizeBrandSlug(brand));
}

/**
 * Sort users cleanly so regular staff/sales appear first and admins are grouped at the bottom.
 */
export function sortSalesFirst<T extends { role?: string | null }>(users: T[]): T[] {
  return [...users].sort((a, b) => (a.role === 'admin' ? 1 : 0) - (b.role === 'admin' ? 1 : 0));
}

/**
 * Return active users permitted for chat (admins or whitelisted users), ordered with sales first and admins last.
 */
export function getSortedChatStaff(users: User[], accessUsers: ChatAccessUser[]): User[] {
  return sortSalesFirst(
    users.filter((u) => {
      if (u.status && u.status !== 'active') return false;
      if (u.role === 'admin') return true;
      return accessUsers.some(
        (a) => (a.user_id === u.id || (u.auth_id && a.user_id === u.auth_id)) && a.is_enabled !== false
      );
    })
  );
}

// Return all active users allowed into the chat routing pool and NOT paused in systemConfig
export function getEligibleActiveAgents(
  users: User[],
  accessUsers: ChatAccessUser[],
  systemConfig?: ChatSystemConfig,
  routingGroups?: ChatRoutingGroup[]
): User[] {
  return users.filter((u) => {
    if (u.status && u.status !== 'active') return false;
    if (!hasChatAccess(u, accessUsers, routingGroups)) return false;
    if (systemConfig?.agent_weights?.[u.id]?.is_paused) return false;
    return true;
  });
}

// 3. Assign a single conversation (supports single agent, multiple agents, or entire care group)
export async function assignConversation(
  conversationId: string,
  agent: {
    id: string | null;
    name?: string | null;
    avatar?: string | null;
    groupId?: string | null;
    groupName?: string | null;
    assignedAgentIds?: string[];
    autoRouted?: boolean;
    skipIfAssigned?: boolean;
  }
): Promise<boolean> {
  try {
    const { data: conv } = await supabase
      .from('chat_conversations')
      .select('assigned_to, metadata')
      .eq('id', conversationId)
      .maybeSingle();

    // Never overwrite or merge into a customer who already has a caretaker when auto-routing
    if (agent.skipIfAssigned && conv && isConversationAssigned(conv as Partial<ChatConversation>)) {
      return false;
    }

    const nextAgentIds =
      agent.assignedAgentIds !== undefined
        ? agent.assignedAgentIds
        : agent.id
        ? [agent.id]
        : [];

    const nowIso = new Date().toISOString();

    const resolvedGroupId =
      agent.groupId !== undefined
        ? agent.groupId
        : nextAgentIds.length > 1
        ? conv?.metadata?.assigned_group_id ?? null
        : null;

    const resolvedGroupName =
      agent.groupName !== undefined
        ? agent.groupName
        : nextAgentIds.length > 1
        ? conv?.metadata?.assigned_group_name ?? null
        : null;

    const nextMetadata: Record<string, any> = {
      ...(conv?.metadata || {}),
      assigned_name: resolvedGroupName || (agent.name ?? null),
      assigned_group_id: resolvedGroupId,
      assigned_group_name: resolvedGroupName,
      assigned_agent_ids: nextAgentIds,
    };

    if (nextAgentIds.length > 0) {
      nextMetadata.assigned_at = nowIso;
      if (agent.autoRouted !== undefined) {
        nextMetadata.auto_routed = agent.autoRouted;
      }
    } else {
      delete nextMetadata.assigned_at;
      delete nextMetadata.auto_routed;
    }

    const primaryAgentId = agent.id || (nextAgentIds.length > 0 ? nextAgentIds[0] : null);

    const updateData: Record<string, any> = {
      assigned_to: primaryAgentId,
      metadata: nextMetadata,
      updated_at: nowIso,
    };

    let query = supabase
      .from('chat_conversations')
      .update(updateData)
      .eq('id', conversationId);

    if (agent.skipIfAssigned) {
      query = query.is('assigned_to', null);
    }

    const { error } = await query;
    if (error) throw error;
    return true;
  } catch (err) {
    console.error('assignConversation error:', err);
    return false;
  }
}

// Fetch active workload & current-epoch auto-routed counts per agent AND per care group for % deficit balancing
export async function fetchRoutingWorkloadCounts(
  epochAt?: string | null
): Promise<{
  activeCounts: Record<string, number>;
  epochCounts: Record<string, number>;
  activeGroupCounts: Record<string, number>;
  epochGroupCounts: Record<string, number>;
}> {
  const activeCounts: Record<string, number> = {};
  const epochCounts: Record<string, number> = {};
  const activeGroupCounts: Record<string, number> = {};
  const epochGroupCounts: Record<string, number> = {};

  try {
    const { data, error } = await supabase
      .from('chat_conversations')
      .select('assigned_to, status, metadata, updated_at')
      .not('assigned_to', 'is', null);

    if (error || !data) return { activeCounts, epochCounts, activeGroupCounts, epochGroupCounts };

    const epochMs = epochAt ? new Date(epochAt).getTime() : null;

    for (const row of data as Array<{
      assigned_to: string | null;
      status: string;
      metadata: Record<string, any> | null;
      updated_at: string;
    }>) {
      const groupId = row.metadata?.assigned_group_id as string | undefined;

      // Track active workload across all assigned agents and groups
      if (row.status === 'active') {
        const ids = new Set<string>();
        if (row.assigned_to) ids.add(row.assigned_to);
        if (Array.isArray(row.metadata?.assigned_agent_ids)) {
          row.metadata.assigned_agent_ids.forEach((id: string) => {
            if (id) ids.add(id);
          });
        }
        ids.forEach((id) => {
          activeCounts[id] = (activeCounts[id] || 0) + 1;
        });

        if (groupId) {
          activeGroupCounts[groupId] = (activeGroupCounts[groupId] || 0) + 1;
        }
      }

      // Track current-epoch auto-routed count (never mixes old manual/pre-epoch assignments)
      if (row.assigned_to && row.metadata?.auto_routed === true) {
        const assignedAtStr = row.metadata?.assigned_at || row.updated_at;
        const assignedMs = assignedAtStr ? new Date(assignedAtStr).getTime() : 0;
        if (epochMs === null || assignedMs >= epochMs) {
          epochCounts[row.assigned_to] = (epochCounts[row.assigned_to] || 0) + 1;
          if (groupId) {
            epochGroupCounts[groupId] = (epochGroupCounts[groupId] || 0) + 1;
          }
        }
      }
    }
  } catch (err) {
    console.error('fetchRoutingWorkloadCounts error:', err);
  }

  return { activeCounts, epochCounts, activeGroupCounts, epochGroupCounts };
}

/**
 * Resolve effective per-brand config (falling back to global ChatSystemConfig when brand_configs[slug] is not yet customized).
 */
export const DEFAULT_LEAD_STAGE_TAGS: ChatTagOption[] = [
  { label: 'Interest', color: '#2563EB' },
  { label: 'Quality', color: '#D97706' },
  { label: 'Closed', color: '#059669' },
  { label: 'Error', color: '#DC2626' },
];

export const DEFAULT_CUSTOMER_TYPE_TAGS: ChatTagOption[] = [
  { label: 'Homeowner', color: '#4F46E5' },
  { label: 'Interior Designer', color: '#DB2777' },
  { label: 'Architect', color: '#0D9488' },
  { label: 'Turnkey', color: '#7C3AED' },
  { label: 'Constructor', color: '#EA580C' },
];

export const DEFAULT_QUICK_REPLIES: string[] = [
  'สวัสดีครับ ยินดีให้บริการครับ มีอะไรให้เราช่วยดูแลวันนี้ครับ?',
  'ขออภัยที่ตอบกลับล่าช้าครับ ทางเรากำลังตรวจสอบข้อมูลให้อยู่นะครับ',
  'ขออนุญาตสอบถามข้อมูลเพิ่มเติม เพื่อประสานงานให้ฝ่ายที่เกี่ยวข้องครับ',
  'ขอบคุณที่ติดต่อสอบถามเข้ามาครับ หากมีข้อสงสัยเพิ่มเติมสอบถามได้ตลอดเวลานะครับ',
  'สินค้าชิ้นนี้มีพร้อมส่งครับ จัดส่งได้ภายใน 1-2 วันทำการครับ',
];

export function getBrandTags(
  systemConfig: ChatSystemConfig,
  brandSlug?: string | null
): { leadTags: ChatTagOption[]; customerTypeTags: ChatTagOption[]; quickReplies: string[] } {
  const norm = normalizeBrandSlug(brandSlug);
  const brandCfg = norm && systemConfig.brand_configs ? systemConfig.brand_configs[norm] : undefined;
  const leadTags =
    brandCfg?.lead_tags && brandCfg.lead_tags.length > 0
      ? brandCfg.lead_tags
      : systemConfig.lead_tags && systemConfig.lead_tags.length > 0
      ? systemConfig.lead_tags
      : DEFAULT_LEAD_STAGE_TAGS;
  const customerTypeTags =
    brandCfg?.customer_type_tags && brandCfg.customer_type_tags.length > 0
      ? brandCfg.customer_type_tags
      : systemConfig.customer_type_tags && systemConfig.customer_type_tags.length > 0
      ? systemConfig.customer_type_tags
      : DEFAULT_CUSTOMER_TYPE_TAGS;
  const quickReplies =
    brandCfg?.quick_replies && brandCfg.quick_replies.length > 0
      ? brandCfg.quick_replies
      : systemConfig.quick_replies && systemConfig.quick_replies.length > 0
      ? systemConfig.quick_replies
      : DEFAULT_QUICK_REPLIES;
  return { leadTags, customerTypeTags, quickReplies };
}

export function getBrandChatConfig(
  systemConfig: ChatSystemConfig,
  brandSlug?: string | null
): BrandChatConfig {
  const norm = normalizeBrandSlug(brandSlug);
  const existing = norm && systemConfig.brand_configs ? systemConfig.brand_configs[norm] : undefined;

  const agentConfigs: Record<string, BrandMemberRule> = {};
  Object.entries(systemConfig.agent_weights || {}).forEach(([uid, w]) => {
    const allowed = (w.allowed_brands || []).map(normalizeBrandSlug).filter(Boolean);
    const explicitlyInBrand = norm ? allowed.includes(norm) : false;
    const activeAllBrands = allowed.length === 0 && !w.is_paused;
    if (!norm || explicitlyInBrand || activeAllBrands) {
      agentConfigs[uid] = {
        weight: w.weight ?? 1,
        pct: undefined,
        order: undefined,
        quota_per_round: 1,
        max_active_chats: w.max_active_chats ?? 0,
        is_paused: w.is_paused ?? false,
      };
    }
  });

  const groupConfigs: Record<string, BrandMemberRule> = {};
  Object.entries(systemConfig.group_weights || {}).forEach(([gid, w]) => {
    const allowed = (w.allowed_brands || []).map(normalizeBrandSlug).filter(Boolean);
    const matchesBrand = !norm || allowed.length === 0 || allowed.includes(norm);
    if (matchesBrand) {
      groupConfigs[gid] = {
        weight: w.weight ?? 1,
        pct: undefined,
        order: undefined,
        quota_per_round: 1,
        max_active_chats: w.max_active_chats ?? 0,
        is_paused: w.is_paused ?? false,
      };
    }
  });

  const base: BrandChatConfig = {
    reply_policy: systemConfig.reply_policy || 'everyone',
    visibility_policy: systemConfig.visibility_policy || 'all',
    auto_assign_first_responder: systemConfig.auto_assign_first_responder ?? true,
    auto_routing_enabled: systemConfig.auto_routing_enabled ?? true,
    routing_target_mode: systemConfig.routing_target_mode === 'groups' ? 'groups' : 'agents',
    rotation_style: 'ratio_number',
    routing_working_hours_only: systemConfig.routing_working_hours_only ?? false,
    working_hours_start: systemConfig.working_hours_start || '08:30',
    working_hours_end: systemConfig.working_hours_end || '18:00',
    agent_configs: agentConfigs,
    group_configs: groupConfigs,
  };

  if (!existing) return base;
  return {
    ...base,
    ...existing,
    agent_configs: existing.agent_configs || base.agent_configs,
    group_configs: existing.group_configs || base.group_configs,
  };
}

function pickByQueueQuota<T extends { id: string }>(
  candidates: T[],
  rulesMap: Record<string, BrandMemberRule>,
  epochCounts: Record<string, number>,
  activeCounts: Record<string, number>
): T | null {
  const available = candidates.filter((item) => {
    const rule = rulesMap[item.id];
    if (rule?.is_paused) return false;
    const maxActive = rule?.max_active_chats ?? 0;
    if (maxActive > 0 && (activeCounts[item.id] || 0) >= maxActive) return false;
    return true;
  });
  if (available.length === 0) return null;

  const sorted = [...available].sort(
    (a, b) => (rulesMap[a.id]?.order ?? 999) - (rulesMap[b.id]?.order ?? 999)
  );

  let best = sorted[0];
  let bestRounds = Infinity;
  for (const item of sorted) {
    const quota = Math.max(1, rulesMap[item.id]?.quota_per_round ?? 1);
    const count = epochCounts[item.id] || 0;
    const completedRounds = Math.floor(count / quota);
    if (completedRounds < bestRounds) {
      bestRounds = completedRounds;
      best = item;
    }
  }
  return best;
}

// Generic deficit-based weighted percentage selector shared by both agent & care-group routing
export function pickByDeficit<T extends { id: string }>(
  eligible: T[],
  weightsMap: Record<string, AgentWeightConfig>,
  epochCounts: Record<string, number> = {},
  activeCounts: Record<string, number> = {}
): T | null {
  const underCap = eligible.filter((item) => {
    const cfg = weightsMap[item.id];
    if (cfg?.is_paused) return false;
    const maxActive = cfg?.max_active_chats ?? 0;
    if (maxActive > 0 && (activeCounts[item.id] || 0) >= maxActive) return false;
    return true;
  });

  if (underCap.length === 0) return null;

  const totalWeight = underCap.reduce(
    (sum, item) => sum + Math.max(1, weightsMap[item.id]?.weight ?? 1),
    0
  );
  const totalEpochAssigned = underCap.reduce(
    (sum, item) => sum + (epochCounts[item.id] || 0),
    0
  );

  let bestItem = underCap[0];
  let bestDeficit = -Infinity;

  for (const item of underCap) {
    const w = Math.max(1, weightsMap[item.id]?.weight ?? 1);
    const count = epochCounts[item.id] || 0;
    const targetShare = w / totalWeight;
    const deficit = targetShare * (totalEpochAssigned + 1) - count;

    const bestW = Math.max(1, weightsMap[bestItem.id]?.weight ?? 1);
    const bestCount = epochCounts[bestItem.id] || 0;

    const isBetter =
      deficit > bestDeficit + 1e-9 ||
      (Math.abs(deficit - bestDeficit) <= 1e-9 &&
        (count / w < bestCount / bestW - 1e-9 ||
          (Math.abs(count / w - bestCount / bestW) <= 1e-9 &&
            (activeCounts[item.id] || 0) < (activeCounts[bestItem.id] || 0))));

    if (isBetter) {
      bestDeficit = deficit;
      bestItem = item;
    }
  }

  return bestItem;
}

// Deficit-based weighted percentage selection for individual agents
export function pickDeficitAgent(
  candidateUsers: User[],
  systemConfig?: ChatSystemConfig,
  epochCounts: Record<string, number> = {},
  activeCounts: Record<string, number> = {},
  brand?: string | null
): User | null {
  const weightsMap = systemConfig?.agent_weights || {};
  const normBrand = brand ? normalizeBrandSlug(brand) : '';
  const brandCfg = normBrand && systemConfig?.brand_configs ? systemConfig.brand_configs[normBrand] : undefined;

  if (brandCfg) {
    if (!brandCfg.auto_routing_enabled || brandCfg.routing_target_mode === 'manual') return null;
    const rulesMap = brandCfg.agent_configs || {};
    const eligible = candidateUsers.filter((u) => {
      if (u.status && u.status !== 'active') return false;
      const rule = rulesMap[u.id];
      if (!rule || rule.is_paused) return false;
      return true;
    });
    if (brandCfg.rotation_style === 'queue_quota') {
      return pickByQueueQuota(eligible, rulesMap, epochCounts, activeCounts);
    }
    const effectiveWeights: Record<string, AgentWeightConfig> = {};
    eligible.forEach((u) => {
      const r = rulesMap[u.id];
      effectiveWeights[u.id] = {
        weight: brandCfg.rotation_style === 'percentage' ? Math.max(0, r.pct ?? r.weight ?? 0) : Math.max(1, r.weight ?? 1),
        max_active_chats: r.max_active_chats ?? 0,
        is_paused: r.is_paused,
      };
    });
    return pickByDeficit(eligible, effectiveWeights, epochCounts, activeCounts);
  }

  const activeUsers = candidateUsers.filter((u) => {
    if (u.status && u.status !== 'active') return false;
    if (brand !== undefined && !isBrandAllowed(weightsMap[u.id]?.allowed_brands, brand)) return false;
    return true;
  });
  return pickByDeficit(activeUsers, weightsMap, epochCounts, activeCounts);
}

// Deficit-based weighted percentage selection for named care groups
export function pickDeficitCareGroup(
  candidateGroups: ChatCareGroup[],
  availableUsers: User[],
  systemConfig?: ChatSystemConfig,
  epochGroupCounts: Record<string, number> = {},
  activeGroupCounts: Record<string, number> = {},
  brand?: string | null
): ChatCareGroup | null {
  const activeUserIds = new Set(
    availableUsers.filter((u) => !u.status || u.status === 'active').map((u) => u.id)
  );
  const groupWeightsMap = systemConfig?.group_weights || {};
  const validGroups = candidateGroups.filter((g) => {
    if (!(g.agent_ids || []).some((id) => activeUserIds.has(id))) return false;
    const allowedBrands =
      g.allowed_brands && g.allowed_brands.length > 0
        ? g.allowed_brands
        : groupWeightsMap[g.id]?.allowed_brands;
    if (brand !== undefined && !isBrandAllowed(allowedBrands, brand)) return false;
    return true;
  });
  return pickByDeficit(validGroups, groupWeightsMap, epochGroupCounts, activeGroupCounts);
}

// Check working hours in Asia/Bangkok timezone
export function isWithinWorkingHours(systemConfig: ChatSystemConfig): boolean {
  if (!systemConfig.routing_working_hours_only) return true;
  const nowBkk = new Date().toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const start = systemConfig.working_hours_start || '08:30';
  const end = systemConfig.working_hours_end || '18:00';
  if (start <= end) {
    return nowBkk >= start && nowBkk <= end;
  }
  // Overnight shift support
  return nowBkk >= start || nowBkk <= end;
}

// 4. Randomize (by target % deficit), round-robin, or shared team assignment from routing group
export function pickAgentFromGroup(
  group: ChatRoutingGroup,
  availableUsers: User[],
  systemConfig?: ChatSystemConfig,
  workload?: {
    epochCounts?: Record<string, number>;
    activeCounts?: Record<string, number>;
  }
): {
  agentId: string;
  updatedGroup: ChatRoutingGroup;
  assignedAgentIds: string[];
  isShared: boolean;
} | null {
  if (!group || !group.agent_ids || group.agent_ids.length === 0) return null;

  const weightsMap = systemConfig?.agent_weights || {};
  const activeCounts = workload?.activeCounts || {};
  const epochCounts = workload?.epochCounts || {};

  // Strictly exclude paused or inactive users (NO fallback to paused users!)
  const eligibleUsers = group.agent_ids
    .map((id) => availableUsers.find((u) => u.id === id))
    .filter((u): u is User => {
      if (!u) return false;
      if (u.status && u.status !== 'active') return false;
      const cfg = weightsMap[u.id];
      if (cfg?.is_paused) return false;
      const maxActive = cfg?.max_active_chats ?? 0;
      if (maxActive > 0 && (activeCounts[u.id] || 0) >= maxActive) return false;
      return true;
    });

  if (eligibleUsers.length === 0) return null;

  const updatedGroup = { ...group };
  let selectedId = eligibleUsers[0].id;
  let assignedAgentIds: string[] = eligibleUsers.map((u) => u.id);
  const isShared = group.mode === 'shared';

  if (group.mode === 'shared') {
    if (group.agents_per_customer && typeof group.agents_per_customer === 'number' && group.agents_per_customer > 0) {
      assignedAgentIds = assignedAgentIds.slice(0, group.agents_per_customer);
    }
    selectedId = assignedAgentIds[0];
  } else if (group.mode === 'random') {
    const picked = pickDeficitAgent(eligibleUsers, systemConfig, epochCounts, activeCounts);
    if (!picked) return null;
    selectedId = picked.id;
    assignedAgentIds = [selectedId];
  } else {
    // Round-robin through eligible non-paused, under-capacity users
    const lastIdx = group.last_assigned_index ?? -1;
    const nextIdx = (lastIdx + 1) % eligibleUsers.length;
    selectedId = eligibleUsers[nextIdx].id;
    updatedGroup.last_assigned_index = nextIdx;
    assignedAgentIds = [selectedId];
  }

  return { agentId: selectedId, updatedGroup, assignedAgentIds, isShared };
}

// 5. Bulk Auto-assign unassigned conversations (respects % deficit, max_active_chats, working hours, never touches already-assigned chats)
export async function autoAssignConversations(
  conversations: ChatConversation[],
  groups: ChatRoutingGroup[],
  users: User[],
  options?: {
    ignoreWorkingHours?: boolean;
    ignoreAutoRoutingFlag?: boolean;
    configOverride?: ChatSystemConfig;
  }
): Promise<{ assignedCount: number; updatedGroups: ChatRoutingGroup[] }> {
  const systemConfig = options?.configOverride || (await fetchChatSystemConfig());
  if (!options?.ignoreAutoRoutingFlag && !systemConfig.auto_routing_enabled) {
    return { assignedCount: 0, updatedGroups: groups };
  }

  if (!options?.ignoreWorkingHours && !isWithinWorkingHours(systemConfig)) {
    console.log('Outside working hours for auto-routing, skipping.');
    return { assignedCount: 0, updatedGroups: groups };
  }

  const [accessUsers, careGroups, workload] = await Promise.all([
    fetchChatAccessUsers(),
    fetchChatCareGroups(),
    fetchRoutingWorkloadCounts(systemConfig.routing_epoch_at),
  ]);

  const activeCounts = { ...workload.activeCounts };
  const epochCounts = { ...workload.epochCounts };
  const activeGroupCounts = { ...workload.activeGroupCounts };
  const epochGroupCounts = { ...workload.epochGroupCounts };
  let currentGroups = [...groups];
  let assignedCount = 0;

  for (const conv of conversations) {
    // CRITICAL RULE: Never touch or merge customers who already have a caretaker!
    if (isConversationAssigned(conv)) continue;

    const brandSlug = normalizeBrandSlug(conv.brand);
    let group = currentGroups.find(
      (g) => g.is_active && normalizeBrandSlug(g.brand) === brandSlug && g.agent_ids.length > 0
    );
    if (!group) {
      group = currentGroups.find((g) => g.is_active && g.brand === 'all' && g.agent_ids.length > 0);
    }

    let pickedAgentId: string | null = null;
    let displayName = 'แอดมิน';
    let assignedAgentIds: string[] = [];
    let groupId: string | null = null;
    let groupName: string | null = null;
    let avatarUrlVal: string | null | undefined = null;

    if (group) {
      const pick = pickAgentFromGroup(group, users, systemConfig, { epochCounts, activeCounts });
      if (!pick) continue;

      currentGroups = currentGroups.map((g) => (g.id === pick.updatedGroup.id ? pick.updatedGroup : g));
      const userObj = users.find((u) => u.id === pick.agentId);
      const agentName = userObj ? userObj.nickname || userObj.first_name : 'แอดมิน';

      pickedAgentId = pick.agentId;
      displayName = pick.isShared ? `กลุ่ม: ${group.name}` : agentName;
      assignedAgentIds = pick.assignedAgentIds;
      groupId = group.id;
      groupName = group.name;
      avatarUrlVal = userObj?.avatar_url;
    } else if (systemConfig.routing_target_mode === 'groups') {
      const pickedGrp = pickDeficitCareGroup(careGroups, users, systemConfig, epochGroupCounts, activeGroupCounts, conv.brand);
      if (!pickedGrp) continue;

      const activeMemberIds = (pickedGrp.agent_ids || []).filter((id) => {
        const u = users.find((usr) => usr.id === id);
        return u && (!u.status || u.status === 'active');
      });
      if (activeMemberIds.length === 0) continue;

      const primaryUser = users.find((u) => u.id === activeMemberIds[0]);
      pickedAgentId = activeMemberIds[0];
      displayName = pickedGrp.name;
      assignedAgentIds = activeMemberIds;
      groupId = pickedGrp.id;
      groupName = pickedGrp.name;
      avatarUrlVal = primaryUser?.avatar_url;
    } else {
      // No routing group configured: route directly using active Section 3 staff in /chat-settings by % deficit & brand lock!
      const defaultPool = getEligibleActiveAgents(users, accessUsers, systemConfig, currentGroups);
      const picked = pickDeficitAgent(defaultPool, systemConfig, epochCounts, activeCounts, conv.brand);
      if (!picked) continue;

      pickedAgentId = picked.id;
      displayName = picked.nickname || picked.first_name || 'แอดมิน';
      assignedAgentIds = [picked.id];
      avatarUrlVal = picked.avatar_url;
    }

    if (!pickedAgentId) continue;

    const success = await assignConversation(conv.id, {
      id: pickedAgentId,
      name: displayName,
      avatar: avatarUrlVal,
      groupId,
      groupName,
      assignedAgentIds,
      autoRouted: true,
      skipIfAssigned: true,
    });

    if (success) {
      assignedCount++;
      epochCounts[pickedAgentId] = (epochCounts[pickedAgentId] || 0) + 1;
      assignedAgentIds.forEach((id) => {
        activeCounts[id] = (activeCounts[id] || 0) + 1;
      });
      if (groupId) {
        epochGroupCounts[groupId] = (epochGroupCounts[groupId] || 0) + 1;
        activeGroupCounts[groupId] = (activeGroupCounts[groupId] || 0) + 1;
      }
    }
  }

  if (assignedCount > 0 && currentGroups.length > 0) {
    await saveChatRoutingGroups(currentGroups);
  }

  return { assignedCount, updatedGroups: currentGroups };
}

// 6. Chat System Configuration & Policy
export const DEFAULT_CHAT_SYSTEM_CONFIG: ChatSystemConfig = {
  reply_policy: 'everyone',
  visibility_policy: 'all',
  auto_assign_first_responder: true,
  auto_routing_enabled: true,
  routing_target_mode: 'agents',
  routing_working_hours_only: false,
  working_hours_start: '08:30',
  working_hours_end: '18:00',
  default_fallback_agent_id: null,
  routing_epoch_at: null,
  agent_weights: {},
  group_weights: {},
};

export async function fetchChatSystemConfig(): Promise<ChatSystemConfig> {
  try {
    const { data, error } = await supabase
      .from('settings')
      .select('value')
      .eq('key', 'chat_system_config')
      .maybeSingle();

    if (error) throw error;
    if (!data?.value) return DEFAULT_CHAT_SYSTEM_CONFIG;
    const parsed = typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
    return { ...DEFAULT_CHAT_SYSTEM_CONFIG, ...parsed };
  } catch (err) {
    console.error('fetchChatSystemConfig error:', err);
    return DEFAULT_CHAT_SYSTEM_CONFIG;
  }
}

export type RedistributeTargetMode = 'unassign' | 'ratio' | 'ordered';

export interface RedistributionPlanItem {
  conv: ChatConversation;
  targetAgentId: string | null;
  targetAgentName: string | null;
}

export interface RedistributionPlanSummary {
  matchedConvs: ChatConversation[];
  items: RedistributionPlanItem[];
  assignedCount: number;
  unassignedCount: number;
  targetCounts: Record<string, number>;
}

/**
 * Compute a deterministic preview/execution plan for safely unassigning or redistributing
 * a selected subset of active conversations.
 */
export function computeRedistributionPlan(params: {
  conversations: ChatConversation[];
  selectedSources: string[];
  brandFilter: string;
  mode: RedistributeTargetMode;
  orderedTargetIds: string[];
  respectBrandLock: boolean;
  users: User[];
  accessUsers: ChatAccessUser[];
  systemConfig: ChatSystemConfig;
  initialActiveCounts?: Record<string, number>;
  initialEpochCounts?: Record<string, number>;
}): RedistributionPlanSummary {
  const {
    conversations,
    selectedSources,
    brandFilter,
    mode,
    orderedTargetIds,
    respectBrandLock,
    users,
    accessUsers,
    systemConfig,
    initialActiveCounts = {},
    initialEpochCounts = {},
  } = params;

  const sourceSet = new Set(selectedSources);
  if (sourceSet.size === 0) {
    return { matchedConvs: [], items: [], assignedCount: 0, unassignedCount: 0, targetCounts: {} };
  }

  const normalizedBrandFilter = brandFilter === 'all' ? 'all' : normalizeBrandSlug(brandFilter);

  const matchedConvs = conversations.filter((conv) => {
    if (conv.status === 'resolved') return false;
    if (normalizedBrandFilter !== 'all' && normalizeBrandSlug(conv.brand) !== normalizedBrandFilter) {
      return false;
    }
    const assignedIds = getConversationAgentIds(conv);
    if (assignedIds.length === 0) {
      return sourceSet.has('__unassigned__');
    }
    return assignedIds.some((id) => sourceSet.has(id));
  });

  if (matchedConvs.length === 0) {
    return { matchedConvs: [], items: [], assignedCount: 0, unassignedCount: 0, targetCounts: {} };
  }

  // Subtract moved conversations from simulated active/epoch counts so ratio balancing reflects post-move load
  const simActiveCounts: Record<string, number> = { ...initialActiveCounts };
  const simEpochCounts: Record<string, number> = { ...initialEpochCounts };
  const epochMs = systemConfig.routing_epoch_at ? new Date(systemConfig.routing_epoch_at).getTime() : 0;

  matchedConvs.forEach((conv) => {
    const ids = getConversationAgentIds(conv);
    ids.forEach((id) => {
      if ((simActiveCounts[id] || 0) > 0) simActiveCounts[id] -= 1;
    });
    if (conv.assigned_to && epochMs) {
      const assignedMs = conv.metadata?.assigned_at ? new Date(conv.metadata.assigned_at).getTime() : 0;
      if (assignedMs >= epochMs && (simEpochCounts[conv.assigned_to] || 0) > 0) {
        simEpochCounts[conv.assigned_to] -= 1;
      }
    }
  });

  const eligiblePool = getEligibleActiveAgents(users, accessUsers, systemConfig);
  const targetCounts: Record<string, number> = {};
  const items: RedistributionPlanItem[] = [];
  let assignedCount = 0;
  let unassignedCount = 0;
  let rrCursor = 0;

  for (const conv of matchedConvs) {
    let targetAgentId: string | null = null;
    let targetAgentName: string | null = null;

    if (mode === 'ratio') {
      const picked = pickDeficitAgent(eligiblePool, systemConfig, simEpochCounts, simActiveCounts, conv.brand);
      if (picked) {
        targetAgentId = picked.id;
        targetAgentName = picked.nickname || picked.first_name || 'เซลล์';
        simEpochCounts[picked.id] = (simEpochCounts[picked.id] || 0) + 1;
        simActiveCounts[picked.id] = (simActiveCounts[picked.id] || 0) + 1;
      }
    } else if (mode === 'ordered' && orderedTargetIds.length > 0) {
      for (let offset = 0; offset < orderedTargetIds.length; offset++) {
        const idx = (rrCursor + offset) % orderedTargetIds.length;
        const candidateId = orderedTargetIds[idx];
        const allowedBrands = systemConfig.agent_weights?.[candidateId]?.allowed_brands;
        if (respectBrandLock && !isBrandAllowed(allowedBrands, conv.brand)) {
          continue;
        }
        const candidateUser = users.find((u) => u.id === candidateId);
        targetAgentId = candidateId;
        targetAgentName = candidateUser ? candidateUser.nickname || candidateUser.first_name || 'เซลล์' : 'เซลล์';
        rrCursor = (idx + 1) % orderedTargetIds.length;
        break;
      }
    }

    if (targetAgentId) {
      assignedCount++;
      targetCounts[targetAgentId] = (targetCounts[targetAgentId] || 0) + 1;
    } else {
      unassignedCount++;
    }

    items.push({ conv, targetAgentId, targetAgentName });
  }

  return { matchedConvs, items, assignedCount, unassignedCount, targetCounts };
}

/**
 * Execute a computed redistribution plan on chat_conversations in batches.
 */
export async function executeRedistributionPlan(items: RedistributionPlanItem[]): Promise<number> {
  if (items.length === 0) return 0;

  const nowIso = new Date().toISOString();
  const chunkSize = 25;
  let updated = 0;

  for (let i = 0; i < items.length; i += chunkSize) {
    const batch = items.slice(i, i + chunkSize);
    await Promise.all(
      batch.map(async ({ conv, targetAgentId, targetAgentName }) => {
        const nextMeta: Record<string, unknown> = { ...(conv.metadata || {}) };

        if (targetAgentId) {
          nextMeta.assigned_name = targetAgentName;
          nextMeta.assigned_group_id = null;
          nextMeta.assigned_group_name = null;
          nextMeta.assigned_agent_ids = [targetAgentId];
          nextMeta.assigned_at = nowIso;
          nextMeta.auto_routed = true;
        } else {
          delete nextMeta.assigned_name;
          delete nextMeta.assigned_group_id;
          delete nextMeta.assigned_group_name;
          delete nextMeta.assigned_agent_ids;
          delete nextMeta.assigned_at;
          delete nextMeta.auto_routed;
        }

        const { error } = await supabase
          .from('chat_conversations')
          .update({
            assigned_to: targetAgentId,
            metadata: nextMeta,
            updated_at: nowIso,
          })
          .eq('id', conv.id);

        if (error) throw error;
        updated++;
      })
    );
  }

  return updated;
}

export async function saveChatSystemConfig(config: ChatSystemConfig): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('settings')
      .upsert(
        {
          key: 'chat_system_config',
          value: JSON.stringify(config),
        },
        { onConflict: 'key' }
      );

    if (error) throw error;
    return true;
  } catch (err) {
    console.error('saveChatSystemConfig error:', err);
    return false;
  }
}
