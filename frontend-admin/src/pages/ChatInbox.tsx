import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  Users,
  Lock,

  Send,
  MessageSquare,
  CheckCircle2,
  Clock,
  RotateCcw,
  Sparkles,
  X,
  Volume2,
  VolumeX,
  Plus,
  Radio,
  Copy,
  Check,
  Edit2,
  FileText,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Shuffle,
  ShieldAlert,
  ChevronDown,
  UserCheck,
  AlertCircle,
  Settings as SettingsIcon,
  BarChart3,
  Star,
  Trophy,
  Pin,
  Mail,
  StickyNote,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import api from '../api';
import type { ChatConversation, ChatMessage, ChatChannel, User, ChatRoutingGroup, ChatCareGroup, ChatAccessUser, ChatSystemConfig } from '../types';
import { fetchUsers, fetchMe, uploadFile } from '../services/adminApi';
import { avatarUrl } from '../components/tasks/taskUtils';
import ChatQAReviewModal from '../components/chat/ChatQAReviewModal';
import { updateConversationDealOutcome, formatCurrencyTHB } from '../services/chatAnalyticsService';
import { useQueryParams, useDebouncedUrlSearch } from '../utils/urlParams';
import {
  fetchChatRoutingGroups,
  fetchChatCareGroups,
  saveChatCareGroups,
  haveSameAgentSet,
  upsertExclusiveCareGroup,
  fetchChatAccessUsers,
  hasChatAccess,
  assignConversation,
  pickAgentFromGroup,
  saveChatRoutingGroups,
  fetchChatSystemConfig,
  getBrandChatConfig,
  getBrandTags,
  fetchRoutingWorkloadCounts,
  pickDeficitAgent,
  pickDeficitCareGroup,
  getEligibleActiveAgents,
  getChannelBrandOptions,
  getBrandDisplay,
  normalizeBrandSlug,
  isBrandAllowed,
  getUserAdminBrands,
  isBrandAdminFor,
  sortSalesFirst,
  DEFAULT_CHAT_SYSTEM_CONFIG,
} from '../services/chatRoutingService';
import { LineIcon, FacebookIcon, InstagramIcon } from './ChatSettings';
import { predictCustomerTypeFromMessages } from '../utils/customerTypePredictor';

const LEAD_STAGE_TAGS = [
  { value: 'Interest', color: '#2563EB' },
  { value: 'Quality', color: '#D97706' },
  { value: 'Closed', color: '#059669' },
  { value: 'Error', color: '#DC2626' },
] as const;

const CUSTOMER_TYPE_COLORS: Record<string, string> = {
  Homeowner: '#4F46E5',
  'Interior Designer': '#DB2777',
  Architect: '#0D9488',
  Turnkey: '#7C3AED',
  Constructor: '#EA580C',
};

// Helper: Extract all assigned agents for a conversation (supports multiple caretakers)
function getConversationAgents(conv?: ChatConversation | null, allUsers: User[] = []): User[] {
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
  return Array.from(ids)
    .map((id) => allUsers.find((u) => u.id === id))
    .filter((u): u is User => !!u);
}

export default function ChatInbox() {
  const navigate = useNavigate();
  const { searchParams, patchParams, getParam, getEnumParam } = useQueryParams();
  const deepLinkedConvRef = useRef<string | null>(null);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [routingGroups, setRoutingGroups] = useState<ChatRoutingGroup[]>([]);
  const [careGroups, setCareGroups] = useState<ChatCareGroup[]>([]);
  const [accessUsers, setAccessUsers] = useState<ChatAccessUser[]>([]);
  const [accessChecked, setAccessChecked] = useState(false);
  const [systemConfig, setSystemConfig] = useState<ChatSystemConfig>(DEFAULT_CHAT_SYSTEM_CONFIG);
  const [isAllowed, setIsAllowed] = useState(true);

  const assignFilter = getEnumParam('assign', ['all', 'mine', 'unassigned'] as const, 'all');
  const setAssignFilter = useCallback(
    (val: 'all' | 'mine' | 'unassigned') => patchParams({ assign: val === 'all' ? null : val }),
    [patchParams]
  );
  const [isAssigning, setIsAssigning] = useState(false);
  const [showAssignDropdown, setShowAssignDropdown] = useState(false);
  const [assignModalConv, setAssignModalConv] = useState<ChatConversation | null>(null);
  const [assignGroupNameInput, setAssignGroupNameInput] = useState('');
  const [qaModalConfig, setQaModalConfig] = useState<{ open: boolean; focus: 'outcome' | 'qa' }>({
    open: false,
    focus: 'outcome',
  });
  const [assignSearch, setAssignSearch] = useState('');

  const resolveConvGroupName = useCallback(
    (conv: ChatConversation | null): string | null => {
      if (!conv) return null;
      if (conv.metadata?.assigned_group_name) {
        return String(conv.metadata.assigned_group_name);
      }
      const gid = conv.metadata?.assigned_group_id;
      if (gid) {
        const matched = careGroups.find((g) => g.id === gid);
        if (matched?.name) return matched.name;
      }
      const linked = careGroups.find((g) => (g.customer_ids || []).includes(conv.id));
      if (linked?.name && getConversationAgents(conv, users).length > 1) {
        return linked.name;
      }
      return null;
    },
    [careGroups, users]
  );

  useEffect(() => {
    if (assignModalConv) {
      setAssignGroupNameInput(resolveConvGroupName(assignModalConv) || '');
    } else {
      setAssignGroupNameInput('');
    }
  }, [assignModalConv?.id, assignModalConv?.metadata?.assigned_group_name, resolveConvGroupName]);

  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [selectedConv, setSelectedConv] = useState<ChatConversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingConvs, setLoadingConvs] = useState(true);
  const [hasMoreConvs, setHasMoreConvs] = useState(false);
  const [loadingMoreConvs, setLoadingMoreConvs] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [inputMessage, setInputMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [sendErrorModal, setSendErrorModal] = useState<{
    title: string;
    message: string;
    detail?: string;
    is24hWindow?: boolean;
    retryMsg?: ChatMessage;
  } | null>(null);
  const [showNoteEditor, setShowNoteEditor] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [convContextMenu, setConvContextMenu] = useState<{
    conv: ChatConversation;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (!convContextMenu) return;
    const close = () => setConvContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [convContextMenu]);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<
    Array<{ id: string; file: File; previewUrl: string | null; isImage: boolean }>
  >([]);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const dragCounterRef = useRef(0);
  const chatFileInputRef = useRef<HTMLInputElement>(null);

  const queueChatFiles = (files: FileList | File[]) => {
    const arr = Array.from(files);
    const next: Array<{ id: string; file: File; previewUrl: string | null; isImage: boolean }> = [];
    for (const file of arr) {
      if (file.size > 20 * 1024 * 1024) {
        alert(`ไฟล์ "${file.name}" มีขนาดเกิน 20 MB ครับ`);
        continue;
      }
      const isImage = file.type.startsWith('image/');
      next.push({
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        previewUrl: isImage ? URL.createObjectURL(file) : null,
        isImage,
      });
    }
    if (next.length > 0) {
      setPendingAttachments((prev) => [...prev, ...next]);
    }
  };

  const removePendingAttachment = (id: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== id);
    });
  };

  // Filters & Search (persisted in URL search params across page refreshes)
  const {
    value: search,
    setValue: setSearch,
    flush: flushSearch,
    clear: clearSearch,
  } = useDebouncedUrlSearch('q', 150);
  const platformFilter = getEnumParam('platform', ['all', 'line', 'facebook', 'instagram'] as const, 'all');
  const setPlatformFilter = useCallback(
    (val: 'all' | 'line' | 'facebook' | 'instagram') => patchParams({ platform: val === 'all' ? null : val }),
    [patchParams]
  );
  const brandFilter = getParam('brand', 'all') || 'all';
  const setBrandFilter = useCallback(
    (val: string) => patchParams({ brand: !val || val === 'all' ? null : val }),
    [patchParams]
  );
  const statusFilter = getEnumParam('status', ['all', 'active', 'unread', 'unreplied', 'resolved'] as const, 'active');
  const setStatusFilter = useCallback(
    (val: 'all' | 'active' | 'unread' | 'resolved') => patchParams({ status: val === 'active' ? null : val }),
    [patchParams]
  );

  const handleSelectConversation = useCallback(
    (conv: ChatConversation) => {
      deepLinkedConvRef.current = conv.id;
      setSelectedConv(conv);
      patchParams({ convId: conv.id });
    },
    [patchParams]
  );

  // Mouse drag-to-scroll for Brands bar
  const brandScrollRef = useRef<HTMLDivElement>(null);
  const [isBrandDragging, setIsBrandDragging] = useState(false);
  const brandStartX = useRef(0);
  const brandScrollStart = useRef(0);
  const brandHasDragged = useRef(false);

  const handleBrandMouseDown = (e: React.MouseEvent) => {
    if (!brandScrollRef.current) return;
    setIsBrandDragging(true);
    brandHasDragged.current = false;
    brandStartX.current = e.pageX - brandScrollRef.current.offsetLeft;
    brandScrollStart.current = brandScrollRef.current.scrollLeft;
  };

  const handleBrandMouseMove = (e: React.MouseEvent) => {
    if (!isBrandDragging || !brandScrollRef.current) return;
    e.preventDefault();
    const x = e.pageX - brandScrollRef.current.offsetLeft;
    const walk = (x - brandStartX.current) * 1.5;
    if (Math.abs(walk) > 4) {
      brandHasDragged.current = true;
    }
    brandScrollRef.current.scrollLeft = brandScrollStart.current - walk;
  };

  const handleBrandMouseUp = () => {
    setIsBrandDragging(false);
  };

  // Multi-Channel (Multi-Brand LINE OA, FB & IG)
  const [channels, setChannels] = useState<ChatChannel[]>([]);
  const [showChannelsModal, setShowChannelsModal] = useState(false);
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);
  const [newBrandName, setNewBrandName] = useState('');
  const [newBrandSlug, setNewBrandSlug] = useState('');
  const [newChannelToken, setNewChannelToken] = useState('');
  const [newChannelId, setNewChannelId] = useState('');
  const [newBrandLogo, setNewBrandLogo] = useState('');
  const [newChannelPlatform, setNewChannelPlatform] = useState<'line' | 'facebook' | 'instagram'>('line');
  const [channelSaving, setChannelSaving] = useState(false);
  const [channelError, setChannelError] = useState('');

  // Sound settings
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('chat_inbox_sound_enabled') !== 'false';
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('chat_inbox_sound_enabled', String(soundEnabled));
    } catch {
      // ignore storage errors
    }
  }, [soundEnabled]);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [isEditingName, setIsEditingName] = useState(false);
  const [editNameValue, setEditNameValue] = useState('');

  const CONV_PAGE_SIZE = 40;
  const MESSAGE_PAGE_SIZE = 40;
  const convLoadedCountRef = useRef(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const currentConvIdRef = useRef<string | null>(null);
  const shouldScrollToBottomRef = useRef(true);
  const prevScrollHeightRef = useRef<number | null>(null);
  const lastConvSyncAtRef = useRef<string>(new Date().toISOString());
  const lastWakeSyncMsRef = useRef<number>(0);
  const latestMsgCreatedAtRef = useRef<string | null>(null);
  const outboundAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const messageCacheRef = useRef<Map<string, { messages: ChatMessage[]; hasMore: boolean }>>(new Map());
  const conversationsRef = useRef<ChatConversation[]>([]);

  currentConvIdRef.current = selectedConv?.id || null;
  latestMsgCreatedAtRef.current = messages.length > 0 ? messages[messages.length - 1].created_at : null;
  conversationsRef.current = conversations;

  useEffect(() => {
    const activeId = currentConvIdRef.current;
    if (!activeId || loadingMessages) return;
    const cache = messageCacheRef.current;
    cache.delete(activeId);
    cache.set(activeId, { messages, hasMore: hasMoreMessages });
    if (cache.size > 30) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
  }, [messages, hasMoreMessages, loadingMessages]);

  // Auto scroll to bottom of messages
  const scrollToBottom = useCallback((smooth = false) => {
    const el = messagesContainerRef.current;
    if (el) {
      if (smooth) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      } else {
        el.scrollTop = el.scrollHeight;
      }
      return;
    }
    messagesEndRef.current?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  useLayoutEffect(() => {
    const el = messagesContainerRef.current;
    if (prevScrollHeightRef.current !== null && el) {
      const diff = el.scrollHeight - prevScrollHeightRef.current;
      el.scrollTop = Math.max(0, diff);
      prevScrollHeightRef.current = null;
      return;
    }
    if (shouldScrollToBottomRef.current) {
      scrollToBottom(false);
      const raf = requestAnimationFrame(() => scrollToBottom(false));
      const t = setTimeout(() => {
        if (shouldScrollToBottomRef.current) scrollToBottom(false);
      }, 80);
      return () => {
        cancelAnimationFrame(raf);
        clearTimeout(t);
      };
    }
  }, [messages, scrollToBottom]);

  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  // Play notification sound
  const playNotificationSound = useCallback(() => {
    if (!soundEnabledRef.current) return;
    try {
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, audioCtx.currentTime); // D5
      osc.frequency.setValueAtTime(880, audioCtx.currentTime + 0.1); // A5
      gain.gain.setValueAtTime(0.15, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.3);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.35);
    } catch {
      // AudioContext might be blocked until user interacts
    }
  }, []);

  // 1. Fetch Initial Conversations (Paginated to reduce Supabase egress)
  const fetchConversations = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('chat_conversations')
        .select('*')
        .order('last_message_at', { ascending: false })
        .range(0, CONV_PAGE_SIZE);

      if (error) {
        console.error('Error fetching chat_conversations:', error);
      } else {
        const rows = (data || []) as ChatConversation[];
        const hasMore = rows.length > CONV_PAGE_SIZE;
        const page = hasMore ? rows.slice(0, CONV_PAGE_SIZE) : rows;
        convLoadedCountRef.current = page.length;
        setHasMoreConvs(hasMore);
        setConversations(page);
        lastConvSyncAtRef.current = new Date().toISOString();
      }
    } catch (err) {
      console.error('Failed to load conversations:', err);
    } finally {
      setLoadingConvs(false);
    }
  }, []);

  // Load older conversations when scrolling down the left list
  const loadMoreConversations = useCallback(async () => {
    if (loadingMoreConvs || !hasMoreConvs || loadingConvs) return;
    setLoadingMoreConvs(true);
    try {
      const from = convLoadedCountRef.current;
      const { data, error } = await supabase
        .from('chat_conversations')
        .select('*')
        .order('last_message_at', { ascending: false })
        .range(from, from + CONV_PAGE_SIZE);

      if (error) {
        console.error('Error loading more conversations:', error);
        return;
      }

      const rows = (data || []) as ChatConversation[];
      const hasMore = rows.length > CONV_PAGE_SIZE;
      const page = hasMore ? rows.slice(0, CONV_PAGE_SIZE) : rows;
      convLoadedCountRef.current = from + page.length;
      setHasMoreConvs(hasMore);

      if (page.length > 0) {
        setConversations((prev) => {
          const byId = new Map(prev.map((c) => [c.id, c]));
          for (const row of page) {
            if (!byId.has(row.id)) byId.set(row.id, row);
          }
          return Array.from(byId.values()).sort(
            (a, b) => new Date(b.last_message_at || 0).getTime() - new Date(a.last_message_at || 0).getTime()
          );
        });
      }
    } catch (err) {
      console.error('Failed to load more conversations:', err);
    } finally {
      setLoadingMoreConvs(false);
    }
  }, [hasMoreConvs, loadingMoreConvs, loadingConvs]);

  // Incremental Sync: pull ONLY conversations/messages changed since last sync (near-zero egress)
  const syncIncrementalChanges = useCallback(async () => {
    try {
      const baseMs = new Date(lastConvSyncAtRef.current).getTime();
      const sinceIso = new Date(
        (Number.isFinite(baseMs) ? baseMs : Date.now()) - 5000
      ).toISOString();
      const nowIso = new Date().toISOString();

      const { data: updatedConvs, error: convErr } = await supabase
        .from('chat_conversations')
        .select('*')
        .or(`last_message_at.gt.${sinceIso},updated_at.gt.${sinceIso}`)
        .order('last_message_at', { ascending: false });

      if (!convErr && updatedConvs) {
        lastConvSyncAtRef.current = nowIso;
        if (updatedConvs.length > 0) {
          setConversations((prev) => {
            const byId = new Map(prev.map((c) => [c.id, c]));
            for (const row of updatedConvs as ChatConversation[]) {
              byId.set(row.id, row);
            }
            return Array.from(byId.values()).sort(
              (a, b) => new Date(b.last_message_at || 0).getTime() - new Date(a.last_message_at || 0).getTime()
            );
          });
          const activeId = currentConvIdRef.current;
          if (activeId) {
            const matched = (updatedConvs as ChatConversation[]).find((c) => c.id === activeId);
            if (matched) setSelectedConv(matched);
          }
        }
      }

      const activeConvId = currentConvIdRef.current;
      const latestMsgAt = latestMsgCreatedAtRef.current;
      if (activeConvId && latestMsgAt) {
        const { data: newerMsgs, error: msgErr } = await supabase
          .from('chat_messages')
          .select('*')
          .eq('conversation_id', activeConvId)
          .gt('created_at', latestMsgAt)
          .order('created_at', { ascending: true })
          .limit(50);

        if (!msgErr && newerMsgs && newerMsgs.length > 0 && currentConvIdRef.current === activeConvId) {
          setMessages((prev) => {
            const existingIds = new Set(prev.map((m) => m.id));
            const uniqueNew = (newerMsgs as ChatMessage[]).filter((m) => !existingIds.has(m.id));
            return uniqueNew.length > 0 ? [...prev, ...uniqueNew] : prev;
          });
        }
      }
    } catch (err) {
      console.error('Incremental chat sync failed:', err);
    }
  }, []);

  // 2. Fetch Latest Messages for Selected Conversation (Paginated + In-Memory Cache)
  const fetchMessages = useCallback(async (convId: string) => {
    shouldScrollToBottomRef.current = true;
    prevScrollHeightRef.current = null;

    const cached = messageCacheRef.current.get(convId);
    if (cached && cached.messages.length > 0) {
      // Instant render from cache (0ms, 0 egress) then pull only newer messages if any
      setMessages(cached.messages);
      setHasMoreMessages(cached.hasMore);
      setLoadingMessages(false);

      const latestAt = cached.messages[cached.messages.length - 1]?.created_at;
      if (latestAt) {
        try {
          const { data: newerData, error: newerErr } = await supabase
            .from('chat_messages')
            .select('*')
            .eq('conversation_id', convId)
            .gt('created_at', latestAt)
            .order('created_at', { ascending: true })
            .limit(MESSAGE_PAGE_SIZE);

          if (!newerErr && newerData && newerData.length > 0 && currentConvIdRef.current === convId) {
            setMessages((prev) => {
              const existingIds = new Set(prev.map((m) => m.id));
              const uniqueNew = (newerData as ChatMessage[]).filter((m) => !existingIds.has(m.id));
              return uniqueNew.length > 0 ? [...prev, ...uniqueNew] : prev;
            });
          }
        } catch {
          // ignore background delta fetch errors
        }
      }

      // Only write unread_count=0 if actually > 0 (avoids noisy Realtime broadcasts)
      const curConv = conversationsRef.current.find((c) => c.id === convId);
      if (!curConv || (curConv.unread_count || 0) > 0) {
        void supabase
          .from('chat_conversations')
          .update({ unread_count: 0 })
          .eq('id', convId)
          .gt('unread_count', 0);
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, unread_count: 0 } : c))
        );
      }
      return;
    }

    setHasMoreMessages(false);
    setLoadingMessages(true);
    try {
      const { data, error } = await supabase
        .from('chat_messages')
        .select('*')
        .eq('conversation_id', convId)
        .order('created_at', { ascending: false })
        .limit(MESSAGE_PAGE_SIZE + 1);

      if (error) {
        console.error('Error fetching messages:', error);
      } else {
        const rows = (data || []) as ChatMessage[];
        const hasMore = rows.length > MESSAGE_PAGE_SIZE;
        const page = (hasMore ? rows.slice(0, MESSAGE_PAGE_SIZE) : rows).reverse();
        setHasMoreMessages(hasMore);
        setMessages(page);
        messageCacheRef.current.set(convId, { messages: page, hasMore });
      }

      // Only mark unread as read if actually > 0 (prevents needless Realtime broadcast to all staff)
      const curConv = conversationsRef.current.find((c) => c.id === convId);
      if (!curConv || (curConv.unread_count || 0) > 0) {
        await supabase
          .from('chat_conversations')
          .update({ unread_count: 0 })
          .eq('id', convId)
          .gt('unread_count', 0);

        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, unread_count: 0 } : c))
        );
      }
    } catch (err) {
      console.error('Failed to load messages:', err);
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  // Load older messages when scrolling up
  const loadOlderMessages = useCallback(async () => {
    const convId = currentConvIdRef.current;
    if (!convId || loadingOlderMessages || !hasMoreMessages || messages.length === 0) return;

    const oldest = messages[0];
    if (!oldest?.created_at) return;

    const el = messagesContainerRef.current;
    prevScrollHeightRef.current = el ? el.scrollHeight : null;
    shouldScrollToBottomRef.current = false;
    setLoadingOlderMessages(true);
    try {
      const { data, error } = await supabase
        .from('chat_messages')
        .select('*')
        .eq('conversation_id', convId)
        .lt('created_at', oldest.created_at)
        .order('created_at', { ascending: false })
        .limit(MESSAGE_PAGE_SIZE + 1);

      if (error) {
        console.error('Error loading older messages:', error);
        prevScrollHeightRef.current = null;
        return;
      }

      const rows = data || [];
      const hasMore = rows.length > MESSAGE_PAGE_SIZE;
      const olderBatch = (hasMore ? rows.slice(0, MESSAGE_PAGE_SIZE) : rows).reverse();
      setHasMoreMessages(hasMore);

      if (olderBatch.length === 0) {
        prevScrollHeightRef.current = null;
        return;
      }

      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => m.id));
        const uniqueOlder = olderBatch.filter((m) => !existingIds.has(m.id));
        return [...uniqueOlder, ...prev];
      });
    } catch (err) {
      console.error('Failed to load older messages:', err);
      prevScrollHeightRef.current = null;
    } finally {
      setLoadingOlderMessages(false);
    }
  }, [hasMoreMessages, loadingOlderMessages, messages]);

  // Load channels
  const fetchChannels = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('chat_channels')
        .select('*')
        .order('created_at', { ascending: true });
      if (!error && data) {
        setChannels(data);
      }
    } catch (err) {
      console.error('Failed to load channels:', err);
    }
  }, []);

  // Load initial system data (current user, all users, routing groups, whitelist)
  useEffect(() => {
    let isMounted = true;
    async function initSystemData() {
      try {
        const [meRes, usersRes, groupsRes, careGroupsRes, accessRes, configRes, authRes] = await Promise.all([
          fetchMe().catch(() => null),
          fetchUsers().catch(() => []),
          fetchChatRoutingGroups().catch(() => []),
          fetchChatCareGroups().catch(() => []),
          fetchChatAccessUsers().catch(() => []),
          fetchChatSystemConfig().catch(() => DEFAULT_CHAT_SYSTEM_CONFIG),
          supabase.auth.getUser().catch(() => ({ data: { user: null } })),
        ]);

        if (!isMounted) return;

        let resolvedUsers = Array.isArray(usersRes) ? usersRes : [];
        if (resolvedUsers.length === 0) {
          try {
            const { data: sbUsers } = await supabase
              .from('users')
              .select('id,auth_id,email,first_name,last_name,nickname,role,status,avatar_url,position,team');
            if (Array.isArray(sbUsers) && sbUsers.length > 0) {
              resolvedUsers = sbUsers as User[];
            }
          } catch {}
        }

        const authUser = authRes?.data?.user || null;
        const authMatchedUser = authUser
          ? resolvedUsers.find(
              (u) =>
                u.auth_id === authUser.id ||
                u.id === authUser.id ||
                (authUser.email && u.email?.toLowerCase() === authUser.email.toLowerCase())
            ) || null
          : null;

        let resolvedMe = meRes || authMatchedUser;
        if (!resolvedMe && authUser) {
          try {
            const { data: sbMe } = await supabase
              .from('users')
              .select('id,auth_id,email,first_name,last_name,nickname,role,status,avatar_url,position,team')
              .or(`auth_id.eq.${authUser.id},id.eq.${authUser.id}${authUser.email ? `,email.ilike.${authUser.email}` : ''}`)
              .limit(1)
              .maybeSingle();
            if (sbMe) resolvedMe = sbMe as User;
          } catch {}
        }

        // If backend /api/users/me returned a different user ID than Supabase public.users (e.g. stale/different DB row with same email),
        // prefer the Supabase user row when checking/applying chat access so whitelist & assignment IDs stay consistent.
        const emailMatchedUser =
          resolvedMe?.email && resolvedUsers.length > 0
            ? resolvedUsers.find((u) => u.email?.toLowerCase() === resolvedMe!.email!.toLowerCase()) || null
            : null;

        const effectiveMe =
          resolvedMe &&
          !hasChatAccess(resolvedMe, accessRes || [], groupsRes || []) &&
          (authMatchedUser || emailMatchedUser) &&
          hasChatAccess(authMatchedUser || emailMatchedUser, accessRes || [], groupsRes || [])
            ? (authMatchedUser || emailMatchedUser)
            : resolvedMe;

        if (!isMounted) return;
        if (effectiveMe) setCurrentUser(effectiveMe);
        if (resolvedUsers.length > 0) setUsers(resolvedUsers);
        if (groupsRes) setRoutingGroups(groupsRes);
        if (careGroupsRes) setCareGroups(careGroupsRes);
        if (accessRes) setAccessUsers(accessRes);
        if (configRes) setSystemConfig(configRes);

        const allowed = hasChatAccess(effectiveMe, accessRes || [], groupsRes || []);
        setIsAllowed(allowed);
        setAccessChecked(true);
      } catch (e) {
        console.error('Failed to init system data for chat:', e);
        if (isMounted) setAccessChecked(true);
      }
    }
    void initSystemData();
    return () => { isMounted = false; };
  }, []);

  // Load conversations and channels on mount
  useEffect(() => {
    void fetchConversations();
    void fetchChannels();
  }, [fetchConversations, fetchChannels]);

  // Server-side search fallback for conversations outside the loaded page
  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const safeQ = q.replace(/[%(),]/g, ' ').trim();
        if (!safeQ) return;
        const { data, error } = await supabase
          .from('chat_conversations')
          .select('*')
          .or(`customer_name.ilike.%${safeQ}%,last_message.ilike.%${safeQ}%,platform_user_id.ilike.%${safeQ}%`)
          .order('last_message_at', { ascending: false })
          .limit(40);
        if (cancelled || error || !data || data.length === 0) return;
        setConversations((prev) => {
          const byId = new Map(prev.map((c) => [c.id, c]));
          let changed = false;
          for (const row of data as ChatConversation[]) {
            if (!byId.has(row.id)) {
              byId.set(row.id, row);
              changed = true;
            }
          }
          if (!changed) return prev;
          return Array.from(byId.values()).sort(
            (a, b) => new Date(b.last_message_at || 0).getTime() - new Date(a.last_message_at || 0).getTime()
          );
        });
      } catch {
        // ignore search errors
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [search]);

  // Support deep-linking directly into a conversation (?convId=...)
  useEffect(() => {
    const targetId = searchParams.get('convId');
    if (!targetId) {
      if (deepLinkedConvRef.current) {
        deepLinkedConvRef.current = null;
        setSelectedConv(null);
      }
      return;
    }
    if (deepLinkedConvRef.current === targetId || loadingConvs) return;
    const matched = conversations.find((c) => c.id === targetId);
    if (!matched) {
      let cancelled = false;
      void supabase
        .from('chat_conversations')
        .select('*')
        .eq('id', targetId)
        .maybeSingle()
        .then(({ data }) => {
          if (cancelled || !data) return;
          const conv = data as ChatConversation;
          deepLinkedConvRef.current = targetId;
          setConversations((prev) => (prev.some((c) => c.id === conv.id) ? prev : [conv, ...prev]));
          if (conv.status === 'resolved' && !searchParams.get('status')) {
            setStatusFilter('all');
          }
          setSelectedConv(conv);
          void fetchMessages(conv.id);
        });
      return () => {
        cancelled = true;
      };
    }
    deepLinkedConvRef.current = targetId;
    if (matched.status === 'resolved' && !searchParams.get('status')) {
      setStatusFilter('all');
    }
    setSelectedConv(matched);
    void fetchMessages(matched.id);
  }, [conversations, loadingConvs, searchParams, fetchMessages, setStatusFilter]);

  const handleCopyWebhook = (brandSlug: string) => {
    const url = `https://admin.wallcraftthailand.com/api/webhooks/line?brand=${brandSlug}`;
    navigator.clipboard.writeText(url);
    setCopiedSlug(brandSlug);
    setTimeout(() => setCopiedSlug(null), 2500);
  };

  const handleAddChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    setChannelError('');
    const slug = newBrandSlug.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const name = newBrandName.trim();
    const token = newChannelToken.trim();

    if (!name || !slug || !token) {
      setChannelError('กรุณากรอกข้อมูลให้ครบทุกช่อง (ชื่อ, รหัสแบรนด์, Access Token)');
      return;
    }

    setChannelSaving(true);
    try {
      const { error } = await supabase.from('chat_channels').insert({
        brand_slug: slug,
        brand_name: name,
        brand_logo: newBrandLogo.trim() || null,
        platform: newChannelPlatform,
        channel_id: newChannelId.trim() || null,
        channel_access_token: token,
        is_active: true,
      });

      if (error) {
        if (error.code === '23505') {
          setChannelError(`รหัสแบรนด์ '${slug}' มีอยู่ในระบบแล้ว กรุณาใช้รหัสอื่น`);
        } else {
          setChannelError(error.message);
        }
        return;
      }

      setNewBrandName('');
      setNewBrandSlug('');
      setNewChannelToken('');
      setNewChannelId('');
      setNewBrandLogo('');
      await fetchChannels();
    } catch (err: any) {
      setChannelError(err.message || 'บันทึกไม่สำเร็จ');
    } finally {
      setChannelSaving(false);
    }
  };

  // Load messages when selectedConv changes
  useEffect(() => {
    if (selectedConv) {
      void fetchMessages(selectedConv.id);
    } else {
      setMessages([]);
    }
  }, [selectedConv?.id, fetchMessages]);

  // 3. Setup Supabase Realtime + Auto-Resync on Reconnect / Tab Focus / Every 30s
  useEffect(() => {
    let hasSubscribedOnce = false;
    const channel = supabase
      .channel('realtime_omnichannel_chat')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'chat_conversations' },
        (payload) => {
          if (payload.eventType === 'INSERT') {
            const newConv = payload.new as ChatConversation;
            setConversations((prev) => [newConv, ...prev.filter((c) => c.id !== newConv.id)]);
            playNotificationSound();
          } else if (payload.eventType === 'UPDATE') {
            const updated = payload.new as ChatConversation;
            setConversations((prev) => {
              const filtered = prev.filter((c) => c.id !== updated.id);
              return [updated, ...filtered].sort(
                (a, b) => new Date(b.last_message_at || 0).getTime() - new Date(a.last_message_at || 0).getTime()
              );
            });
            if (updated.id === currentConvIdRef.current) {
              setSelectedConv(updated);
            }
          } else if (payload.eventType === 'DELETE') {
            setConversations((prev) => prev.filter((c) => c.id !== payload.old.id));
            if (payload.old.id === currentConvIdRef.current) {
              deepLinkedConvRef.current = null;
              setSelectedConv(null);
              patchParams({ convId: null });
            }
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'chat_messages' },
        (payload) => {
          const newMsg = payload.new as ChatMessage;
          const cachedRoom = messageCacheRef.current.get(newMsg.conversation_id);
          if (cachedRoom && !cachedRoom.messages.some((m) => m.id === newMsg.id)) {
            messageCacheRef.current.set(newMsg.conversation_id, {
              ...cachedRoom,
              messages: [...cachedRoom.messages, newMsg],
            });
          }
          if (newMsg.conversation_id === currentConvIdRef.current) {
            setMessages((prev) => {
              if (prev.some((m) => m.id === newMsg.id)) return prev;
              return [...prev, newMsg];
            });
            if (newMsg.sender_type === 'customer') {
              playNotificationSound();
            }
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'chat_messages' },
        (payload) => {
          const updatedMsg = payload.new as ChatMessage;
          const cachedRoom = messageCacheRef.current.get(updatedMsg.conversation_id);
          if (cachedRoom) {
            messageCacheRef.current.set(updatedMsg.conversation_id, {
              ...cachedRoom,
              messages: cachedRoom.messages.map((m) => (m.id === updatedMsg.id ? { ...m, ...updatedMsg } : m)),
            });
          }
          if (updatedMsg.conversation_id === currentConvIdRef.current) {
            setMessages((prev) =>
              prev.map((m) => (m.id === updatedMsg.id ? { ...m, ...updatedMsg } : m))
            );
          }
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          if (hasSubscribedOnce) {
            void syncIncrementalChanges();
          }
          hasSubscribedOnce = true;
        }
      });

    const handleWakeSync = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastWakeSyncMsRef.current > 30000) {
        lastWakeSyncMsRef.current = Date.now();
        void syncIncrementalChanges();
      }
    };
    const handleOnline = () => {
      lastWakeSyncMsRef.current = Date.now();
      void syncIncrementalChanges();
    };
    document.addEventListener('visibilitychange', handleWakeSync);
    window.addEventListener('online', handleOnline);

    return () => {
      document.removeEventListener('visibilitychange', handleWakeSync);
      window.removeEventListener('online', handleOnline);
      supabase.removeChannel(channel);
    };
  }, [syncIncrementalChanges, playNotificationSound, patchParams]);

  const dispatchOutboundAndTrack = async (
    savedMsg: ChatMessage,
    conv: ChatConversation,
    opts: { content: string; messageType: 'text' | 'image' | 'file'; mediaUrl?: string }
  ) => {
    const controller = new AbortController();
    outboundAbortControllersRef.current.set(savedMsg.id, controller);
    try {
      const apiRes: any = await api.post(
        '/api/chat/send',
        {
          conversation_id: conv.id,
          message_id: savedMsg.id,
          content: opts.content,
          message_type: opts.messageType,
          media_url: opts.mediaUrl || '',
        },
        {
          timeout: 25000,
          signal: controller.signal,
        }
      );
      outboundAbortControllersRef.current.delete(savedMsg.id);
      const extId = apiRes?.data?.data?.external_message_id ?? apiRes?.data?.external_message_id ?? null;
      const nextMeta = {
        confirmed_at: new Date().toISOString(),
        ...(extId ? { external_message_id: extId } : {}),
      };

      setMessages((prev) =>
        prev.map((m) =>
          m.id === savedMsg.id
            ? {
                ...m,
                status: m.status === 'delivered' ? 'delivered' : 'sent',
                metadata: { ...nextMeta, ...(m.metadata || {}) },
              }
            : m
        )
      );
    } catch (sendErr: any) {
      outboundAbortControllersRef.current.delete(savedMsg.id);
      if (controller.signal.aborted || sendErr?.code === 'ERR_CANCELED' || sendErr?.name === 'CanceledError') {
        return;
      }
      const rawErr = sendErr?.response?.data?.error || sendErr?.message || 'Unknown error';
      let errText = rawErr;
      let is24hWindow = false;
      let isThreadControl = false;
      let isUnavailable551 = false;
      const jsonIdx = typeof rawErr === 'string' ? rawErr.indexOf('{') : -1;
      if (jsonIdx !== -1) {
        try {
          const parsedErr = JSON.parse(rawErr.slice(jsonIdx));
          const apiMsg = parsedErr?.error?.message || parsedErr?.message;
          if (apiMsg) {
            isUnavailable551 =
              apiMsg.includes('(#551)') ||
              apiMsg.includes('ไม่สามารถติดต่อบุคคลนี้ได้') ||
              apiMsg.toLowerCase().includes("isn't available right now") ||
              apiMsg.toLowerCase().includes('this person is unavailable');
            isThreadControl =
              !isUnavailable551 &&
              (apiMsg.includes('ควบคุมเธรด') ||
                apiMsg.includes('แอพอื่น') ||
                apiMsg.includes('another app') ||
                apiMsg.includes('controlling this thread') ||
                apiMsg.includes('thread control'));
            is24hWindow =
              !isThreadControl &&
              !isUnavailable551 &&
              (apiMsg.includes('นอกช่วงเวลาที่อนุญาต') ||
                apiMsg.includes('outside the allowed window') ||
                apiMsg.includes('24 hours') ||
                apiMsg.includes('24 ชั่วโมง'));
            errText = apiMsg;
          }
        } catch {
          // keep rawErr
        }
      }
      const failMeta = {
        ...(savedMsg.metadata || {}),
        send_error: errText,
        failed_at: new Date().toISOString(),
      };
      await supabase
        .from('chat_messages')
        .update({ status: 'failed', metadata: failMeta })
        .eq('id', savedMsg.id);

      const failedMsg: ChatMessage = {
        ...savedMsg,
        status: 'failed',
        metadata: { ...(savedMsg.metadata || {}), ...failMeta },
      };
      setMessages((prev) =>
        prev.map((m) => (m.id === savedMsg.id ? failedMsg : m))
      );
      setSendErrorModal({
        title: is24hWindow
          ? 'เกินช่วงเวลา 24 ชม. ของ Meta'
          : isUnavailable551
            ? 'ต้องทักครั้งแรกใน Meta Business ก่อน (#551)'
            : isThreadControl
              ? 'แชทนี้ถูก Meta Business / AI ถือสิทธิ์อยู่'
              : 'ส่งข้อความออกไปหาลูกค้าไม่สำเร็จ',
        message: is24hWindow
          ? 'ลูกค้าไม่ได้ทักเข้ามาในเพจเกิน 24 ชั่วโมงแล้ว ตามกฎของ Facebook / Instagram ระบบภายนอกจะไม่สามารถส่งข้อความทักซ้ำได้จนกว่าลูกค้าจะทักมาใหม่'
          : isUnavailable551
            ? 'ลูกค้าคนนี้มาจากคอมเมนต์ใต้โพสต์ (ยังไม่ได้ทักแชทเข้ามาโดยตรง) หรือปิดการรับข้อความ ตามกฎของ Facebook ต้องกดทักลูกค้าครั้งแรกผ่าน Meta Business Suite ก่อนครับ เมื่อลูกค้าตอบกลับแล้วจึงจะคุยใน HR Studio ได้ตามปกติ'
            : isThreadControl
              ? 'แอพอื่นหรือ Meta Business AI กำลังควบคุมห้องแชทนี้อยู่ ระบบพยายามดึงสิทธิ์อัตโนมัติแล้วแต่ยังไม่ได้รับสิทธิ์ กรุณากดเปิด Meta Business แล้วตอบกลับลูกค้า 1 ครั้งเพื่อรับช่วงต่อครับ'
              : 'ระบบบันทึกข้อความไว้ในประวัติแชทแล้ว แต่ปลายทางปฏิเสธการส่งข้อความ',
        detail: errText,
        is24hWindow: is24hWindow || isThreadControl || isUnavailable551,
        retryMsg: (is24hWindow || isUnavailable551) ? undefined : failedMsg,
      });
    }
  };

  const handleRetryMessage = async (msg: ChatMessage) => {
    if (!selectedConv) return;
    setMessages((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, status: 'sending' } : m))
    );
    await supabase
      .from('chat_messages')
      .update({ status: 'sending' })
      .eq('id', msg.id);

    await dispatchOutboundAndTrack(msg, selectedConv, {
      content: msg.content,
      messageType: (msg.message_type === 'image' || msg.message_type === 'file') ? msg.message_type : 'text',
      mediaUrl: msg.media_url || undefined,
    });
  };

  const handleCancelMessage = async (msg: ChatMessage) => {
    const controller = outboundAbortControllersRef.current.get(msg.id);
    if (controller) {
      controller.abort();
      outboundAbortControllersRef.current.delete(msg.id);
    }

    const remaining = messages.filter((m) => m.id !== msg.id);
    setMessages(remaining);

    if (!msg.id.startsWith('temp-')) {
      await supabase
        .from('chat_messages')
        .delete()
        .eq('id', msg.id)
        .in('status', ['sending', 'failed']);
    }

    if (selectedConv && messages.length > 0 && messages[messages.length - 1]?.id === msg.id) {
      const prevMsg = remaining[remaining.length - 1];
      if (prevMsg) {
        await supabase
          .from('chat_conversations')
          .update({
            last_message: prevMsg.content || 'ข้อความ',
            last_message_at: prevMsg.created_at,
          })
          .eq('id', selectedConv.id);
      }
    }
  };

  // 4. Send Message Handler
  const handleSendMessage = async (textToSend?: string) => {
    const content = (textToSend ?? inputMessage).trim();
    const attachmentsToSend = textToSend !== undefined ? [] : [...pendingAttachments];
    if ((!content && attachmentsToSend.length === 0) || !selectedConv || sending || uploadingMedia) return;

    if (attachmentsToSend.length > 0) {
      setPendingAttachments([]);
      for (const item of attachmentsToSend) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        await handleSendMedia(item.file);
      }
      if (!content) return;
    }

    shouldScrollToBottomRef.current = true;
    setSending(true);
    if (textToSend === undefined) {
      setInputMessage('');
    }

    // Determine sender UID (id/auth_id), display name and avatar from currentUser
    const senderId = currentUser?.id || null;
    const senderName = currentUser
      ? (currentUser.nickname || currentUser.first_name || `${currentUser.first_name || ''} ${currentUser.last_name || ''}`.trim() || 'แอดมิน')
      : 'แอดมิน';
    const senderAvatar = currentUser?.avatar_url || null;

    const optimisticId = `temp-${Date.now()}`;
    const optimisticMsg: ChatMessage = {
      id: optimisticId,
      conversation_id: selectedConv.id,
      sender_type: 'agent',
      sender_id: senderId,
      sender_name: senderName,
      sender_avatar: senderAvatar,
      message_type: 'text',
      content,
      created_at: new Date().toISOString(),
      status: 'sending',
    };

    setMessages((prev) => [...prev, optimisticMsg]);

    try {
      // 1) Save to Supabase (stores sender_id UID column and metadata)
      const { data: savedMsg, error: dbError } = await supabase
        .from('chat_messages')
        .insert({
          conversation_id: selectedConv.id,
          sender_type: 'agent',
          sender_id: senderId,
          sender_name: senderName,
          sender_avatar: senderAvatar,
          message_type: 'text',
          content,
          status: 'sending',
          metadata: {
            sender_id: senderId,
            sender_auth_id: currentUser?.auth_id || null,
          },
        })
        .select()
        .single();

      if (dbError) throw dbError;

      // Update local state with real message ID
      setMessages((prev) =>
        prev.map((m) => (m.id === optimisticId ? (savedMsg as ChatMessage) : m))
      );

      // Update conversation last_message (and auto-assign to responding agent if unassigned)
      const convUpdate: Record<string, any> = {
        last_message: content,
        last_message_at: new Date().toISOString(),
        status: 'active',
        metadata: {
          ...(selectedConv.metadata || {}),
          last_sender_type: 'agent',
        },
      };
      const convBrandCfg = getBrandChatConfig(systemConfig, selectedConv.brand);
      if (convBrandCfg.auto_assign_first_responder && !selectedConv.assigned_to && currentUser) {
        convUpdate.assigned_to = currentUser.id;
        convUpdate.assigned_name = senderName;
      }

      await supabase
        .from('chat_conversations')
        .update(convUpdate)
        .eq('id', selectedConv.id);

      if (convUpdate.assigned_to) {
        setSelectedConv((prev) => (prev ? { ...prev, ...convUpdate } : null));
        setConversations((prev) =>
          prev.map((c) => (c.id === selectedConv.id ? { ...c, ...convUpdate } : c))
        );
      }

      // 2) Dispatch outbound message directly via our Backend API (/api/chat/send -> LINE / Facebook Graph API)
      await dispatchOutboundAndTrack(savedMsg as ChatMessage, selectedConv, {
        content,
        messageType: 'text',
      });
    } catch (err: any) {
      console.error('Failed to send message:', err);
      alert('เกิดข้อผิดพลาดในการส่งข้อความ: ' + (err.message || 'Unknown error'));
      setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
    } finally {
      setSending(false);
    }
  };

  const resolveChatMediaUrl = (rawUrl: string): string => {
    const trimmed = (rawUrl || '').trim();
    if (trimmed.startsWith('r2://')) {
      return trimmed.replace('r2://', 'https://pub-2a877f7cc07b481ca09dec82cb240465.r2.dev/');
    }
    return trimmed;
  };

  const handleSendMedia = async (file: File) => {
    if (!selectedConv) return;
    if (file.size > 20 * 1024 * 1024) {
      alert('ขนาดไฟล์ต้องไม่เกิน 20 MB ครับ');
      return;
    }

    const isImage = file.type.startsWith('image/');
    const messageType: 'image' | 'file' = isImage ? 'image' : 'file';
    const content = isImage ? '📷 [รูปภาพ]' : `📎 [ไฟล์: ${file.name}]`;

    shouldScrollToBottomRef.current = true;
    setUploadingMedia(true);
    const senderId = currentUser?.id || null;
    const senderName = currentUser
      ? (currentUser.nickname || currentUser.first_name || `${currentUser.first_name || ''} ${currentUser.last_name || ''}`.trim() || 'แอดมิน')
      : 'แอดมิน';
    const senderAvatar = currentUser?.avatar_url || null;
    const optimisticId = `temp-media-${Date.now()}`;

    try {
      const uploaded = await uploadFile(file, { confirmCompression: false, folder: 'chat-media' });
      const mediaUrl = resolveChatMediaUrl(uploaded?.url || '');
      if (!mediaUrl) {
        throw new Error('ไม่ได้รับ URL ไฟล์จากเซิร์ฟเวอร์');
      }

      const optimisticMsg: ChatMessage = {
        id: optimisticId,
        conversation_id: selectedConv.id,
        sender_type: 'agent',
        sender_id: senderId,
        sender_name: senderName,
        sender_avatar: senderAvatar,
        message_type: messageType,
        content,
        media_url: mediaUrl,
        created_at: new Date().toISOString(),
        status: 'sending',
      };
      setMessages((prev) => [...prev, optimisticMsg]);

      const { data: savedMsg, error: dbError } = await supabase
        .from('chat_messages')
        .insert({
          conversation_id: selectedConv.id,
          sender_type: 'agent',
          sender_id: senderId,
          sender_name: senderName,
          sender_avatar: senderAvatar,
          message_type: messageType,
          content,
          media_url: mediaUrl,
          status: 'sending',
          metadata: {
            sender_id: senderId,
            sender_auth_id: currentUser?.auth_id || null,
          },
        })
        .select()
        .single();

      if (dbError) throw dbError;

      setMessages((prev) =>
        prev.map((m) => (m.id === optimisticId ? (savedMsg as ChatMessage) : m))
      );

      const convUpdate: Record<string, any> = {
        last_message: content,
        last_message_at: new Date().toISOString(),
        status: 'active',
      };
      const convBrandCfg = getBrandChatConfig(systemConfig, selectedConv.brand);
      if (convBrandCfg.auto_assign_first_responder && !selectedConv.assigned_to && currentUser) {
        convUpdate.assigned_to = currentUser.id;
        convUpdate.assigned_name = senderName;
      }

      await supabase
        .from('chat_conversations')
        .update(convUpdate)
        .eq('id', selectedConv.id);

      if (convUpdate.assigned_to) {
        setSelectedConv((prev) => (prev ? { ...prev, ...convUpdate } : null));
        setConversations((prev) =>
          prev.map((c) => (c.id === selectedConv.id ? { ...c, ...convUpdate } : c))
        );
      }

      await dispatchOutboundAndTrack(savedMsg as ChatMessage, selectedConv, {
        content,
        messageType,
        mediaUrl,
      });
    } catch (err: any) {
      console.error('Failed to send media:', err);
      alert('ส่งรูป/ไฟล์ไม่สำเร็จ: ' + (err?.message || 'Unknown error'));
      setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
    } finally {
      setUploadingMedia(false);
    }
  };

  const handleSaveCustomerName = async () => {
    if (!selectedConv || !editNameValue.trim()) {
      setIsEditingName(false);
      return;
    }
    const newName = editNameValue.trim();
    setIsEditingName(false);
    setSelectedConv((prev) => (prev ? { ...prev, customer_name: newName } : null));
    setConversations((prev) =>
      prev.map((c) => (c.id === selectedConv.id ? { ...c, customer_name: newName } : c))
    );
    try {
      await supabase
        .from('chat_conversations')
        .update({ customer_name: newName })
        .eq('id', selectedConv.id);
    } catch (e) {
      console.error('Failed to update customer name:', e);
    }
  };

  const applyUpdatedConversation = (updated: ChatConversation) => {
    setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    if (selectedConv?.id === updated.id) {
      setSelectedConv(updated);
    }
    if (assignModalConv?.id === updated.id) {
      setAssignModalConv(updated);
    }
  };

  const handleToggleConversationTag = async (field: 'lead_tag' | 'customer_type_tag', value: string) => {
    if (!selectedConv) return;
    const prevConv = selectedConv;
    const prevMeta = prevConv.metadata || {};
    const currentValue = prevMeta[field] || null;
    const nextValue = currentValue === value ? null : value;
    const nextMeta: Record<string, any> = {
      ...prevMeta,
      [field]: nextValue,
    };

    if (field === 'customer_type_tag') {
      const prediction = predictCustomerTypeFromMessages(messages);
      nextMeta.ai_suggested_customer_type = prediction?.predicted ?? null;
      nextMeta.ai_suggestion_matched =
        nextValue && prediction ? nextValue === prediction.predicted : null;
      nextMeta.ai_suggestion_reasons = prediction?.reasons ?? [];
    }

    const optimisticConv: ChatConversation = {
      ...prevConv,
      metadata: nextMeta,
    };
    applyUpdatedConversation(optimisticConv);

    try {
      const { error } = await supabase
        .from('chat_conversations')
        .update({ metadata: nextMeta })
        .eq('id', prevConv.id);
      if (error) throw error;
    } catch (e) {
      console.error('Failed to update conversation tag:', e);
      applyUpdatedConversation(prevConv);
    }
  };

  const unlinkConvFromCareGroup = async (convId: string) => {
    const affected = careGroups.some((g) => (g.customer_ids || []).includes(convId));
    if (!affected) return;
    const nowIso = new Date().toISOString();
    const nextCareGroups = careGroups.map((g) => ({
      ...g,
      customer_ids: (g.customer_ids || []).filter((cid) => cid !== convId),
      updated_at: nowIso,
    }));
    setCareGroups(nextCareGroups);
    await saveChatCareGroups(nextCareGroups);
  };

  // Toggle an agent on/off for a conversation (supports adding multiple agents)
  const handleToggleAgent = async (conv: ChatConversation, userId: string) => {
    setIsAssigning(true);
    try {
      const currentAgents = getConversationAgents(conv, users);
      const isCurrentlyAssigned = currentAgents.some((a) => a.id === userId);

      let nextAgentIds: string[];
      if (isCurrentlyAssigned) {
        nextAgentIds = currentAgents.filter((a) => a.id !== userId).map((a) => a.id);
      } else {
        nextAgentIds = [...currentAgents.map((a) => a.id), userId];
      }

      const nextAgents = nextAgentIds
        .map((id) => users.find((u) => u.id === id))
        .filter((u): u is User => !!u);
      const nextNames = nextAgents.map((u) => u.nickname || u.first_name);

      const existingGroupId = conv.metadata?.assigned_group_id ?? null;
      const existingCareGroup = existingGroupId ? careGroups.find((g) => g.id === existingGroupId) : null;
      const existingRoutingGroup =
        existingGroupId && !existingCareGroup ? routingGroups.find((g) => g.id === existingGroupId) : null;
      const expectedGroupAgents = existingCareGroup?.agent_ids || existingRoutingGroup?.agent_ids || null;

      // Keep named group link ONLY if this conversation still has >1 caretakers AND matches that group's exact team.
      // If a user adds/removes a caretaker so this single customer's team diverges from the named group,
      // auto-detach this customer cleanly into its own standalone Auto-Group without modifying other customers in the team.
      const matchesExistingGroup = expectedGroupAgents
        ? haveSameAgentSet(nextAgentIds, expectedGroupAgents)
        : true;
      const keepGroup = nextAgentIds.length > 1 && matchesExistingGroup;
      const nextGroupId = keepGroup ? existingGroupId : null;
      const nextGroupName = keepGroup ? (resolveConvGroupName(conv) ?? null) : null;
      const nextDisplayName = nextGroupName || nextNames.join(', ') || null;

      const ok = await assignConversation(conv.id, {
        id: nextAgentIds[0] || null,
        name: nextDisplayName,
        groupId: nextGroupId,
        groupName: nextGroupName,
        assignedAgentIds: nextAgentIds,
      });

      if (ok) {
        if (!keepGroup) {
          void unlinkConvFromCareGroup(conv.id);
        }
        const updated: ChatConversation = {
          ...conv,
          assigned_to: nextAgentIds[0] || null,
          assigned_name: nextDisplayName,
          metadata: {
            ...(conv.metadata || {}),
            assigned_agent_ids: nextAgentIds,
            assigned_name: nextDisplayName,
            assigned_group_id: nextGroupId,
            assigned_group_name: nextGroupName,
          },
        };
        applyUpdatedConversation(updated);
        return true;
      } else {
        alert('อัปเดตคนดูแลไม่สำเร็จ');
        return false;
      }
    } catch (err: any) {
      alert('เกิดข้อผิดพลาด: ' + err.message);
      return false;
    } finally {
      setIsAssigning(false);
    }
  };

  // Clear all agents from a conversation
  const handleClearAllAgents = async (conv: ChatConversation) => {
    setIsAssigning(true);
    try {
      const ok = await assignConversation(conv.id, {
        id: null,
        name: null,
        groupId: null,
        groupName: null,
        assignedAgentIds: [],
      });
      if (ok) {
        void unlinkConvFromCareGroup(conv.id);
        const updated: ChatConversation = {
          ...conv,
          assigned_to: null,
          assigned_name: null,
          metadata: {
            ...(conv.metadata || {}),
            assigned_agent_ids: [],
            assigned_name: null,
            assigned_group_id: null,
            assigned_group_name: null,
          },
        };
        applyUpdatedConversation(updated);
        return true;
      }
      return false;
    } catch (err: any) {
      alert('เกิดข้อผิดพลาด: ' + err.message);
      return false;
    } finally {
      setIsAssigning(false);
    }
  };

  // General assign handler for any conversation (from list cell or detail header)
  const handleAssignConversation = async (conv: ChatConversation, targetUser: User | null) => {
    setIsAssigning(true);
    try {
      const agentName = targetUser ? (targetUser.nickname || targetUser.first_name) : null;
      const ok = await assignConversation(conv.id, {
        id: targetUser ? targetUser.id : null,
        name: agentName || undefined,
        avatar: targetUser?.avatar_url,
        groupId: null,
        groupName: null,
      });
      if (ok) {
        void unlinkConvFromCareGroup(conv.id);
        const updated: ChatConversation = {
          ...conv,
          assigned_to: targetUser ? targetUser.id : null,
          assigned_name: agentName,
          metadata: {
            ...(conv.metadata || {}),
            assigned_group_id: null,
            assigned_group_name: null,
            assigned_agent_ids: targetUser ? [targetUser.id] : [],
          },
        };
        applyUpdatedConversation(updated);
        return true;
      } else {
        alert('อัปเดตผู้ดูแลไม่สำเร็จ');
        return false;
      }
    } catch (err: any) {
      alert('เกิดข้อผิดพลาด: ' + err.message);
      return false;
    } finally {
      setIsAssigning(false);
    }
  };

  // General random assign handler (strictly follows active % ratios, working pool, and max capacity)
  const handleRandomAssignConversation = async (conv: ChatConversation) => {
    setIsAssigning(true);
    try {
      const latestConfig = await fetchChatSystemConfig();
      setSystemConfig(latestConfig);
      const workload = await fetchRoutingWorkloadCounts(latestConfig.routing_epoch_at);

      const convBrand = normalizeBrandSlug(conv.brand);
      let group = routingGroups.find(
        (g) => g.is_active && normalizeBrandSlug(g.brand) === convBrand && g.agent_ids.length > 0
      );
      if (!group) {
        group = routingGroups.find((g) => g.is_active && g.brand === 'all' && g.agent_ids.length > 0);
      }

      let pickAgentId: string | null = null;
      let pickAgentName: string = 'แอดมิน';
      let pickAvatarUrl: string | undefined = undefined;
      let pickCareGroupId: string | null = null;
      let pickCareGroupName: string | null = null;
      let nextAssignedIds: string[] = [];
      let updatedGroupToSave: ChatRoutingGroup | null = null;

      if (group) {
        const pick = pickAgentFromGroup(group, users, latestConfig, workload);
        if (pick) {
          pickAgentId = pick.agentId;
          nextAssignedIds = pick.assignedAgentIds;
          const assignedUser = users.find((u) => u.id === pick.agentId);
          pickAgentName = pick.isShared
            ? `กลุ่ม: ${group.name}`
            : assignedUser
            ? assignedUser.nickname || assignedUser.first_name
            : 'แอดมิน';
          pickAvatarUrl = assignedUser?.avatar_url;
          if (pick.updatedGroup.last_assigned_index !== group.last_assigned_index) {
            updatedGroupToSave = pick.updatedGroup;
          }
        }
      }

      // Group or Individual Agent Pool routing by % deficit when no brand routing group overrides
      if (!pickAgentId && !group) {
        if (latestConfig.routing_target_mode === 'groups') {
          const pickedCareGroup = pickDeficitCareGroup(
            careGroups,
            users,
            latestConfig,
            workload.epochGroupCounts,
            workload.activeGroupCounts,
            conv.brand
          );
          if (pickedCareGroup) {
            const activeMembers = (pickedCareGroup.agent_ids || []).filter((id) => {
              const u = users.find((usr) => usr.id === id);
              return u && (!u.status || u.status === 'active');
            });
            if (activeMembers.length > 0) {
              const primaryUser = users.find((u) => u.id === activeMembers[0]);
              pickAgentId = activeMembers[0];
              nextAssignedIds = activeMembers;
              pickAgentName = pickedCareGroup.name;
              pickCareGroupId = pickedCareGroup.id;
              pickCareGroupName = pickedCareGroup.name;
              pickAvatarUrl = primaryUser?.avatar_url;
            }
          }
        } else {
          const eligiblePool = getEligibleActiveAgents(users, accessUsers, latestConfig, routingGroups);
          const pickedUser = pickDeficitAgent(eligiblePool, latestConfig, workload.epochCounts, workload.activeCounts, conv.brand);
          if (pickedUser) {
            pickAgentId = pickedUser.id;
            nextAssignedIds = [pickedUser.id];
            pickAgentName = pickedUser.nickname || pickedUser.first_name;
            pickAvatarUrl = pickedUser.avatar_url;
          }
        }
      }

      if (!pickAgentId) {
        alert(
          latestConfig.routing_target_mode === 'groups'
            ? 'ไม่พบกลุ่มแชทที่พร้อมรับงาน (อาจพักรับงาน ครบโควต้า หรือยังไม่ได้สร้างกลุ่มในหน้า "กลุ่มแชท")\nกรุณาตรวจสอบในหน้าตั้งค่าระบบแชทครับ'
            : `ไม่พบเซลล์ที่พร้อมรับงานสำหรับแบรนด์ "${conv.brand || 'ทั่วไป'}" (อาจถูกพักรับงานหรือรับแชทเต็มโควต้าทุกคน)\nกรุณาตรวจสอบสถานะที่หน้า "ตั้งค่าระบบ & สัดส่วน %" ครับ`
        );
        return false;
      }

      const resolvedGroupId = pickCareGroupId || group?.id || null;
      const resolvedGroupName = pickCareGroupName || group?.name || null;

      const ok = await assignConversation(conv.id, {
        id: pickAgentId,
        name: pickAgentName,
        avatar: pickAvatarUrl,
        groupId: resolvedGroupId,
        groupName: resolvedGroupName,
        assignedAgentIds: nextAssignedIds,
        autoRouted: true,
      });

      if (ok) {
        if (pickCareGroupId && pickCareGroupName) {
          const nextCareGroups = upsertExclusiveCareGroup(careGroups, {
            id: pickCareGroupId,
            name: pickCareGroupName,
            customerIds: [conv.id],
            agentIds: nextAssignedIds,
            mergeCustomers: true,
            mergeAgents: true,
          });
          setCareGroups(nextCareGroups);
        }

        const updated: ChatConversation = {
          ...conv,
          assigned_to: pickAgentId,
          assigned_name: pickAgentName,
          metadata: {
            ...(conv.metadata || {}),
            assigned_group_id: resolvedGroupId,
            assigned_group_name: resolvedGroupName,
            assigned_agent_ids: nextAssignedIds,
            auto_routed: true,
            assigned_at: new Date().toISOString(),
          },
        };
        setConversations((prev) => prev.map((c) => (c.id === conv.id ? updated : c)));
        if (selectedConv?.id === conv.id) {
          setSelectedConv(updated);
        }
        if (assignModalConv?.id === conv.id) {
          setAssignModalConv(updated);
        }

        // Save round-robin index pointer if updated
        if (updatedGroupToSave) {
          const updatedGroups = routingGroups.map((g) =>
            g.id === updatedGroupToSave!.id ? updatedGroupToSave! : g
          );
          setRoutingGroups(updatedGroups);
          void saveChatRoutingGroups(updatedGroups);
        }
        return true;
      } else {
        alert('มอบหมายงานไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
        return false;
      }
    } catch (err: any) {
      alert('เกิดข้อผิดพลาดในการสุ่มผู้ดูแล: ' + err.message);
      return false;
    } finally {
      setIsAssigning(false);
    }
  };

  // General group assign handler for any conversation (legacy routing group)
  const handleAssignConversationGroup = async (conv: ChatConversation, targetGroup: ChatRoutingGroup | null) => {
    if (!targetGroup) {
      return await handleAssignConversation(conv, null);
    }
    setIsAssigning(true);
    try {
      const ok = await assignConversation(conv.id, {
        id: targetGroup.agent_ids[0] || null,
        name: targetGroup.name,
        groupId: targetGroup.id,
        groupName: targetGroup.name,
        assignedAgentIds: targetGroup.agent_ids,
      });

      if (ok) {
        const updated: ChatConversation = {
          ...conv,
          assigned_to: targetGroup.agent_ids[0] || null,
          assigned_name: targetGroup.name,
          metadata: {
            ...(conv.metadata || {}),
            assigned_group_id: targetGroup.id,
            assigned_group_name: targetGroup.name,
            assigned_agent_ids: targetGroup.agent_ids,
          },
        };
        applyUpdatedConversation(updated);
        return true;
      } else {
        alert('มอบหมายกลุ่มไม่สำเร็จ');
        return false;
      }
    } catch (err: any) {
      alert('เกิดข้อผิดพลาด: ' + err.message);
      return false;
    } finally {
      setIsAssigning(false);
    }
  };

  // Assign conversation to a named ChatCareGroup (from Chat Groups settings)
  const handleAssignConversationCareGroup = async (conv: ChatConversation, careGroup: ChatCareGroup) => {
    setIsAssigning(true);
    try {
      const ok = await assignConversation(conv.id, {
        id: careGroup.agent_ids[0] || null,
        name: careGroup.name,
        groupId: careGroup.id,
        groupName: careGroup.name,
        assignedAgentIds: careGroup.agent_ids,
      });

      if (ok) {
        const nextCareGroups = upsertExclusiveCareGroup(careGroups, {
          id: careGroup.id,
          name: careGroup.name,
          customerIds: [conv.id],
          agentIds: careGroup.agent_ids,
          mergeCustomers: true,
          mergeAgents: true,
        });
        setCareGroups(nextCareGroups);
        void saveChatCareGroups(nextCareGroups);

        const updated: ChatConversation = {
          ...conv,
          assigned_to: careGroup.agent_ids[0] || null,
          assigned_name: careGroup.name,
          metadata: {
            ...(conv.metadata || {}),
            assigned_group_id: careGroup.id,
            assigned_group_name: careGroup.name,
            assigned_agent_ids: careGroup.agent_ids,
          },
        };
        applyUpdatedConversation(updated);
        return true;
      } else {
        alert('มอบหมายกลุ่มแชทไม่สำเร็จ');
        return false;
      }
    } catch (err: any) {
      alert('เกิดข้อผิดพลาด: ' + err.message);
      return false;
    } finally {
      setIsAssigning(false);
    }
  };

  // Save/update group name inline from the Inbox assignment modal and sync into chat_care_groups
  const handleSaveInlineGroupName = async (conv: ChatConversation, rawName: string) => {
    const trimmed = rawName.trim();
    if (!trimmed) {
      alert('กรุณาตั้งชื่อกลุ่มแชทก่อนบันทึก');
      return;
    }
    const agentIds = getConversationAgents(conv, users).map((u) => u.id);
    if (agentIds.length === 0) {
      alert('กรุณาเลือกเซลล์ดูแลลูกค้าอย่างน้อย 1 คนก่อนตั้งชื่อกลุ่ม');
      return;
    }
    setIsAssigning(true);
    try {
      const existingId = conv.metadata?.assigned_group_id;
      const existingGroup = existingId ? careGroups.find((g) => g.id === existingId) : null;
      const groupId = existingGroup ? existingGroup.id : existingId || `cg_${Date.now()}`;

      const ok = await assignConversation(conv.id, {
        id: agentIds[0],
        name: trimmed,
        groupId,
        groupName: trimmed,
        assignedAgentIds: agentIds,
      });

      if (!ok) {
        alert('บันทึกชื่อกลุ่มไม่สำเร็จ');
        return;
      }

      const nextCareGroups = upsertExclusiveCareGroup(careGroups, {
        id: groupId,
        name: trimmed,
        customerIds: [conv.id],
        agentIds,
        mergeCustomers: true,
        mergeAgents: true,
      });

      setCareGroups(nextCareGroups);
      await saveChatCareGroups(nextCareGroups);

      const updated: ChatConversation = {
        ...conv,
        assigned_to: agentIds[0],
        assigned_name: trimmed,
        metadata: {
          ...(conv.metadata || {}),
          assigned_group_id: groupId,
          assigned_group_name: trimmed,
          assigned_agent_ids: agentIds,
        },
      };
      applyUpdatedConversation(updated);
    } catch (err: any) {
      alert('เกิดข้อผิดพลาดในการตั้งชื่อกลุ่ม: ' + err.message);
    } finally {
      setIsAssigning(false);
    }
  };

  // Random assign handler
  const handleRandomAssign = async () => {
    if (!selectedConv) return;
    await handleRandomAssignConversation(selectedConv);
  };

  // Manual assign handler
  const handleManualAssign = async (targetUser: User | null) => {
    if (!selectedConv) return;
    setShowAssignDropdown(false);
    await handleAssignConversation(selectedConv, targetUser);
  };

  // Assign to an entire care group (1 customer cared for by multiple sales agents)
  const handleAssignGroup = async (targetGroup: ChatRoutingGroup | null) => {
    if (!selectedConv) return;
    setShowAssignDropdown(false);
    await handleAssignConversationGroup(selectedConv, targetGroup);
  };

  const handleAssignCareGroup = async (careGroup: ChatCareGroup) => {
    if (!selectedConv) return;
    setShowAssignDropdown(false);
    await handleAssignConversationCareGroup(selectedConv, careGroup);
  };

  // Toggle resolve / active status (opens Deal Outcome modal when resolving an active chat)
  const handleToggleStatus = async () => {
    if (!selectedConv) return;
    if (selectedConv.status === 'active') {
      setQaModalConfig({ open: true, focus: 'outcome' });
      return;
    }

    try {
      const updated = await updateConversationDealOutcome({
        conversationId: selectedConv.id,
        dealStatus: 'open',
        status: 'active',
      });
      setSelectedConv((prev) => (prev ? { ...prev, ...updated } : null));
      setConversations((prev) =>
        prev.map((c) => (c.id === selectedConv.id ? { ...c, ...updated } : c))
      );
    } catch (err: any) {
      alert('ไม่สามารถเปลี่ยนสถานะได้: ' + err.message);
    }
  };

  // Filter conversations
  const myAdminBrands = getUserAdminBrands(currentUser, accessUsers);
  const isAdminForBrand = (brand?: string | null) => isBrandAdminFor(currentUser, accessUsers, brand);

  const rawAllowedBrands =
    currentUser && currentUser.role !== 'admin'
      ? systemConfig.agent_weights?.[currentUser.id]?.allowed_brands
      : undefined;

  const myAllowedBrands =
    rawAllowedBrands && rawAllowedBrands.length > 0 && myAdminBrands.length > 0
      ? Array.from(new Set([...rawAllowedBrands.map(normalizeBrandSlug), ...myAdminBrands]))
      : rawAllowedBrands;

  const renderBrandLockTag = (allowedBrands: string[] | undefined | null, convBrand: string | undefined | null) => {
    const cleaned = (allowedBrands || []).filter((b) => b && b !== 'all');
    if (cleaned.length === 0) return null;
    const matched = isBrandAllowed(cleaned, convBrand);
    const label = cleaned.map((slug) => getBrandDisplay(slug, channels).label).join(', ');
    return (
      <span
        title={`ล็อกแบรนด์: ${label}`}
        style={{
          fontSize: '9px',
          fontWeight: 700,
          padding: '1px 5px',
          borderRadius: '4px',
          background: matched ? '#ECFDF5' : '#FEF3C7',
          color: matched ? '#047857' : '#B45309',
          border: `1px solid ${matched ? '#A7F3D0' : '#FDE68A'}`,
          flexShrink: 0,
          whiteSpace: 'nowrap',
        }}
      >
        {matched ? `ล็อก: ${label}` : `คนละแบรนด์ (${label})`}
      </span>
    );
  };

  const isConversationMine = (c: (typeof conversations)[number]) =>
    c.assigned_to === currentUser?.id ||
    (Array.isArray(c.metadata?.assigned_agent_ids) && c.metadata.assigned_agent_ids.includes(currentUser?.id)) ||
    (!!c.metadata?.assigned_group_id &&
      (careGroups.some((g) => g.id === c.metadata?.assigned_group_id && g.agent_ids.includes(currentUser?.id || '')) ||
        routingGroups.some((g) => g.id === c.metadata?.assigned_group_id && g.agent_ids.includes(currentUser?.id || ''))));

  const isConversationUnassigned = (c: (typeof conversations)[number]) =>
    !c.assigned_to &&
    !c.metadata?.assigned_group_id &&
    !(Array.isArray(c.metadata?.assigned_agent_ids) && c.metadata.assigned_agent_ids.length > 0);

  const effectiveBrandFilter =
    myAllowedBrands && myAllowedBrands.length > 0 && brandFilter !== 'all' && !isBrandAllowed(myAllowedBrands, brandFilter)
      ? 'all'
      : brandFilter;

  const effectiveVisibilityPolicy =
    !currentUser || currentUser.role === 'admin' || (effectiveBrandFilter !== 'all' && isAdminForBrand(effectiveBrandFilter))
      ? 'all'
      : effectiveBrandFilter !== 'all'
      ? getBrandChatConfig(systemConfig, effectiveBrandFilter).visibility_policy || 'all'
      : systemConfig.visibility_policy || 'all';

  const canSeeConversation = (c: (typeof conversations)[number]) => {
    if (isAdminForBrand(c.brand)) return true;
    const isMine = isConversationMine(c);
    if (myAllowedBrands && myAllowedBrands.length > 0 && !isMine && !isBrandAllowed(myAllowedBrands, c.brand)) {
      return false;
    }
    const visPolicy =
      !currentUser || currentUser.role === 'admin'
        ? 'all'
        : getBrandChatConfig(systemConfig, c.brand).visibility_policy || 'all';
    if (visPolicy === 'mine_only') return isMine;
    if (visPolicy === 'mine_and_unassigned') {
      return isMine || isConversationUnassigned(c);
    }
    return true;
  };

  const updateConvMetadata = async (conv: ChatConversation, metaPatch: Record<string, any>, extraFields: Record<string, any> = {}) => {
    const nextMeta = { ...(conv.metadata || {}), ...metaPatch };
    const payload = { ...extraFields, metadata: nextMeta };
    const { error } = await supabase
      .from('chat_conversations')
      .update(payload)
      .eq('id', conv.id);
    if (error) throw error;
    setSelectedConv((prev) => (prev && prev.id === conv.id ? { ...prev, ...payload } : prev));
    setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, ...payload } : c)));
  };

  const handleTogglePin = async (targetConv: ChatConversation | null = selectedConv) => {
    if (!targetConv) return;
    const nextPinned = !Boolean(targetConv.metadata?.is_pinned);
    try {
      await updateConvMetadata(targetConv, {
        is_pinned: nextPinned,
        pinned_at: nextPinned ? new Date().toISOString() : null,
      });
    } catch (err: any) {
      alert('ปักหมุดไม่สำเร็จ: ' + (err?.message || 'Unknown error'));
    }
  };

  const handleSetUnreadCount = async (targetConv: ChatConversation | null, count: number) => {
    if (!targetConv) return;
    try {
      const { error } = await supabase
        .from('chat_conversations')
        .update({ unread_count: count })
        .eq('id', targetConv.id);
      if (error) throw error;
      setSelectedConv((prev) => (prev && prev.id === targetConv.id ? { ...prev, unread_count: count } : prev));
      setConversations((prev) =>
        prev.map((c) => (c.id === targetConv.id ? { ...c, unread_count: count } : c))
      );
    } catch (err: any) {
      alert('อัปเดตสถานะการอ่านไม่สำเร็จ: ' + (err?.message || 'Unknown error'));
    }
  };

  const handleOpenNoteEditor = (targetConv: ChatConversation | null = selectedConv) => {
    if (!targetConv) return;
    if (!selectedConv || selectedConv.id !== targetConv.id) {
      void handleSelectConversation(targetConv);
    }
    setNoteDraft(String(targetConv.metadata?.internal_note || ''));
    setShowNoteEditor((prev) => (selectedConv?.id === targetConv.id ? !prev : true));
  };

  const handleSaveInternalNote = async (clearNote = false) => {
    if (!selectedConv) return;
    setSavingNote(true);
    const authorName = currentUser
      ? (currentUser.nickname || currentUser.first_name || 'แอดมิน')
      : 'แอดมิน';
    const finalNote = clearNote ? '' : noteDraft.trim();
    try {
      await updateConvMetadata(selectedConv, {
        internal_note: finalNote,
        internal_note_by: finalNote ? authorName : null,
        internal_note_at: finalNote ? new Date().toISOString() : null,
      });
      if (clearNote) setNoteDraft('');
      setShowNoteEditor(false);
    } catch (err: any) {
      alert('บันทึกโน้ตไม่สำเร็จ: ' + (err?.message || 'Unknown error'));
    } finally {
      setSavingNote(false);
    }
  };

  const isConvUnreplied = (c: ChatConversation) =>
    c.status !== 'resolved' &&
    (c.metadata?.last_sender_type === 'customer' ||
      (!c.metadata?.last_sender_type && (c.unread_count || 0) > 0));

  const visibleConversations = conversations.filter(canSeeConversation);

  const filteredConversations = visibleConversations
    .filter((c) => {
      const matchesSearch =
        c.customer_name.toLowerCase().includes(search.toLowerCase()) ||
        (c.last_message && c.last_message.toLowerCase().includes(search.toLowerCase()));

      const matchesPlatform = platformFilter === 'all' || c.platform === platformFilter;
      const matchesStatus =
        statusFilter === 'all'
          ? true
          : statusFilter === 'unread'
          ? (c.unread_count || 0) > 0
          : statusFilter === 'unreplied'
          ? isConvUnreplied(c)
          : c.status === statusFilter;
      const matchesBrand =
        effectiveBrandFilter === 'all' ||
        normalizeBrandSlug(c.brand || 'terrahome') === normalizeBrandSlug(effectiveBrandFilter);

      const isMine = isConversationMine(c);

      const effectiveAssignFilter =
        effectiveVisibilityPolicy === 'mine_only' ? 'mine' : assignFilter;

      const matchesAssign =
        effectiveAssignFilter === 'all'
          ? true
          : effectiveAssignFilter === 'mine'
          ? isMine
          : isConversationUnassigned(c);

      return matchesSearch && matchesPlatform && matchesStatus && matchesBrand && matchesAssign;
    })
    .sort((a, b) => {
      const pinA = Boolean(a.metadata?.is_pinned) ? 1 : 0;
      const pinB = Boolean(b.metadata?.is_pinned) ? 1 : 0;
      if (pinA !== pinB) return pinB - pinA;
      return new Date(b.last_message_at || 0).getTime() - new Date(a.last_message_at || 0).getTime();
    });

  const activeUnreadTotal = visibleConversations.reduce((acc, c) => acc + (c.unread_count || 0), 0);
  const unrepliedChatsCount = visibleConversations.filter(isConvUnreplied).length;
  const myChatsCount = visibleConversations.filter((c) => isConversationMine(c)).length;
  const unassignedChatsCount = visibleConversations.filter((c) => isConversationUnassigned(c)).length;

  if (accessChecked && !isAllowed) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '70vh',
          padding: '24px',
        }}
      >
        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: '16px',
            padding: '36px 32px',
            maxWidth: '460px',
            width: '100%',
            textAlign: 'center',
            boxShadow: '0 8px 30px rgba(0,0,0,0.06)',
          }}
        >
          <div
            style={{
              width: '64px',
              height: '64px',
              borderRadius: '50%',
              background: '#FEE2E2',
              color: '#DC2626',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 18px',
            }}
          >
            <ShieldAlert size={34} />
          </div>
          <h2 style={{ fontSize: '1.25rem', fontWeight: 700, margin: '0 0 10px', color: 'var(--text-primary)' }}>
            ไม่มีสิทธิ์เข้าถึงหน้ารวมแชท
          </h2>
          <p style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', lineHeight: 1.6, margin: '0 0 24px' }}>
            หน้ารวมแชทนี้จำกัดสิทธิ์เฉพาะแอดมินหรือพนักงานที่ได้รับอนุญาตเท่านั้น หากท่านต้องการเข้าใช้งาน กรุณาแจ้งผู้ดูแลระบบเพื่อเปิดสิทธิ์ในหน้า <b>ตั้งค่าช่องทางแชท &gt; สิทธิ์เข้าใช้งาน</b>
          </p>
          <button
            onClick={() => navigate('/dashboard')}
            style={{
              padding: '10px 24px',
              borderRadius: '8px',
              background: 'var(--blue)',
              color: '#fff',
              border: 'none',
              fontWeight: 600,
              fontSize: '0.9rem',
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(37,99,235,0.3)',
            }}
          >
            กลับสู่หน้าภาพรวมระบบ
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ flex: 1, height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {/* Main Chat Box Container */}
      <div
        style={{
          flex: 1,
          display: 'grid',
          gridTemplateColumns: '320px 1fr',
          background: 'var(--surface)',
          overflow: 'hidden',
          minHeight: 0,
        }}
      >
        {/* ================= LEFT PANEL: CONVERSATION LIST ================= */}
        <div
          style={{
            borderRight: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            background: 'var(--surface-muted)',
            minHeight: 0,
          }}
        >
          {/* Search & Filters (Clean, Ultra-Compact & Modern) */}
          <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {/* Row 1: Compact Search & Quick Tools */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  borderRadius: '8px',
                  padding: '4px 8px',
                  height: '32px',
                  boxSizing: 'border-box',
                }}
              >
                <Search size={14} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                <input
                  type="text"
                  placeholder="ค้นหาชื่อลูกค้าหรือข้อความ..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onBlur={flushSearch}
                  style={{
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    width: '100%',
                    fontSize: '0.8rem',
                    color: 'var(--text-primary)',
                  }}
                />
                {search && (
                  <button
                    onClick={clearSearch}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--text-secondary)',
                      cursor: 'pointer',
                      padding: 0,
                      display: 'flex',
                      alignItems: 'center',
                    }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              {/* Settings & Analytics Shortcuts for Admin */}
              {currentUser?.role === 'admin' && (
                <>
                  <button
                    onClick={() => navigate('/chat-settings/analytics')}
                    title="สรุปผลการตอบแชท, ปิดการขาย & ให้คะแนน QA"
                    style={{
                      width: '32px',
                      height: '32px',
                      borderRadius: '8px',
                      border: '1px solid var(--border)',
                      background: 'var(--surface)',
                      color: '#2563EB',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      transition: 'all 0.15s ease',
                    }}
                  >
                    <BarChart3 size={15} />
                  </button>
                  <button
                    onClick={() => navigate('/chat-settings')}
                    title="ตั้งค่าระบบแชท, จัดกลุ่มสุ่มแอดมิน & สิทธิ์เข้าใช้งาน"
                    style={{
                      width: '32px',
                      height: '32px',
                      borderRadius: '8px',
                      border: '1px solid var(--border)',
                      background: 'var(--surface)',
                      color: 'var(--text-secondary)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      transition: 'all 0.15s ease',
                    }}
                  >
                    <SettingsIcon size={15} />
                  </button>
                </>
              )}

              {/* Sound Toggle Icon Button */}
              <button
                onClick={() => setSoundEnabled(!soundEnabled)}
                title={soundEnabled ? 'เสียงแจ้งเตือน: เปิดอยู่ (คลิกเพื่อปิด)' : 'เสียงแจ้งเตือน: ปิดอยู่ (คลิกเพื่อเปิด)'}
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '8px',
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  color: soundEnabled ? 'var(--blue)' : 'var(--text-secondary)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  transition: 'all 0.15s ease',
                }}
              >
                {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
              </button>
            </div>

            {/* Row 2: Assignment Segmented Control (ทั้งหมด / ของฉัน / รอจ่ายงาน) - สวย ไม่ตกบรรทัด! */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                background: 'var(--surface-muted, #F1F5F9)',
                border: '1px solid var(--border)',
                borderRadius: '8px',
                padding: '2.5px',
                gap: '2px',
              }}
            >
              {(effectiveVisibilityPolicy === 'mine_only'
                ? [{ key: 'mine', label: 'ของฉัน', count: myChatsCount, icon: <UserCheck size={12} /> }]
                : [
                    { key: 'all', label: 'ทั้งหมด', count: visibleConversations.length, icon: null },
                    { key: 'mine', label: 'ของฉัน', count: myChatsCount, icon: <UserCheck size={12} /> },
                    { key: 'unassigned', label: 'รอจ่ายงาน', count: unassignedChatsCount, icon: <AlertCircle size={12} /> },
                  ]
              ).map((tab) => {
                const isActive =
                  effectiveVisibilityPolicy === 'mine_only' ? tab.key === 'mine' : assignFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setAssignFilter(tab.key as any)}
                    style={{
                      flex: 1,
                      padding: '4px 4px',
                      fontSize: '0.72rem',
                      fontWeight: isActive ? 700 : 500,
                      borderRadius: '6px',
                      border: 'none',
                      cursor: 'pointer',
                      background: isActive ? 'var(--surface, #FFFFFF)' : 'transparent',
                      color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                      boxShadow: isActive ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                      transition: 'all 0.15s ease',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '4px',
                      minHeight: '26px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {tab.icon && (
                      <span style={{ color: isActive ? 'var(--blue)' : 'inherit', display: 'flex' }}>
                        {tab.icon}
                      </span>
                    )}
                    <span>{tab.label}</span>
                    {tab.count !== undefined && tab.count > 0 && (
                      <span
                        style={{
                          fontSize: '9px',
                          fontWeight: 800,
                          padding: '0.5px 5px',
                          borderRadius: '10px',
                          background:
                            tab.key === 'unassigned'
                              ? isActive
                                ? '#F59E0B'
                                : '#FEF3C7'
                              : tab.key === 'mine'
                              ? isActive
                                ? 'var(--blue)'
                                : '#DBEAFE'
                              : isActive
                              ? 'var(--border)'
                              : 'rgba(0,0,0,0.06)',
                          color:
                            tab.key === 'unassigned'
                              ? isActive
                                ? '#FFFFFF'
                                : '#B45309'
                              : tab.key === 'mine'
                              ? isActive
                                ? '#FFFFFF'
                                : '#1D4ED8'
                              : 'var(--text-secondary)',
                          lineHeight: '13px',
                          minWidth: '14px',
                          textAlign: 'center',
                        }}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Row 3: Status Quick Filter Chips (ยังไม่อ่าน / เปิดอยู่ / ปิดเคสแล้ว / ทั้งหมด) */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                fontSize: '0.68rem',
              }}
            >
              {[
                {
                  key: 'unread',
                  label: 'ยังไม่อ่าน',
                  count: activeUnreadTotal,
                  dot: '#EF4444',
                },
                {
                  key: 'unreplied',
                  label: 'รอเราตอบ',
                  count: unrepliedChatsCount,
                  dot: '#F59E0B',
                },
                { key: 'active', label: 'เปิดอยู่' },
                { key: 'resolved', label: 'ปิดเคสแล้ว' },
                { key: 'all', label: 'ทั้งหมด' },
              ].map((st) => {
                const isSelected = statusFilter === st.key;
                return (
                  <button
                    key={st.key}
                    type="button"
                    onClick={() => setStatusFilter(st.key as any)}
                    style={{
                      padding: '2px 7px',
                      borderRadius: '12px',
                      fontSize: '0.67rem',
                      fontWeight: isSelected ? 700 : 500,
                      cursor: 'pointer',
                      border: isSelected
                        ? st.key === 'unread'
                          ? '1px solid #FDA4AF'
                          : '1px solid var(--border)'
                        : '1px solid transparent',
                      background: isSelected
                        ? st.key === 'unread'
                          ? '#FFE4E6'
                          : 'var(--surface)'
                        : 'transparent',
                      color:
                        st.key === 'unread' && (isSelected || (st.count && st.count > 0))
                          ? '#E11D48'
                          : isSelected
                          ? 'var(--text-primary)'
                          : 'var(--text-secondary)',
                      boxShadow: isSelected ? '0 1px 2px rgba(0,0,0,0.04)' : 'none',
                      transition: 'all 0.15s ease',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {st.dot && (
                      <span
                        style={{
                          width: '6px',
                          height: '6px',
                          borderRadius: '50%',
                          background: st.dot,
                          display: 'inline-block',
                          flexShrink: 0,
                        }}
                      />
                    )}
                    <span>{st.label}</span>
                    {st.count !== undefined && st.count > 0 && (
                      <span
                        style={{
                          fontSize: '9px',
                          fontWeight: 800,
                          padding: '0 4px',
                          borderRadius: '8px',
                          background: isSelected ? '#E11D48' : '#FECDD3',
                          color: isSelected ? '#FFFFFF' : '#9F1239',
                          lineHeight: '12px',
                        }}
                      >
                        {st.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Row 4: Channels (LINE / FB / IG) - ชั้นที่ 1 พอดีจอ สบายตา */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '1px 0',
              }}
            >
              <button
                type="button"
                onClick={() => setPlatformFilter('all')}
                style={{
                  padding: '2px 8px',
                  fontSize: '0.66rem',
                  fontWeight: platformFilter === 'all' ? 700 : 500,
                  borderRadius: '12px',
                  border: platformFilter === 'all' ? '1px solid var(--blue)' : '1px solid var(--border)',
                  background: platformFilter === 'all' ? 'var(--blue)' : 'var(--surface)',
                  color: platformFilter === 'all' ? '#fff' : 'var(--text-secondary)',
                  cursor: 'pointer',
                  flexShrink: 0,
                  transition: 'all 0.15s ease',
                }}
                title="ทุกช่องทาง (All Channels)"
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setPlatformFilter(platformFilter === 'line' ? 'all' : 'line')}
                style={{
                  padding: '2px 8px',
                  fontSize: '0.66rem',
                  fontWeight: platformFilter === 'line' ? 700 : 500,
                  borderRadius: '12px',
                  border: platformFilter === 'line' ? '1px solid #06C755' : '1px solid var(--border)',
                  background: platformFilter === 'line' ? '#ECFDF5' : 'var(--surface)',
                  color: platformFilter === 'line' ? '#047857' : 'var(--text-secondary)',
                  cursor: 'pointer',
                  flexShrink: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '3px',
                  transition: 'all 0.15s ease',
                }}
              >
                <LineIcon size={11} />
                <span>LINE</span>
              </button>
              <button
                type="button"
                onClick={() => setPlatformFilter(platformFilter === 'facebook' ? 'all' : 'facebook')}
                style={{
                  padding: '2px 8px',
                  fontSize: '0.66rem',
                  fontWeight: platformFilter === 'facebook' ? 700 : 500,
                  borderRadius: '12px',
                  border: platformFilter === 'facebook' ? '1px solid #0084FF' : '1px solid var(--border)',
                  background: platformFilter === 'facebook' ? '#EFF6FF' : 'var(--surface)',
                  color: platformFilter === 'facebook' ? '#1D4ED8' : 'var(--text-secondary)',
                  cursor: 'pointer',
                  flexShrink: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '3px',
                  transition: 'all 0.15s ease',
                }}
              >
                <FacebookIcon size={11} />
                <span>FB</span>
              </button>
              <button
                type="button"
                onClick={() => setPlatformFilter(platformFilter === 'instagram' ? 'all' : 'instagram')}
                style={{
                  padding: '2px 8px',
                  fontSize: '0.66rem',
                  fontWeight: platformFilter === 'instagram' ? 700 : 500,
                  borderRadius: '12px',
                  border: platformFilter === 'instagram' ? '1px solid #E1306C' : '1px solid var(--border)',
                  background: platformFilter === 'instagram' ? '#FDF2F8' : 'var(--surface)',
                  color: platformFilter === 'instagram' ? '#BE185D' : 'var(--text-secondary)',
                  cursor: 'pointer',
                  flexShrink: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '3px',
                  transition: 'all 0.15s ease',
                }}
              >
                <InstagramIcon size={11} />
                <span>IG</span>
              </button>
            </div>

            {/* Row 5: Brands - ชั้นที่ 2 คลิกลากเมาส์ได้ (Drag to Scroll) และหมุนล้อเมาส์ได้ */}
            <div
              ref={brandScrollRef}
              onMouseDown={handleBrandMouseDown}
              onMouseMove={handleBrandMouseMove}
              onMouseUp={handleBrandMouseUp}
              onMouseLeave={handleBrandMouseUp}
              onWheel={(e) => {
                if (e.deltaY !== 0 && brandScrollRef.current) {
                  brandScrollRef.current.scrollLeft += e.deltaY * 0.9;
                }
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                overflowX: 'auto',
                whiteSpace: 'nowrap',
                scrollbarWidth: 'none',
                msOverflowStyle: 'none',
                cursor: isBrandDragging ? 'grabbing' : 'grab',
                userSelect: 'none',
                paddingBottom: '2px',
              }}
              title="คลิกแล้วลากเมาส์ซ้าย-ขวา หรือหมุนล้อเมาส์เพื่อดูแบรนด์ทั้งหมด"
            >
              <button
                type="button"
                onClick={(e) => {
                  if (brandHasDragged.current) {
                    e.preventDefault();
                    return;
                  }
                  setBrandFilter('all');
                }}
                style={{
                  padding: '2px 8px',
                  fontSize: '0.66rem',
                  fontWeight: effectiveBrandFilter === 'all' ? 700 : 500,
                  borderRadius: '12px',
                  border: effectiveBrandFilter === 'all' ? '1px solid var(--border-strong)' : '1px solid var(--border)',
                  background: effectiveBrandFilter === 'all' ? 'var(--border-strong)' : 'var(--surface)',
                  color: effectiveBrandFilter === 'all' ? '#fff' : 'var(--text-secondary)',
                  cursor: isBrandDragging ? 'grabbing' : 'pointer',
                  flexShrink: 0,
                  transition: 'all 0.15s ease',
                }}
                title="ทุกแบรนด์ (All Brands)"
              >
                All
              </button>

              {getChannelBrandOptions(channels)
                .filter((b) => !myAllowedBrands || myAllowedBrands.length === 0 || isBrandAllowed(myAllowedBrands, b.slug))
                .map((b) => {
                const isActive = normalizeBrandSlug(effectiveBrandFilter) === b.slug;
                return (
                  <button
                    key={b.slug}
                    type="button"
                    onClick={(e) => {
                      if (brandHasDragged.current) {
                        e.preventDefault();
                        return;
                      }
                      setBrandFilter(isActive ? 'all' : b.slug);
                    }}
                    style={{
                      padding: '2px 8px',
                      fontSize: '0.66rem',
                      fontWeight: 700,
                      borderRadius: '12px',
                      border: isActive ? `1.5px solid ${b.bg}` : '1px solid var(--border)',
                      background: isActive ? `${b.bg}15` : 'var(--surface)',
                      color: b.bg,
                      cursor: isBrandDragging ? 'grabbing' : 'pointer',
                      flexShrink: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px',
                      transition: 'all 0.15s ease',
                    }}
                    title={b.label}
                  >
                    {b.logo && (
                      <img
                        src={b.logo}
                        alt=""
                        style={{ width: '11px', height: '11px', borderRadius: '50%', objectFit: 'cover' }}
                      />
                    )}
                    <span>{b.shortLabel}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* List Items */}
          <div
            onScroll={(e) => {
              const el = e.currentTarget;
              if (
                el.scrollHeight - el.scrollTop - el.clientHeight < 180 &&
                hasMoreConvs &&
                !loadingMoreConvs &&
                !loadingConvs
              ) {
                void loadMoreConversations();
              }
            }}
            style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}
          >
            {loadingConvs ? (
              <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                กำลังโหลดการสนทนา...
              </div>
            ) : filteredConversations.length === 0 ? (
              <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                <MessageSquare size={32} style={{ margin: '0 auto 8px', opacity: 0.4 }} />
                <p style={{ margin: 0, fontSize: '0.85rem', fontWeight: 500 }}>ไม่พบประวัติการแชท</p>
                <p style={{ margin: '4px 0 0', fontSize: '0.75rem', opacity: 0.7 }}>
                  เมื่อมีลูกค้าทัก LINE หรือ Facebook จะปรากฏขึ้นที่นี่
                </p>
              </div>
            ) : (
              filteredConversations.map((conv) => {
                const isSelected = selectedConv?.id === conv.id;
                const isLine = conv.platform === 'line';
                const isIg = conv.platform === 'instagram';
                const avatarBg = isLine ? '#D1FAE5' : isIg ? '#FCE7F3' : '#DBEAFE';
                const avatarColor = isLine ? '#065F46' : isIg ? '#9D174D' : '#1E40AF';
                const badgeTitle = isLine
                  ? 'LINE Official Account'
                  : isIg
                  ? 'Instagram Direct'
                  : 'Facebook Messenger';
                const convTagSet = getBrandTags(systemConfig, conv.brand);
                const rowStageColor = conv.metadata?.lead_tag
                  ? convTagSet.leadTags.find((t) => t.label === conv.metadata?.lead_tag)?.color ||
                    LEAD_STAGE_TAGS.find((t) => t.value === conv.metadata?.lead_tag)?.color
                  : conv.metadata?.customer_type_tag
                  ? convTagSet.customerTypeTags.find((t) => t.label === conv.metadata?.customer_type_tag)?.color ||
                    CUSTOMER_TYPE_COLORS[conv.metadata.customer_type_tag]
                  : undefined;

                return (
                  <div
                    key={conv.id}
                    onClick={() => handleSelectConversation(conv)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setConvContextMenu({
                        conv,
                        x: Math.min(e.clientX, window.innerWidth - 220),
                        y: Math.min(e.clientY, window.innerHeight - 170),
                      });
                    }}
                    style={{
                      padding: '12px',
                      borderBottom: '1px solid var(--border)',
                      cursor: 'pointer',
                      background: rowStageColor
                        ? `${rowStageColor}${isSelected ? '24' : '12'}`
                        : isSelected
                        ? 'var(--surface)'
                        : 'transparent',
                      borderLeft: rowStageColor
                        ? `3px solid ${rowStageColor}`
                        : isSelected
                        ? '3px solid var(--blue)'
                        : '3px solid transparent',
                      transition: 'background 0.15s ease',
                      display: 'flex',
                      gap: '10px',
                      alignItems: 'center',
                    }}
                  >
                    {/* Avatar with Platform Badge (Bottom-Right) - โปรไฟล์กลม สะอาดตา ไม่มีริบบิ้นทับหัว */}
                    <div style={{ position: 'relative', flexShrink: 0 }}>
                      <div
                        style={{
                          width: '46px',
                          height: '46px',
                          borderRadius: '50%',
                          background: avatarBg,
                          color: avatarColor,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 700,
                          fontSize: '0.95rem',
                          overflow: 'hidden',
                          boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
                        }}
                      >
                        {conv.customer_avatar ? (
                          <img
                            src={conv.customer_avatar}
                            alt=""
                            referrerPolicy="no-referrer"
                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                          />
                        ) : (
                          conv.customer_name.charAt(0).toUpperCase() || 'C'
                        )}
                      </div>

                      {/* Mini Platform Badge - ทแยงมุมขวาล่าง */}
                      <span
                        style={{
                          position: 'absolute',
                          bottom: '-2px',
                          right: '-2px',
                          width: '18px',
                          height: '18px',
                          borderRadius: '50%',
                          background: 'var(--surface)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          border: '2px solid var(--surface)',
                          boxShadow: '0 1px 3px rgba(0,0,0,0.25)',
                          overflow: 'hidden',
                          zIndex: 2,
                        }}
                        title={badgeTitle}
                      >
                        {isLine ? (
                          <LineIcon size={13} />
                        ) : isIg ? (
                          <InstagramIcon size={13} />
                        ) : (
                          <FacebookIcon size={13} />
                        )}
                      </span>
                    </div>

                    {/* Info: 3 Clean Rows */}
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '3px' }}>
                      {/* Row 1: ชื่อลูกค้า + โลโก้และชื่อแบรนด์ล้วนๆ (ไม่มีกล่องครอบ ไม่ใช้ริบบิ้น เห็นครบ 100%) + เวลา */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flex: 1 }}>
                          {conv.metadata?.is_pinned && (
                            <span title="ปักหมุดแล้ว" style={{ color: '#D97706', flexShrink: 0, display: 'inline-flex' }}>
                              <Pin size={12} fill="#F59E0B" />
                            </span>
                          )}
                          {conv.metadata?.internal_note && (
                            <span title={`โน้ต: ${conv.metadata.internal_note}`} style={{ color: '#CA8A04', flexShrink: 0, display: 'inline-flex' }}>
                              <StickyNote size={12} />
                            </span>
                          )}
                          <span
                            style={{
                              fontWeight: conv.unread_count > 0 ? 700 : 600,
                              fontSize: '0.86rem',
                              color: 'var(--text-primary)',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                            title={conv.customer_name}
                          >
                            {conv.customer_name}
                          </span>

                          {/* Brand: เอาแค่โลโก้กลม + ชื่อแบรนด์ล้วนๆ ไม่ครอบกล่อง ไม่ตีกรอบ เห็นชื่อครบถ้วน */}
                          {(() => {
                            const bInfo = getBrandDisplay(conv.brand, channels);
                            return (
                              <span
                                style={{
                                  fontSize: '0.68rem',
                                  fontWeight: 700,
                                  color: bInfo.bg,
                                  flexShrink: 0,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '3.5px',
                                  whiteSpace: 'nowrap',
                                }}
                                title={`แบรนด์: ${bInfo.label}`}
                              >
                                {bInfo.logo ? (
                                  <img
                                    src={bInfo.logo}
                                    alt=""
                                    style={{ width: '12px', height: '12px', borderRadius: '50%', objectFit: 'cover' }}
                                  />
                                ) : (
                                  <span
                                    style={{
                                      width: '7px',
                                      height: '7px',
                                      borderRadius: '50%',
                                      background: bInfo.bg,
                                      display: 'inline-block',
                                    }}
                                  />
                                )}
                                <span>{bInfo.shortLabel}</span>
                              </span>
                            );
                          })()}
                        </div>

                        {/* เวลา (ขวาบน) */}
                        <span style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', flexShrink: 0 }}>
                          {conv.last_message_at
                            ? new Date(conv.last_message_at).toLocaleTimeString('th-TH', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })
                            : ''}
                        </span>
                      </div>

                      {/* Row 2: ข้อความล่าสุด (กว้างเต็มที่ ไม่โดนบีบ) + ป้ายยังไม่อ่าน */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                        <span
                          style={{
                            fontSize: '0.75rem',
                            color: conv.unread_count > 0 ? 'var(--text-primary)' : 'var(--text-secondary)',
                            fontWeight: conv.unread_count > 0 ? 600 : 400,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            flex: 1,
                          }}
                        >
                          {conv.last_message || 'เริ่มการสนทนา'}
                        </span>

                        {conv.unread_count > 0 && (
                          <span
                            style={{
                              background: '#EF4444',
                              color: '#fff',
                              borderRadius: '10px',
                              padding: '1px 6px',
                              fontSize: '0.68rem',
                              fontWeight: 800,
                              flexShrink: 0,
                              lineHeight: '14px',
                              minWidth: '16px',
                              textAlign: 'center',
                            }}
                          >
                            {conv.unread_count}
                          </span>
                        )}
                      </div>

                      {/* Row 3: รูปวงกลมคนดูแล (เอาแค่วงกลม แสดงครบทุกคน ชี้เมาส์ขึ้นชื่อ) */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '3px', marginTop: '2px' }}>
                        {(() => {
                          const cellAgents = getConversationAgents(conv, users);
                          const STACK_COLORS = ['#3B82F6', '#8B5CF6', '#10B981', '#F59E0B', '#EC4899'];

                          if (cellAgents.length === 0) {
                            return (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setAssignModalConv(conv);
                                }}
                                style={{
                                  width: '20px',
                                  height: '20px',
                                  borderRadius: '50%',
                                  border: '1.5px dashed #CBD5E1',
                                  background: 'rgba(0,0,0,0.02)',
                                  color: '#94A3B8',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  padding: 0,
                                  cursor: 'pointer',
                                  flexShrink: 0,
                                  transition: 'all 0.15s ease',
                                }}
                                onMouseEnter={(e) => {
                                  e.currentTarget.style.borderColor = '#3B82F6';
                                  e.currentTarget.style.color = '#2563EB';
                                  e.currentTarget.style.background = '#EFF6FF';
                                }}
                                onMouseLeave={(e) => {
                                  e.currentTarget.style.borderColor = '#CBD5E1';
                                  e.currentTarget.style.color = '#94A3B8';
                                  e.currentTarget.style.background = 'rgba(0,0,0,0.02)';
                                }}
                                title="ยังไม่มีผู้ดูแล (คลิกเพื่อเพิ่มคนดูแลลูกค้า)"
                              >
                                <Plus size={10} strokeWidth={2.5} />
                              </button>
                            );
                          }

                          const rowGroupName = resolveConvGroupName(conv);
                          const isAutoUnnamed = !rowGroupName && cellAgents.length > 1;

                          return (
                            <div
                              onClick={(e) => {
                                e.stopPropagation();
                                setAssignModalConv(conv);
                              }}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                cursor: 'pointer',
                                padding: '1px 0',
                                minWidth: 0,
                                maxWidth: '100%',
                              }}
                              title={`${rowGroupName ? `กลุ่ม: ${rowGroupName} • ` : isAutoUnnamed ? 'กลุ่มออโต้ (ยังไม่มีชื่อ) • ' : ''}ผู้ดูแล (${cellAgents.length} คน): ${cellAgents.map((a) => a.first_name || a.nickname).join(', ')} (คลิกเพื่อจัดการ)`}
                            >
                              {cellAgents.map((ag, idx) => {
                                const agAvatar = ag.avatar_url ? avatarUrl(ag.avatar_url) : null;
                                const agName = ag.first_name || ag.nickname || 'U';
                                return (
                                  <div
                                    key={ag.id}
                                    style={{
                                      width: '20px',
                                      height: '20px',
                                      borderRadius: '50%',
                                      border: '1.5px solid var(--surface, #ffffff)',
                                      background: STACK_COLORS[idx % STACK_COLORS.length],
                                      color: '#ffffff',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      overflow: 'hidden',
                                      marginLeft: idx > 0 ? '-6px' : 0,
                                      zIndex: cellAgents.length - idx,
                                      boxShadow: '0 1px 2px rgba(0,0,0,0.12)',
                                      flexShrink: 0,
                                      transition: 'transform 0.15s ease, z-index 0.15s ease',
                                    }}
                                    onMouseEnter={(e) => {
                                      e.currentTarget.style.transform = 'scale(1.22)';
                                      e.currentTarget.style.zIndex = '20';
                                    }}
                                    onMouseLeave={(e) => {
                                      e.currentTarget.style.transform = 'scale(1)';
                                      e.currentTarget.style.zIndex = String(cellAgents.length - idx);
                                    }}
                                    title={`ผู้ดูแล: ${agName}`}
                                  >
                                    {agAvatar ? (
                                      <img
                                        src={agAvatar}
                                        alt=""
                                        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                      />
                                    ) : (
                                      <span style={{ fontSize: '9px', fontWeight: 800 }}>
                                        {agName.charAt(0).toUpperCase()}
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                              {rowGroupName ? (
                                <span
                                  style={{
                                    marginLeft: '6px',
                                    fontSize: '0.72rem',
                                    fontWeight: 700,
                                    color: '#2563EB',
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                  }}
                                >
                                  {rowGroupName}
                                </span>
                              ) : isAutoUnnamed ? (
                                <span
                                  style={{
                                    marginLeft: '6px',
                                    fontSize: '0.69rem',
                                    fontWeight: 600,
                                    color: '#64748B',
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                  }}
                                >
                                  กลุ่ม (ยังไม่มีชื่อ)
                                </span>
                              ) : null}
                            </div>
                          );
                        })()}
                        {(conv.metadata?.lead_tag || conv.metadata?.customer_type_tag) && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap', marginTop: '4px' }}>
                            {conv.metadata?.lead_tag && (() => {
                              const stageColor =
                                convTagSet.leadTags.find((t) => t.label === conv.metadata?.lead_tag)?.color ||
                                LEAD_STAGE_TAGS.find((t) => t.value === conv.metadata?.lead_tag)?.color ||
                                '#475569';
                              return (
                                <span
                                  style={{
                                    fontSize: '0.62rem',
                                    fontWeight: 700,
                                    padding: '1px 7px',
                                    borderRadius: '999px',
                                    background: stageColor,
                                    color: '#fff',
                                    border: `1px solid ${stageColor}`,
                                    lineHeight: 1.4,
                                  }}
                                >
                                  {conv.metadata.lead_tag}
                                </span>
                              );
                            })()}
                            {conv.metadata?.customer_type_tag && (() => {
                              const typeColor =
                                convTagSet.customerTypeTags.find((t) => t.label === conv.metadata?.customer_type_tag)?.color ||
                                CUSTOMER_TYPE_COLORS[conv.metadata.customer_type_tag] ||
                                '#475569';
                              return (
                                <span
                                  style={{
                                    fontSize: '0.62rem',
                                    fontWeight: 700,
                                    padding: '1px 7px',
                                    borderRadius: '999px',
                                    background: typeColor,
                                    color: '#fff',
                                    border: `1px solid ${typeColor}`,
                                    lineHeight: 1.4,
                                  }}
                                >
                                  {conv.metadata.customer_type_tag}
                                </span>
                              );
                            })()}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            {!loadingConvs && hasMoreConvs && (
              <div style={{ padding: '10px 12px', display: 'flex', justifyContent: 'center' }}>
                <button
                  type="button"
                  onClick={() => void loadMoreConversations()}
                  disabled={loadingMoreConvs}
                  style={{
                    width: '100%',
                    padding: '7px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                    color: 'var(--text-secondary)',
                    fontSize: '0.76rem',
                    fontWeight: 600,
                    cursor: loadingMoreConvs ? 'wait' : 'pointer',
                  }}
                >
                  {loadingMoreConvs ? 'กำลังโหลดแชทเพิ่มเติม...' : '↓ โหลดแชทเก่าเพิ่มเติม'}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* ================= RIGHT PANEL: CHAT ROOM ================= */}
        {selectedConv ? (
          <div
            onDragEnter={(e) => {
              e.preventDefault();
              e.stopPropagation();
              dragCounterRef.current += 1;
              if (e.dataTransfer?.types?.includes('Files')) {
                setIsDraggingFiles(true);
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              e.stopPropagation();
              dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
              if (dragCounterRef.current === 0) {
                setIsDraggingFiles(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              dragCounterRef.current = 0;
              setIsDraggingFiles(false);
              if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
                queueChatFiles(e.dataTransfer.files);
              }
            }}
            style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, position: 'relative' }}
          >
            {isDraggingFiles && (
              <div
                style={{
                  position: 'absolute',
                  inset: '10px',
                  zIndex: 50,
                  borderRadius: '16px',
                  border: '2px dashed var(--blue)',
                  background: 'rgba(239, 246, 255, 0.92)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  pointerEvents: 'none',
                }}
              >
                <ImageIcon size={36} style={{ color: 'var(--blue)' }} />
                <div style={{ fontSize: '0.95rem', fontWeight: 700, color: '#1D4ED8' }}>
                  ปล่อยรูปภาพหรือไฟล์ที่นี่เพื่อแนบส่ง
                </div>
                <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                  รองรับหลายไฟล์พร้อมกัน · ตรวจสอบตัวอย่างก่อนกดส่งได้
                </div>
              </div>
            )}
            {/* Chat Room Header */}
            <div
              style={{
                padding: '12px 18px',
                borderBottom: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: 'var(--surface)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div
                  style={{
                    width: '38px',
                    height: '38px',
                    borderRadius: '50%',
                    background: selectedConv.platform === 'line' ? '#D1FAE5' : '#DBEAFE',
                    color: selectedConv.platform === 'line' ? '#065F46' : '#1E40AF',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontWeight: 700,
                  }}
                >
                  {selectedConv.customer_avatar ? (
                    <img
                      src={selectedConv.customer_avatar}
                      alt=""
                      referrerPolicy="no-referrer"
                      style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }}
                    />
                  ) : (
                    selectedConv.customer_name.charAt(0)
                  )}
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {isEditingName ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <input
                          type="text"
                          value={editNameValue}
                          onChange={(e) => setEditNameValue(e.target.value)}
                          onKeyDown={async (e) => {
                            if (e.key === 'Enter') await handleSaveCustomerName();
                            if (e.key === 'Escape') setIsEditingName(false);
                          }}
                          autoFocus
                          style={{
                            padding: '3px 8px',
                            borderRadius: '6px',
                            border: '1px solid var(--blue)',
                            background: 'var(--surface)',
                            color: 'var(--text-primary)',
                            fontSize: '0.88rem',
                            fontWeight: 600,
                          }}
                        />
                        <button
                          onClick={handleSaveCustomerName}
                          style={{
                            padding: '3px 8px',
                            borderRadius: '6px',
                            background: 'var(--blue)',
                            color: '#fff',
                            border: 'none',
                            fontSize: '0.72rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          บันทึก
                        </button>
                        <button
                          onClick={() => setIsEditingName(false)}
                          style={{
                            padding: '3px 8px',
                            borderRadius: '6px',
                            background: 'transparent',
                            color: 'var(--text-secondary)',
                            border: '1px solid var(--border)',
                            fontSize: '0.72rem',
                            cursor: 'pointer',
                          }}
                        >
                          ยกเลิก
                        </button>
                      </div>
                    ) : (
                      <>
                        <span style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--text-primary)' }}>
                          {selectedConv.customer_name}
                        </span>
                        <button
                          onClick={() => {
                            setIsEditingName(true);
                            setEditNameValue(selectedConv.customer_name);
                          }}
                          title="แก้ไขชื่อลูกค้า"
                          style={{
                            border: 'none',
                            background: 'none',
                            cursor: 'pointer',
                            color: 'var(--text-secondary)',
                            padding: '2px',
                            display: 'flex',
                            alignItems: 'center',
                          }}
                        >
                          <Edit2 size={13} />
                        </button>
                      </>
                    )}
                    {(() => {
                      const bInfo = getBrandDisplay(selectedConv.brand, channels);
                      const platformTitle =
                        selectedConv.platform === 'line'
                          ? 'LINE OA'
                          : selectedConv.platform === 'instagram'
                          ? 'Instagram'
                          : 'Facebook Page';
                      return (
                        <span
                          title={`${bInfo.label} (${platformTitle})`}
                          style={{
                            fontSize: '0.75rem',
                            fontWeight: 700,
                            color: bInfo.bg,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '7px',
                            marginLeft: '2px',
                          }}
                        >
                          <span
                            style={{
                              position: 'relative',
                              width: '20px',
                              height: '20px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                            }}
                          >
                            {bInfo.logo ? (
                              <img
                                src={bInfo.logo}
                                alt=""
                                style={{ width: '20px', height: '20px', borderRadius: '50%', objectFit: 'cover' }}
                              />
                            ) : (
                              <span
                                style={{
                                  width: '20px',
                                  height: '20px',
                                  borderRadius: '50%',
                                  background: bInfo.bg,
                                  color: bInfo.color,
                                  fontSize: '10px',
                                  fontWeight: 800,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                              >
                                {bInfo.label.charAt(0).toUpperCase()}
                              </span>
                            )}
                            <span
                              style={{
                                position: 'absolute',
                                bottom: '-2px',
                                right: '-3px',
                                width: '12px',
                                height: '12px',
                                borderRadius: '50%',
                                background: 'var(--surface)',
                                border: '1.5px solid var(--surface)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                boxShadow: '0 1px 2px rgba(0,0,0,0.2)',
                              }}
                            >
                              {selectedConv.platform === 'line' ? (
                                <LineIcon size={9} />
                              ) : selectedConv.platform === 'instagram' ? (
                                <InstagramIcon size={9} />
                              ) : (
                                <FacebookIcon size={9} />
                              )}
                            </span>
                          </span>
                          <span>{bInfo.label}</span>
                        </span>
                      );
                    })()}
                  </div>
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    ID: {selectedConv.platform_user_id.slice(0, 16)}...
                  </span>
                </div>
              </div>

              {/* Status / Actions */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {/* Agent Assignment Widget */}
                {(() => {
                  const headerAgents = getConversationAgents(selectedConv, users);
                  const headerGroupName = resolveConvGroupName(selectedConv);
                  const assignedAgent = headerAgents[0] || users.find((u) => u.id === selectedConv.assigned_to);
                  const isGroupDisplay = Boolean(headerGroupName) || headerAgents.length > 1;
                  const stackColors = ['#3B82F6', '#8B5CF6', '#10B981', '#F59E0B', '#EC4899'];

                  return (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      {/* Assigned Agent / Group Badge & Dropdown Trigger (Admin Only for Editing) */}
                      <div style={{ position: 'relative' }}>
                        {(() => {
                          const canManageAssign = isAdminForBrand(selectedConv.brand);
                          return (
                            <>
                        <button
                          type="button"
                          onClick={canManageAssign ? () => setShowAssignDropdown(!showAssignDropdown) : undefined}
                          style={{
                            padding: '5px 10px',
                            borderRadius: '8px',
                            fontSize: '0.78rem',
                            fontWeight: 600,
                            border: '1px solid var(--border)',
                            cursor: canManageAssign ? 'pointer' : 'default',
                            background: assignedAgent || headerGroupName ? 'var(--surface-muted)' : '#FEF3C7',
                            color: assignedAgent || headerGroupName ? 'var(--text-primary)' : '#92400E',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                          }}
                          title={
                            headerAgents.length > 0
                              ? `${headerGroupName ? `กลุ่ม: ${headerGroupName} • ` : ''}ผู้ดูแล: ${headerAgents.map((a) => a.first_name || a.nickname).join(', ')}`
                              : canManageAssign
                              ? 'คลิกเพื่อเลือกหรือเปลี่ยนผู้ดูแลลูกค้าคนนี้'
                              : 'ยังไม่มีผู้ดูแล'
                          }
                        >
                          {isGroupDisplay ? (
                            <>
                              <div style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
                                {headerAgents.slice(0, 3).map((ag, idx) => {
                                  const agAv = ag.avatar_url ? avatarUrl(ag.avatar_url) : null;
                                  return (
                                    <div
                                      key={ag.id}
                                      style={{
                                        width: '18px',
                                        height: '18px',
                                        borderRadius: '50%',
                                        border: '1.5px solid #fff',
                                        background: stackColors[idx % stackColors.length],
                                        color: '#fff',
                                        fontSize: '9px',
                                        fontWeight: 700,
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        overflow: 'hidden',
                                        marginLeft: idx > 0 ? '-6px' : 0,
                                        zIndex: 3 - idx,
                                      }}
                                    >
                                      {agAv ? (
                                        <img src={agAv} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                      ) : (
                                        (ag.first_name || ag.nickname || 'U').charAt(0).toUpperCase()
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                              <span
                                style={{
                                  maxWidth: '160px',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  fontWeight: 700,
                                  color: headerGroupName ? '#2563EB' : 'var(--text-primary)',
                                }}
                              >
                                {headerGroupName || `กลุ่ม (ยังไม่มีชื่อ)`}
                              </span>
                            </>
                          ) : assignedAgent ? (
                            <>
                              {assignedAgent.avatar_url ? (
                                <img
                                  src={avatarUrl(assignedAgent.avatar_url) || ''}
                                  alt=""
                                  style={{ width: '18px', height: '18px', borderRadius: '50%', objectFit: 'cover' }}
                                />
                              ) : (
                                <div
                                  style={{
                                    width: '18px',
                                    height: '18px',
                                    borderRadius: '50%',
                                    background: '#3B82F6',
                                    color: '#fff',
                                    fontSize: '10px',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                  }}
                                >
                                  {(assignedAgent.first_name || assignedAgent.nickname || 'U').charAt(0).toUpperCase()}
                                </div>
                              )}
                              <span style={{ maxWidth: '120px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {assignedAgent.first_name || assignedAgent.nickname || 'ผู้ดูแล'}
                              </span>
                            </>
                          ) : (
                            <>
                              <span style={{ fontSize: '13px' }}>⚠️</span>
                              <span>ยังไม่มีผู้ดูแล</span>
                            </>
                          )}
                          {canManageAssign && <ChevronDown size={13} style={{ opacity: 0.6 }} />}
                        </button>

                        {/* Dropdown Menu (Admin Only) */}
                        {canManageAssign && showAssignDropdown && (
                          <>
                            <div
                              style={{ position: 'fixed', inset: 0, zIndex: 998 }}
                              onClick={() => setShowAssignDropdown(false)}
                            />
                            <div
                              style={{
                                position: 'absolute',
                                top: '100%',
                                right: 0,
                                marginTop: '4px',
                                width: '250px',
                                maxHeight: '300px',
                                overflowY: 'auto',
                                background: 'var(--surface)',
                                border: '1px solid var(--border)',
                                borderRadius: '10px',
                                boxShadow: '0 10px 25px rgba(0,0,0,0.18)',
                                zIndex: 999,
                                padding: '4px',
                              }}
                            >
                              <div
                                style={{
                                  padding: '6px 8px',
                                  fontSize: '11px',
                                  fontWeight: 700,
                                  color: 'var(--text-secondary)',
                                  borderBottom: '1px solid var(--border)',
                                }}
                              >
                                มอบหมายผู้ดูแลลูกค้า
                              </div>

                              {/* Clear assignment option */}
                              <div
                                onClick={() => void handleManualAssign(null)}
                                style={{
                                  padding: '7px 10px',
                                  borderRadius: '6px',
                                  fontSize: '0.8rem',
                                  cursor: 'pointer',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  color: '#DC2626',
                                  background: !selectedConv.assigned_to ? 'rgba(239, 68, 68, 0.08)' : 'transparent',
                                }}
                              >
                                <span>✕ ยกเลิกผู้ดูแล (ไม่มีผู้ดูแล)</span>
                                {!selectedConv.assigned_to && <Check size={14} />}
                              </div>

                              {/* Multi-agent / Group manager trigger */}
                              <div
                                onClick={() => {
                                  setShowAssignDropdown(false);
                                  setAssignModalConv(selectedConv);
                                }}
                                style={{
                                  padding: '7px 10px',
                                  borderRadius: '6px',
                                  fontSize: '0.8rem',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  color: '#2563EB',
                                  background: 'rgba(37, 99, 235, 0.06)',
                                  marginBottom: '4px',
                                }}
                              >
                                <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                  <Users size={13} />
                                  <span>เพิ่มหลายคน / ตั้งชื่อกลุ่ม...</span>
                                </span>
                              </div>

                              {/* Saved Chat Care Groups Section */}
                              {careGroups.filter((g) => g.agent_ids.length > 0).length > 0 && (
                                <div style={{ borderBottom: '1px solid var(--border)', paddingBottom: '4px', marginBottom: '4px' }}>
                                  <div
                                    style={{
                                      padding: '4px 8px',
                                      fontSize: '10px',
                                      fontWeight: 800,
                                      color: '#2563EB',
                                    }}
                                  >
                                    กลุ่มแชท
                                  </div>
                                  {careGroups.filter((g) => g.agent_ids.length > 0).map((grp) => {
                                    const isGrpSelected = selectedConv.metadata?.assigned_group_id === grp.id;
                                    const grpLocks = grp.allowed_brands?.length
                                      ? grp.allowed_brands
                                      : systemConfig.group_weights?.[grp.id]?.allowed_brands;
                                    return (
                                      <div
                                        key={grp.id}
                                        onClick={() => void handleAssignCareGroup(grp)}
                                        style={{
                                          padding: '6px 10px',
                                          borderRadius: '6px',
                                          fontSize: '0.8rem',
                                          cursor: 'pointer',
                                          display: 'flex',
                                          alignItems: 'center',
                                          justifyContent: 'space-between',
                                          gap: '6px',
                                          background: isGrpSelected ? 'rgba(37, 99, 235, 0.1)' : 'transparent',
                                          color: isGrpSelected ? '#2563EB' : 'var(--text-primary)',
                                          fontWeight: isGrpSelected ? 700 : 500,
                                        }}
                                      >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flex: 1 }}>
                                          <Users size={14} color="#2563EB" style={{ flexShrink: 0 }} />
                                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {grp.name} ({grp.agent_ids.length})
                                          </span>
                                          {renderBrandLockTag(grpLocks, selectedConv.brand)}
                                        </div>
                                        {isGrpSelected && <Check size={14} />}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              {/* Legacy Active Routing Groups Section */}
                              {routingGroups.filter((g) => g.is_active && g.agent_ids.length > 0).length > 0 && (
                                <div style={{ borderBottom: '1px solid var(--border)', paddingBottom: '4px', marginBottom: '4px' }}>
                                  <div
                                    style={{
                                      padding: '4px 8px',
                                      fontSize: '10px',
                                      fontWeight: 800,
                                      color: '#4F46E5',
                                    }}
                                  >
                                    ทีมดูแล
                                  </div>
                                  {routingGroups.filter((g) => g.is_active && g.agent_ids.length > 0).map((grp) => {
                                    const isGrpSelected = selectedConv.metadata?.assigned_group_id === grp.id;
                                    return (
                                      <div
                                        key={grp.id}
                                        onClick={() => void handleAssignGroup(grp)}
                                        style={{
                                          padding: '6px 10px',
                                          borderRadius: '6px',
                                          fontSize: '0.8rem',
                                          cursor: 'pointer',
                                          display: 'flex',
                                          alignItems: 'center',
                                          justifyContent: 'space-between',
                                          background: isGrpSelected ? 'rgba(79, 70, 229, 0.1)' : 'transparent',
                                          color: isGrpSelected ? '#4F46E5' : 'var(--text-primary)',
                                          fontWeight: isGrpSelected ? 700 : 500,
                                        }}
                                      >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                          <Users size={14} color="#4F46E5" />
                                          <span>{grp.name} ({grp.agent_ids.length})</span>
                                        </div>
                                        {isGrpSelected && <Check size={14} />}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              {/* Individual Staff list */}
                              <div
                                style={{
                                  padding: '4px 8px',
                                  fontSize: '10px',
                                  fontWeight: 800,
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                👤 มอบหมายรายบุคคล (เซลล์/ผู้ดูแล)
                              </div>
                              {users.filter(u => hasChatAccess(u, accessUsers, routingGroups)).map((u) => {
                                const isSelected = selectedConv.assigned_to === u.id;
                                return (
                                  <div
                                    key={u.id}
                                    onClick={() => void handleManualAssign(u)}
                                    style={{
                                      padding: '6px 10px',
                                      borderRadius: '6px',
                                      fontSize: '0.8rem',
                                      cursor: 'pointer',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'space-between',
                                      background: isSelected ? 'rgba(37, 99, 235, 0.08)' : 'transparent',
                                      color: 'var(--text-primary)',
                                    }}
                                  >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                                      <div
                                        style={{
                                          width: '24px',
                                          height: '24px',
                                          borderRadius: '50%',
                                          background: '#64748B',
                                          color: '#fff',
                                          fontSize: '10px',
                                          display: 'flex',
                                          alignItems: 'center',
                                          justifyContent: 'center',
                                          flexShrink: 0,
                                          overflow: 'hidden',
                                        }}
                                      >
                                        {u.avatar_url ? (
                                          <img
                                            src={avatarUrl(u.avatar_url) || ''}
                                            alt=""
                                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                          />
                                        ) : (
                                          (u.nickname || u.first_name).charAt(0)
                                        )}
                                      </div>
                                      <div style={{ minWidth: 0 }}>
                                        <div style={{ fontWeight: 600, fontSize: '0.8rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                          {u.first_name} {u.last_name} {u.nickname ? `(${u.nickname})` : ''}
                                        </div>
                                        <div style={{ fontSize: '10px', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                                          <span>{u.position || u.role}</span>
                                          {renderBrandLockTag(systemConfig.agent_weights?.[u.id]?.allowed_brands, selectedConv.brand)}
                                        </div>
                                      </div>
                                    </div>
                                    {isSelected && <Check size={14} style={{ color: 'var(--blue)', flexShrink: 0 }} />}
                                  </div>
                                );
                              })}
                            </div>
                          </>
                        )}
                          </>
                          );
                        })()}
                      </div>

                      {/* Button: 🎲 สุ่มคนดูแล (Admin Only) */}
                      {currentUser?.role === 'admin' && (
                        <button
                          onClick={() => void handleRandomAssign()}
                          disabled={isAssigning}
                          style={{
                            padding: '6px 12px',
                            borderRadius: '8px',
                            fontSize: '0.78rem',
                            fontWeight: 600,
                            border: '1px solid var(--border)',
                            background: 'var(--surface-muted)',
                            color: 'var(--text-primary)',
                            cursor: isAssigning ? 'not-allowed' : 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '5px',
                            opacity: isAssigning ? 0.7 : 1,
                            transition: 'all 0.15s ease',
                          }}
                          title="สุ่มผู้ดูแลตามกลุ่มแอดมินที่ตั้งค่าไว้"
                        >
                          <Shuffle size={13} />
                          <span>{isAssigning ? 'กำลังสุ่ม...' : '🎲 สุ่มคนดูแล'}</span>
                        </button>
                      )}
                    </div>
                  );
                })()}

                {selectedConv.deal_status === 'won' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setQaModalConfig({ open: true, focus: 'outcome' })}
                      title="ดูประวัติปิดการขาย / บันทึกออเดอร์ซื้อซ้ำ"
                      style={{
                        padding: '5px 10px',
                        borderRadius: '8px',
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        border: '1px solid #A7F3D0',
                        background: '#ECFDF5',
                        color: '#047857',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '5px',
                        cursor: 'pointer',
                      }}
                    >
                      <Trophy size={13} />
                      <span>
                        ปิดการขายได้{selectedConv.deal_amount ? ` · ${formatCurrencyTHB(selectedConv.deal_amount)}` : ''}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setQaModalConfig({ open: true, focus: 'outcome' })}
                      title="บันทึกออเดอร์ซื้อซ้ำเพิ่มสำหรับลูกค้ารายนี้"
                      style={{
                        padding: '5px 9px',
                        borderRadius: '8px',
                        fontSize: '0.74rem',
                        fontWeight: 700,
                        border: '1px solid #99F6E4',
                        background: '#F0FDFA',
                        color: '#0F766E',
                        cursor: 'pointer',
                      }}
                    >
                      + ซื้อซ้ำ
                    </button>
                  </>
                )}

                {selectedConv.deal_status === 'lost' && (
                  <button
                    type="button"
                    onClick={() => setQaModalConfig({ open: true, focus: 'outcome' })}
                    title="คลิกเพื่อแก้ไขผลปิดเคส"
                    style={{
                      padding: '5px 10px',
                      borderRadius: '8px',
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      border: '1px solid var(--border)',
                      background: 'var(--surface-muted)',
                      color: 'var(--text-secondary)',
                      cursor: 'pointer',
                    }}
                  >
                    ปิดเคส · ไม่ซื้อ
                  </button>
                )}

                {currentUser?.role === 'admin' && (
                  <button
                    type="button"
                    onClick={() => setQaModalConfig({ open: true, focus: 'qa' })}
                    title="ประเมินคุณภาพการพูดคุย (QA) สำหรับแชทนี้"
                    style={{
                      padding: '6px 10px',
                      borderRadius: '8px',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      border: '1px solid var(--border)',
                      cursor: 'pointer',
                      background: 'var(--surface-muted)',
                      color: 'var(--text-primary)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                    }}
                  >
                    <Star size={13} />
                    <span>ให้คะแนน QA</span>
                  </button>
                )}

                <button
                  onClick={handleToggleStatus}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '8px',
                    fontSize: '0.8rem',
                    fontWeight: 600,
                    border: '1px solid var(--border)',
                    cursor: 'pointer',
                    background: selectedConv.status === 'resolved' ? '#DEF7EC' : 'var(--surface-muted)',
                    color: selectedConv.status === 'resolved' ? '#03543F' : 'var(--text-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  {selectedConv.status === 'resolved' ? (
                    <>
                      <RotateCcw size={14} />
                      <span>เปิดเคสใหม่</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 size={14} style={{ color: '#059669' }} />
                      <span>ปิดเคส / ปิดการขาย</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Internal Team Note Banner / Editor (ลูกค้าไม่เห็น) */}
            {(showNoteEditor || selectedConv.metadata?.internal_note) && (
              <div
                style={{
                  padding: '8px 16px',
                  background: '#FEFCE8',
                  borderBottom: '1px solid #FDE047',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                {showNoteEditor ? (
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <StickyNote size={14} style={{ color: '#A16207', flexShrink: 0 }} />
                    <input
                      type="text"
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSaveInternalNote(false);
                        if (e.key === 'Escape') setShowNoteEditor(false);
                      }}
                      placeholder="พิมพ์โน้ตภายในทีม (ลูกค้าไม่เห็น) เช่น รอส่งใบเสนอราคา..."
                      style={{
                        flex: 1,
                        minWidth: '200px',
                        padding: '6px 10px',
                        borderRadius: '8px',
                        border: '1px solid #FACC15',
                        background: '#FFFFFF',
                        fontSize: '0.8rem',
                        color: '#713F12',
                        outline: 'none',
                      }}
                    />
                    <button
                      type="button"
                      disabled={savingNote}
                      onClick={() => void handleSaveInternalNote(false)}
                      style={{
                        padding: '6px 12px',
                        borderRadius: '8px',
                        border: 'none',
                        background: '#CA8A04',
                        color: '#FFFFFF',
                        fontSize: '0.76rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {savingNote ? 'กำลังบันทึก...' : 'บันทึกโน้ต'}
                    </button>
                    {selectedConv.metadata?.internal_note && (
                      <button
                        type="button"
                        disabled={savingNote}
                        onClick={() => void handleSaveInternalNote(true)}
                        style={{
                          padding: '6px 10px',
                          borderRadius: '8px',
                          border: '1px solid #FCA5A5',
                          background: '#FEF2F2',
                          color: '#DC2626',
                          fontSize: '0.76rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        ลบโน้ต
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowNoteEditor(false)}
                      style={{
                        padding: '6px 10px',
                        borderRadius: '8px',
                        border: '1px solid #E2E8F0',
                        background: '#FFFFFF',
                        color: '#64748B',
                        fontSize: '0.76rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      ปิด
                    </button>
                  </div>
                ) : (
                  <div
                    onClick={() => handleOpenNoteEditor(selectedConv)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      cursor: 'pointer',
                      fontSize: '0.79rem',
                      color: '#854D0E',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                      <StickyNote size={14} style={{ color: '#CA8A04', flexShrink: 0 }} />
                      <span style={{ fontWeight: 700, flexShrink: 0 }}>โน้ตทีม:</span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {selectedConv.metadata?.internal_note}
                      </span>
                    </div>
                    <span style={{ fontSize: '0.7rem', color: '#A16207', flexShrink: 0 }}>
                      {selectedConv.metadata?.internal_note_by ? `โดย ${selectedConv.metadata.internal_note_by} · ` : ''}คลิกเพื่อแก้ไข
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Message Thread Area */}
            <div
              ref={messagesContainerRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
                shouldScrollToBottomRef.current = isNearBottom;
                if (el.scrollTop < 80 && hasMoreMessages && !loadingOlderMessages && !loadingMessages) {
                  void loadOlderMessages();
                }
              }}
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: '16px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                background: 'var(--page-bg)',
                minHeight: 0,
              }}
            >
              {!loadingMessages && hasMoreMessages && (
                <div style={{ display: 'flex', justifyContent: 'center', paddingBottom: '6px' }}>
                  <button
                    type="button"
                    onClick={() => void loadOlderMessages()}
                    disabled={loadingOlderMessages}
                    style={{
                      padding: '5px 12px',
                      borderRadius: '999px',
                      border: '1px solid var(--border)',
                      background: 'var(--surface)',
                      color: 'var(--text-secondary)',
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      cursor: loadingOlderMessages ? 'wait' : 'pointer',
                    }}
                  >
                    {loadingOlderMessages ? 'กำลังโหลดข้อความเก่า...' : '↑ โหลดข้อความเก่าเพิ่มเติม'}
                  </button>
                </div>
              )}
              {loadingMessages ? (
                <div style={{ textAlign: 'center', padding: '32px', color: 'var(--text-secondary)' }}>
                  กำลังโหลดข้อความ...
                </div>
              ) : messages.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '48px 0', color: 'var(--text-secondary)' }}>
                  <Clock size={28} style={{ margin: '0 auto 8px', opacity: 0.5 }} />
                  <p style={{ margin: 0, fontSize: '0.85rem' }}>ยังไม่มีข้อความในการสนทนานี้</p>
                </div>
              ) : (
                messages.map((msg) => {
                  const isAgent = msg.sender_type === 'agent' || msg.sender_type === 'bot';

                  let agentDisplayName = 'แอดมิน';
                  let agentAvatarUrl: string | null = null;
                  
                  if (isAgent) {
                    if (msg.sender_type === 'bot') {
                      agentDisplayName = 'AI Bot';
                    } else {
                      // 1. PRIMARY: Match by sender_id (UID) directly from users!
                      const effectiveSenderId = msg.sender_id || (msg.metadata && msg.metadata.sender_id);
                      let senderUser: User | undefined;

                      if (effectiveSenderId) {
                        senderUser = users.find((u) => u.id === effectiveSenderId || u.auth_id === effectiveSenderId);
                      }

                      if (senderUser) {
                        // Dynamically use live user details from UID (nickname / first name / avatar)
                        agentDisplayName = senderUser.nickname || senderUser.first_name || `${senderUser.first_name || ''} ${senderUser.last_name || ''}`.trim() || 'แอดมิน';
                        agentAvatarUrl = senderUser.avatar_url || null;
                        
                      } else {
                        // 2. FALLBACK for legacy messages without UID:
                        if (msg.sender_name && msg.sender_name.trim() !== '' && msg.sender_name !== 'แอดมิน') {
                          agentDisplayName = msg.sender_name;
                          senderUser = users.find(
                            (u) =>
                              (u.nickname && u.nickname === msg.sender_name) ||
                              u.first_name === msg.sender_name ||
                              `${u.first_name} ${u.last_name}`.trim() === msg.sender_name
                          );
                          if (senderUser) agentAvatarUrl = senderUser.avatar_url || null;
                        } else if (selectedConv.assigned_to) {
                          senderUser = users.find((u) => u.id === selectedConv.assigned_to);
                          if (senderUser) {
                            agentDisplayName = senderUser.nickname || senderUser.first_name || 'แอดมิน';
                            agentAvatarUrl = senderUser.avatar_url || null;
                          }
                        } else if (selectedConv.assigned_name) {
                          agentDisplayName = selectedConv.assigned_name;
                        }

                        if (msg.sender_avatar && !agentAvatarUrl) {
                          agentAvatarUrl = msg.sender_avatar;
                        }


                      }
                    }
                  }

                  return (
                    <div
                      key={msg.id}
                      style={{
                        display: 'flex',
                        justifyContent: isAgent ? 'flex-end' : 'flex-start',
                        alignItems: 'flex-end',
                        gap: '6px',
                        marginBottom: '8px',
                      }}
                    >
                      {/* Customer Avatar & Platform on the Left (for incoming messages) */}
                      {!isAgent && (
                        <div
                          title={`ลูกค้า: ${selectedConv.customer_name} (ช่องทาง: ${
                            selectedConv.platform === 'line' ? 'LINE OA' : selectedConv.platform === 'facebook' ? 'Facebook' : 'Instagram'
                          })`}
                          style={{
                            position: 'relative',
                            width: '28px',
                            height: '28px',
                            flexShrink: 0,
                            marginBottom: '16px',
                            cursor: 'pointer',
                          }}
                        >
                          {selectedConv.customer_avatar ? (
                            <img
                              src={selectedConv.customer_avatar}
                              alt={selectedConv.customer_name}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                (e.currentTarget as HTMLElement).style.display = 'none';
                              }}
                              style={{
                                width: '28px',
                                height: '28px',
                                borderRadius: '50%',
                                objectFit: 'cover',
                                border: '1.5px solid var(--border)',
                                boxShadow: '0 1px 3px rgba(0,0,0,0.1)',
                              }}
                            />
                          ) : (
                            <div
                              style={{
                                width: '28px',
                                height: '28px',
                                borderRadius: '50%',
                                background:
                                  selectedConv.platform === 'line'
                                    ? '#D1FAE5'
                                    : selectedConv.platform === 'facebook'
                                    ? '#DBEAFE'
                                    : '#FCE7F3',
                                color:
                                  selectedConv.platform === 'line'
                                    ? '#065F46'
                                    : selectedConv.platform === 'facebook'
                                    ? '#1E40AF'
                                    : '#9D174D',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontWeight: 800,
                                fontSize: '0.75rem',
                                border: '1.5px solid var(--border)',
                              }}
                            >
                              {(selectedConv.customer_name || 'C').charAt(0).toUpperCase()}
                            </div>
                          )}

                          {/* Platform Mini Badge on Avatar corner */}
                          <div
                            title={`ช่องทาง: ${
                              selectedConv.platform === 'line' ? 'LINE OA' : selectedConv.platform === 'facebook' ? 'Facebook' : 'Instagram'
                            }`}
                            style={{
                              position: 'absolute',
                              bottom: '-2px',
                              right: '-3px',
                              width: '14px',
                              height: '14px',
                              borderRadius: '50%',
                              background: '#fff',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              boxShadow: '0 1px 3px rgba(0,0,0,0.25)',
                            }}
                          >
                            {selectedConv.platform === 'line' && <LineIcon size={11} />}
                            {selectedConv.platform === 'facebook' && <FacebookIcon size={11} />}
                            {selectedConv.platform === 'instagram' && <InstagramIcon size={11} />}
                          </div>
                        </div>
                      )}

                      {/* Message Bubble Column */}
                      <div
                        style={{
                          maxWidth: '70%',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: isAgent ? 'flex-end' : 'flex-start',
                        }}
                      >
                        {/* Message Content (Sticker / Image / Text Bubble) */}
                        {msg.message_type === 'sticker' && msg.media_url ? (
                          <div style={{ padding: '4px' }}>
                            <img
                              src={msg.media_url}
                              alt="LINE Sticker"
                              style={{
                                width: '130px',
                                height: '130px',
                                objectFit: 'contain',
                                display: 'block',
                              }}
                              onError={(e) => {
                                (e.currentTarget as HTMLElement).style.display = 'none';
                              }}
                            />
                          </div>
                        ) : (msg.message_type === 'image' || msg.content?.startsWith('📷')) && msg.media_url ? (
                          <div style={{ padding: '4px' }}>
                            <div
                              onClick={() => setPreviewImage(msg.media_url || null)}
                              style={{ cursor: 'pointer', display: 'inline-block' }}
                              title="คลิกเพื่อดูรูปภาพขนาดใหญ่"
                            >
                              <img
                                src={msg.media_url}
                                alt="รูปภาพจากแชท"
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                onLoad={() => {
                                  if (shouldScrollToBottomRef.current) {
                                    scrollToBottom(false);
                                  }
                                }}
                                style={{
                                  maxWidth: '260px',
                                  maxHeight: '300px',
                                  borderRadius: '12px',
                                  border: '1px solid var(--border)',
                                  objectFit: 'cover',
                                  display: 'block',
                                  boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
                                  transition: 'transform 0.15s ease',
                                }}
                                onMouseEnter={(e) => (e.currentTarget.style.transform = 'scale(1.02)')}
                                onMouseLeave={(e) => (e.currentTarget.style.transform = 'scale(1)')}
                              />
                            </div>
                            {msg.content && msg.content !== '📷 [รูปภาพ]' && !msg.content.startsWith('📷') && (
                              <div
                                style={{
                                  marginTop: '6px',
                                  padding: '8px 12px',
                                  borderRadius: '10px',
                                  background: isAgent ? 'var(--blue)' : 'var(--surface)',
                                  color: isAgent ? '#ffffff' : 'var(--text-primary)',
                                  fontSize: '0.88rem',
                                  lineHeight: 1.4,
                                  border: isAgent ? 'none' : '1px solid var(--border)',
                                }}
                              >
                                {msg.content}
                              </div>
                            )}
                          </div>
                        ) : msg.message_type === 'file' && msg.media_url ? (
                          <div style={{ padding: '4px' }}>
                            <a
                              href={msg.media_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '8px',
                                padding: '10px 14px',
                                borderRadius: '12px',
                                background: isAgent ? 'var(--blue)' : 'var(--surface)',
                                color: isAgent ? '#fff' : 'var(--blue)',
                                border: isAgent ? 'none' : '1px solid var(--border)',
                                textDecoration: 'none',
                                fontSize: '0.88rem',
                                fontWeight: 500,
                              }}
                            >
                              <FileText size={18} />
                              <span>{msg.content || 'เปิดไฟล์แนบ'}</span>
                              <ExternalLink size={14} style={{ opacity: 0.7 }} />
                            </a>
                          </div>
                        ) : (
                          <div
                            style={{
                              padding: '10px 14px',
                              borderRadius: '14px',
                              borderBottomRightRadius: isAgent ? '3px' : '14px',
                              borderBottomLeftRadius: !isAgent ? '3px' : '14px',
                              background: isAgent ? 'var(--blue)' : 'var(--surface)',
                              color: isAgent ? '#ffffff' : 'var(--text-primary)',
                              fontSize: '0.88rem',
                              lineHeight: 1.45,
                              border: isAgent ? 'none' : '1px solid var(--border)',
                              boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
                              wordBreak: 'break-word',
                              whiteSpace: 'pre-wrap',
                            }}
                          >
                            {msg.content}
                          </div>
                        )}

                        {/* Timestamp & Platform Tag */}
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            marginTop: '2px',
                            fontSize: '0.65rem',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <span>
                            {new Date(msg.created_at).toLocaleTimeString('th-TH', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          {isAgent && (
                            <>
                              {msg.status === 'sending' && (() => {
                                const isStuck = Date.now() - new Date(msg.created_at).getTime() > 30000;
                                return (
                                  <span style={{ color: isStuck ? '#d97706' : '#9ca3af', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                                    {isStuck ? '· ค้างส่งนานเกินไป' : '· กำลังส่ง...'}
                                    {isStuck && (
                                      <button
                                        type="button"
                                        onClick={() => void handleRetryMessage(msg)}
                                        style={{
                                          background: 'none',
                                          border: 'none',
                                          padding: 0,
                                          color: '#2563eb',
                                          textDecoration: 'underline',
                                          cursor: 'pointer',
                                          fontSize: '0.65rem',
                                          fontWeight: 600,
                                        }}
                                      >
                                        ลองส่งใหม่
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => void handleCancelMessage(msg)}
                                      style={{
                                        background: 'none',
                                        border: 'none',
                                        padding: 0,
                                        color: '#ef4444',
                                        textDecoration: 'underline',
                                        cursor: 'pointer',
                                        fontSize: '0.65rem',
                                        fontWeight: 600,
                                      }}
                                    >
                                      ยกเลิกการส่ง
                                    </button>
                                  </span>
                                );
                              })()}
                              {msg.status === 'failed' && (
                                <span
                                  title={msg.metadata?.send_error || 'ส่งไม่สำเร็จ'}
                                  style={{ color: '#ef4444', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                                >
                                  · ส่งไม่สำเร็จ
                                  <button
                                    type="button"
                                    onClick={() => void handleRetryMessage(msg)}
                                    style={{
                                      background: 'none',
                                      border: 'none',
                                      padding: 0,
                                      color: '#2563eb',
                                      textDecoration: 'underline',
                                      cursor: 'pointer',
                                      fontSize: '0.65rem',
                                      fontWeight: 600,
                                    }}
                                  >
                                    ลองส่งใหม่
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleCancelMessage(msg)}
                                    style={{
                                      background: 'none',
                                      border: 'none',
                                      padding: 0,
                                      color: '#6b7280',
                                      textDecoration: 'underline',
                                      cursor: 'pointer',
                                      fontSize: '0.65rem',
                                      fontWeight: 600,
                                    }}
                                  >
                                    ยกเลิกการส่ง
                                  </button>
                                </span>
                              )}
                              {msg.status !== 'sending' && msg.status !== 'failed' && msg.metadata?.read_at && (
                                <span
                                  title={`ลูกค้าอ่านแล้วเมื่อ ${new Date(msg.metadata.read_at).toLocaleString('th-TH')}`}
                                  style={{ color: '#2563eb', fontWeight: 600 }}
                                >
                                  · ✓✓ อ่านแล้ว
                                </span>
                              )}
                              {msg.status === 'delivered' && !msg.metadata?.read_at && (
                                <span
                                  title={msg.metadata?.delivered_at ? `ส่งถึงลูกค้าเมื่อ ${new Date(msg.metadata.delivered_at).toLocaleString('th-TH')}` : 'ส่งถึงเครื่องลูกค้าแล้ว'}
                                  style={{ color: '#10b981', fontWeight: 600 }}
                                >
                                  · ✓✓ ส่งถึงลูกค้าแล้ว
                                </span>
                              )}
                              {msg.status === 'sent' && !msg.metadata?.read_at && (
                                <span
                                  title="เซิร์ฟเวอร์ปลายทางรับข้อความแล้ว"
                                  style={{ color: '#6b7280' }}
                                >
                                  · ✓ ส่งแล้ว
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      </div>

                      {/* Outgoing Agent Avatar (ต่อหลังกล่องข้อความ พร้อม hover แสดงชื่อผู้ตอบ) */}
                      {isAgent && (
                        <div
                          title={agentDisplayName}
                          style={{
                            width: '26px',
                            height: '26px',
                            borderRadius: '50%',
                            flexShrink: 0,
                            marginBottom: '16px',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          {agentAvatarUrl ? (
                            <img
                              src={avatarUrl(agentAvatarUrl) || ''}
                              alt={agentDisplayName}
                              title={agentDisplayName}
                              onError={(e) => {
                                (e.currentTarget as HTMLElement).style.display = 'none';
                              }}
                              style={{
                                width: '26px',
                                height: '26px',
                                borderRadius: '50%',
                                objectFit: 'cover',
                                border: '1.5px solid #fff',
                                boxShadow: '0 1px 3px rgba(0,0,0,0.15)',
                              }}
                            />
                          ) : (
                            <div
                              title={agentDisplayName}
                              style={{
                                width: '26px',
                                height: '26px',
                                borderRadius: '50%',
                                background: 'linear-gradient(135deg, #3B82F6 0%, #1D4ED8 100%)',
                                color: '#fff',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontWeight: 800,
                                fontSize: '0.72rem',
                                boxShadow: '0 1px 3px rgba(59, 130, 246, 0.35)',
                                border: '1.5px solid #fff',
                              }}
                            >
                              {msg.sender_type === 'bot' ? '🤖' : (agentDisplayName || 'A').charAt(0).toUpperCase()}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Pre-send warning for Facebook comment-initiated conversations (#551) */}
            {selectedConv?.platform === 'facebook' &&
              messages.some((m) =>
                typeof m.content === 'string' &&
                (m.content.includes('Facebook สร้างแชทนี้ขึ้นเนื่องจาก') || m.content.includes('แสดงความคิดเห็นต่อโพสต์'))
              ) &&
              !messages.some(
                (m) =>
                  (m.sender_type === 'agent' || m.sender_type === 'bot') &&
                  (m.status === 'sent' || m.status === 'delivered')
              ) && (
                <div
                  style={{
                    padding: '8px 16px',
                    background: '#FFFBEB',
                    borderTop: '1px solid #FDE68A',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.78rem', color: '#92400E', fontWeight: 600 }}>
                    <AlertCircle size={15} style={{ color: '#D97706', flexShrink: 0 }} />
                    <span>ลูกค้าทักมาจากคอมเมนต์ใต้โพสต์ — กฎของ Facebook ต้องกดทักครั้งแรกใน Meta Business Suite ก่อนครับ</span>
                  </div>
                  <a
                    href="https://business.facebook.com/latest/inbox/all"
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '4px 10px',
                      borderRadius: '8px',
                      background: '#D97706',
                      color: '#fff',
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      textDecoration: 'none',
                      flexShrink: 0,
                    }}
                  >
                    <ExternalLink size={12} />
                    <span>เปิด Meta Business</span>
                  </a>
                </div>
              )}

            {/* Single Compact Bar: Quick Replies + Expanded Lead Stage & Customer Type Tags */}
            {(() => {
              const selectedLeadTag = selectedConv?.metadata?.lead_tag as string | null | undefined;
              const selectedCustomerType = selectedConv?.metadata?.customer_type_tag as string | null | undefined;
              const prediction = predictCustomerTypeFromMessages(messages);

              return (
                <div
                  style={{
                    padding: '6px 16px',
                    borderTop: '1px solid var(--border)',
                    background: 'var(--surface)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    flexWrap: 'wrap',
                  }}
                >
                  <span title="คำตอบด่วน" style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
                    <Sparkles size={13} style={{ color: '#F59E0B' }} />
                  </span>
                  {getBrandTags(systemConfig, selectedConv?.brand).quickReplies.map((reply, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setInputMessage(reply)}
                      title={reply}
                      style={{
                        padding: '3px 10px',
                        borderRadius: '14px',
                        fontSize: '0.72rem',
                        background: 'var(--surface-muted)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      {reply.slice(0, 20)}...
                    </button>
                  ))}

                  <span style={{ width: '1px', height: '16px', background: 'var(--border)', margin: '0 2px', flexShrink: 0 }} />

                  {/* Lead Stage (Expanded, per-brand customizable) */}
                  {getBrandTags(systemConfig, selectedConv?.brand).leadTags.map((tag) => {
                    const active = selectedLeadTag === tag.label;
                    return (
                      <button
                        key={tag.label}
                        type="button"
                        onClick={() => void handleToggleConversationTag('lead_tag', tag.label)}
                        title={tag.desc}
                        style={{
                          padding: '2px 10px',
                          borderRadius: '14px',
                          fontSize: '0.72rem',
                          fontWeight: active ? 700 : 600,
                          background: active ? tag.color : `${tag.color}12`,
                          border: `1px solid ${active ? tag.color : `${tag.color}40`}`,
                          color: active ? '#fff' : tag.color,
                          cursor: 'pointer',
                          transition: 'all 0.15s ease',
                          flexShrink: 0,
                        }}
                      >
                        {tag.label}
                      </button>
                    );
                  })}

                  <span style={{ width: '1px', height: '16px', background: 'var(--border)', margin: '0 2px', flexShrink: 0 }} />

                  {/* Customer Type (Expanded, per-brand customizable) */}
                  {getBrandTags(systemConfig, selectedConv?.brand).customerTypeTags.map((typeObj) => {
                    const typeLabel = typeObj.label;
                    const active = selectedCustomerType === typeLabel;
                    const isSuggested = prediction?.predicted === typeLabel && !selectedCustomerType;
                    const typeColor = typeObj.color || '#475569';
                    return (
                      <button
                        key={typeLabel}
                        type="button"
                        onClick={() => void handleToggleConversationTag('customer_type_tag', typeLabel)}
                        title={
                          isSuggested && prediction
                            ? `AI แนะนำจากบทสนทนา (${prediction.reasons.join(', ')}) — คลิกเพื่อเลือก`
                            : undefined
                        }
                        style={{
                          padding: '2px 10px',
                          borderRadius: '14px',
                          fontSize: '0.72rem',
                          fontWeight: active ? 700 : 600,
                          background: active ? typeColor : `${typeColor}12`,
                          border: `1px ${isSuggested ? 'dashed' : 'solid'} ${
                            active ? typeColor : isSuggested ? typeColor : `${typeColor}40`
                          }`,
                          color: active ? '#fff' : typeColor,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          transition: 'all 0.15s ease',
                          flexShrink: 0,
                        }}
                      >
                        {isSuggested && <Sparkles size={11} style={{ color: typeColor }} />}
                        <span>{typeLabel}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })()}

            {/* Bottom Input Area or Locked Notice based on Reply Policy */}
            {(() => {
              const canReply = (() => {
                if (!selectedConv) return false;
                if (isAdminForBrand(selectedConv.brand)) return true;

                const isAssignedExplicitly = isConversationMine(selectedConv);
                if (
                  myAllowedBrands &&
                  myAllowedBrands.length > 0 &&
                  !isAssignedExplicitly &&
                  !isBrandAllowed(myAllowedBrands, selectedConv.brand)
                ) {
                  return false;
                }

                const convBrandCfg = getBrandChatConfig(systemConfig, selectedConv.brand);
                if (convBrandCfg.reply_policy === 'everyone') return true;
                if (isAssignedExplicitly) return true;
                if (!selectedConv.assigned_to && !selectedConv.metadata?.assigned_group_id) return true;

                return false;
              })();

              if (!canReply) {
                return (
                  <div
                    style={{
                      padding: '14px 18px',
                      borderTop: '1px solid var(--border)',
                      background: 'var(--surface-muted)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>
                      <Lock size={16} style={{ color: '#F59E0B', flexShrink: 0 }} />
                      <span>
                        🔒 แชทนี้อยู่ในความดูแลของ <b>{resolveConvGroupName(selectedConv) || selectedConv.assigned_name || 'เซลล์ท่านอื่น'}</b> (ระบบล็อกเฉพาะผู้ดูแลพิมพ์ตอบ)
                      </span>
                    </div>
                    <button
                      onClick={() => void handleManualAssign(currentUser)}
                      style={{
                        padding: '6px 14px',
                        borderRadius: '8px',
                        border: 'none',
                        background: 'var(--blue)',
                        color: '#fff',
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      ✋ ขอรับเคสนี้เป็นคนดูแล
                    </button>
                  </div>
                );
              }

              return (
            <div
              style={{
                padding: '10px 16px 12px',
                borderTop: '1px solid var(--border)',
                background: 'var(--surface)',
              }}
            >
              <input
                ref={chatFileInputRef}
                type="file"
                multiple
                accept="image/*,.pdf,.doc,.docx,.xls,.xlsx"
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    queueChatFiles(e.target.files);
                  }
                  e.target.value = '';
                }}
              />
              {pendingAttachments.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    flexWrap: 'wrap',
                    marginBottom: '8px',
                    padding: '6px 8px',
                    borderRadius: '10px',
                    background: 'var(--surface-muted)',
                    border: '1px solid var(--border)',
                  }}
                >
                  {pendingAttachments.map((att) => (
                    <div
                      key={att.id}
                      style={{
                        position: 'relative',
                        display: 'inline-flex',
                        alignItems: 'center',
                        borderRadius: '8px',
                        overflow: 'visible',
                      }}
                    >
                      {att.isImage && att.previewUrl ? (
                        <img
                          src={att.previewUrl}
                          alt={att.file.name}
                          style={{
                            width: '54px',
                            height: '54px',
                            objectFit: 'cover',
                            borderRadius: '8px',
                            border: '1px solid var(--border)',
                            display: 'block',
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            padding: '6px 10px',
                            borderRadius: '8px',
                            background: 'var(--surface)',
                            border: '1px solid var(--border)',
                            fontSize: '0.76rem',
                            color: 'var(--text-primary)',
                            maxWidth: '150px',
                          }}
                        >
                          <FileText size={14} style={{ flexShrink: 0, color: 'var(--blue)' }} />
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {att.file.name}
                          </span>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => removePendingAttachment(att.id)}
                        title="ลบไฟล์นี้"
                        style={{
                          position: 'absolute',
                          top: '-6px',
                          right: '-6px',
                          width: '18px',
                          height: '18px',
                          borderRadius: '50%',
                          border: 'none',
                          background: '#ef4444',
                          color: '#ffffff',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          padding: 0,
                          boxShadow: '0 1px 3px rgba(0,0,0,0.25)',
                        }}
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                  <span style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginLeft: 'auto' }}>
                    เลือกแล้ว {pendingAttachments.length} รายการ (กด ส่ง เพื่อส่ง)
                  </span>
                </div>
              )}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '5px 6px 5px 8px',
                  borderRadius: '14px',
                  border: '1px solid var(--border)',
                  background: 'var(--surface-muted)',
                }}
              >
                <button
                  type="button"
                  onClick={() => chatFileInputRef.current?.click()}
                  disabled={uploadingMedia || sending}
                  title="เลือกรูปภาพหรือไฟล์ (เลือกได้หลายรูป · หรือ Ctrl+V วางรูป)"
                  style={{
                    height: '36px',
                    width: '36px',
                    flexShrink: 0,
                    borderRadius: '10px',
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--text-secondary)',
                    cursor: uploadingMedia || sending ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    transition: 'background 0.15s ease, color 0.15s ease',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = 'rgba(0,0,0,0.05)';
                    e.currentTarget.style.color = 'var(--blue)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = 'transparent';
                    e.currentTarget.style.color = 'var(--text-secondary)';
                  }}
                >
                  {uploadingMedia ? (
                    <Loader2 size={18} className="animate-spin" />
                  ) : (
                    <ImageIcon size={18} />
                  )}
                </button>
                <textarea
                  value={inputMessage}
                  onChange={(e) => setInputMessage(e.target.value)}
                  onPaste={(e) => {
                    const items = e.clipboardData?.items;
                    if (!items) return;
                    const pasted: File[] = [];
                    for (let i = 0; i < items.length; i++) {
                      const item = items[i];
                      if (item.kind === 'file') {
                        const pastedFile = item.getAsFile();
                        if (pastedFile) pasted.push(pastedFile);
                      }
                    }
                    if (pasted.length > 0) {
                      e.preventDefault();
                      queueChatFiles(pasted);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendMessage();
                    }
                  }}
                  placeholder="พิมพ์ข้อความตอบกลับ... (Enter ส่ง · ลากวาง หรือ Ctrl+V วางรูป)"
                  rows={1}
                  style={{
                    flex: 1,
                    padding: '7px 4px',
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--text-primary)',
                    fontSize: '0.88rem',
                    lineHeight: 1.4,
                    maxHeight: '96px',
                    resize: 'none',
                    outline: 'none',
                  }}
                />
                <button
                  onClick={() => void handleSendMessage()}
                  disabled={(!inputMessage.trim() && pendingAttachments.length === 0) || sending || uploadingMedia}
                  style={{
                    height: '36px',
                    padding: '0 14px',
                    flexShrink: 0,
                    borderRadius: '10px',
                    border: 'none',
                    background:
                      (inputMessage.trim() || pendingAttachments.length > 0) && !sending && !uploadingMedia
                        ? 'var(--blue)'
                        : 'var(--border-strong)',
                    color: '#ffffff',
                    fontWeight: 600,
                    cursor:
                      (inputMessage.trim() || pendingAttachments.length > 0) && !sending && !uploadingMedia
                        ? 'pointer'
                        : 'not-allowed',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '5px',
                    fontSize: '0.84rem',
                    transition: 'background 0.15s ease',
                  }}
                >
                  <Send size={14} />
                  <span>{uploadingMedia ? 'กำลังส่ง...' : 'ส่ง'}</span>
                </button>
              </div>
            </div>
              );
            })()}
          </div>
        ) : (
          /* Empty state when no conversation is selected */
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '32px',
              color: 'var(--text-secondary)',
              background: 'var(--surface)',
            }}
          >
            <div
              style={{
                width: '64px',
                height: '64px',
                borderRadius: '50%',
                background: 'var(--surface-muted)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: '12px',
              }}
            >
              <MessageSquare size={32} style={{ opacity: 0.5 }} />
            </div>
            <h3 style={{ margin: '0 0 6px', fontSize: '1.1rem', color: 'var(--text-primary)' }}>
              เลือกลูกค้าทางด้านซ้ายเพื่อเริ่มคุย
            </h3>
            <p style={{ margin: 0, fontSize: '0.85rem', maxWidth: '340px', textAlign: 'center' }}>
              ข้อความจากลูกค้าทั้ง Facebook Page และ LINE OA จะถูกรวมไว้ที่นี่ แอดมินสามารถพิมพ์ตอบกลับได้ทันที
            </p>
          </div>
        )}
      </div>

      {/* ================= MODAL: CHANNELS MANAGEMENT (Multi-Brand LINE OA) ================= */}
      {showChannelsModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.65)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '16px',
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '680px',
              maxHeight: '90vh',
              background: 'var(--surface)',
              borderRadius: '16px',
              border: '1px solid var(--border)',
              boxShadow: '0 20px 40px rgba(0,0,0,0.35)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            {/* Modal Header */}
            <div
              style={{
                padding: '18px 24px',
                borderBottom: '1px solid var(--border)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                background: 'var(--surface-muted)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div
                  style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: '10px',
                    background: '#10B981',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#fff',
                  }}
                >
                  <Radio size={20} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', color: 'var(--text-primary)' }}>
                    จัดการเชื่อมต่อ LINE Official Account
                  </h3>
                  <p style={{ margin: '2px 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    เพิ่มกี่สิบ LINE ก็ได้ เชื่อมตรงเข้าระบบทันที
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowChannelsModal(false)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  color: 'var(--text-secondary)',
                  padding: '4px',
                }}
              >
                <X size={20} />
              </button>
            </div>

            {/* Modal Body */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
              {/* Existing Channels List */}
              <div>
                <h4 style={{ margin: '0 0 10px', fontSize: '0.9rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span>LINE OA ที่เชื่อมต่ออยู่ ({channels.length} ช่องทาง)</span>
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {channels.map((ch) => {
                    const webhookUrl = `https://admin.wallcraftthailand.com/api/webhooks/line?brand=${ch.brand_slug}`;
                    const isCopied = copiedSlug === ch.brand_slug;
                    return (
                      <div
                        key={ch.id}
                        style={{
                          background: 'var(--surface-muted)',
                          border: '1px solid var(--border)',
                          borderRadius: '10px',
                          padding: '14px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                            {ch.brand_logo ? (
                              <img
                                src={ch.brand_logo}
                                alt={ch.brand_name}
                                style={{
                                  width: '32px',
                                  height: '32px',
                                  borderRadius: '50%',
                                  objectFit: 'cover',
                                  border: '2px solid rgba(16, 185, 129, 0.4)',
                                  boxShadow: '0 2px 6px rgba(0,0,0,0.15)',
                                }}
                              />
                            ) : (
                              <span
                                style={{
                                  width: '10px',
                                  height: '10px',
                                  borderRadius: '50%',
                                  background: '#10B981',
                                }}
                              />
                            )}
                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <strong style={{ fontSize: '0.95rem', color: 'var(--text-primary)' }}>
                                  {ch.brand_name}
                                </strong>
                                <span
                                  style={{
                                    fontSize: '0.72rem',
                                    padding: '2px 8px',
                                    borderRadius: '12px',
                                    background: 'var(--border)',
                                    color: 'var(--text-secondary)',
                                    fontFamily: 'monospace',
                                  }}
                                >
                                  slug: {ch.brand_slug}
                                </span>
                                {ch.channel_id && (
                                  <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                                    ID: {ch.channel_id}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Webhook Copy Box */}
                        <div>
                          <label style={{ display: 'block', fontSize: '0.72rem', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                            ลิงก์ Webhook สำหรับนำไปใส่ใน LINE Developers:
                          </label>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <input
                              type="text"
                              readOnly
                              value={webhookUrl}
                              style={{
                                flex: 1,
                                padding: '6px 10px',
                                fontSize: '0.75rem',
                                fontFamily: 'monospace',
                                borderRadius: '6px',
                                border: '1px solid var(--border)',
                                background: 'var(--surface)',
                                color: 'var(--text-primary)',
                                outline: 'none',
                              }}
                            />
                            <button
                              onClick={() => handleCopyWebhook(ch.brand_slug)}
                              style={{
                                padding: '6px 12px',
                                borderRadius: '6px',
                                border: 'none',
                                background: isCopied ? '#10B981' : 'var(--blue)',
                                color: '#fff',
                                cursor: 'pointer',
                                fontSize: '0.75rem',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                                fontWeight: 600,
                                transition: 'all 0.15s ease',
                              }}
                            >
                              {isCopied ? <Check size={14} /> : <Copy size={14} />}
                              <span>{isCopied ? 'คัดลอกแล้ว!' : 'คัดลอก'}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Add New Channel Section */}
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: '16px' }}>
                <h4 style={{ margin: '0 0 12px', fontSize: '0.9rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Plus size={16} color="var(--blue)" />
                  <span>เพิ่ม LINE Official Account ใหม่ (+ ต่ออีกกี่แบรนด์ก็ได้)</span>
                </h4>

                {channelError && (
                  <div
                    style={{
                      padding: '10px 14px',
                      background: 'rgba(239, 68, 68, 0.15)',
                      border: '1px solid rgba(239, 68, 68, 0.3)',
                      color: '#EF4444',
                      borderRadius: '8px',
                      fontSize: '0.8rem',
                      marginBottom: '12px',
                    }}
                  >
                    ⚠️ {channelError}
                  </div>
                )}

                <form onSubmit={handleAddChannel} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '130px 1fr 1fr', gap: '10px' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, marginBottom: '4px', color: 'var(--text-primary)' }}>
                        แพลตฟอร์ม:
                      </label>
                      <select
                        value={newChannelPlatform}
                        onChange={(e) => setNewChannelPlatform(e.target.value as any)}
                        style={{
                          width: '100%',
                          padding: '8px 6px',
                          borderRadius: '6px',
                          border: '1px solid var(--border)',
                          background: 'var(--surface-muted)',
                          color: 'var(--text-primary)',
                          fontSize: '0.82rem',
                          outline: 'none',
                        }}
                      >
                        <option value="line">🟢 LINE OA</option>
                        <option value="facebook">🔵 Facebook</option>
                        <option value="instagram">🟣 Instagram</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, marginBottom: '4px', color: 'var(--text-primary)' }}>
                        ชื่อแบรนด์ / ร้านค้า: *
                      </label>
                      <input
                        type="text"
                        placeholder="เช่น Woodden Official"
                        value={newBrandName}
                        onChange={(e) => setNewBrandName(e.target.value)}
                        required
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          borderRadius: '6px',
                          border: '1px solid var(--border)',
                          background: 'var(--surface-muted)',
                          color: 'var(--text-primary)',
                          fontSize: '0.82rem',
                          outline: 'none',
                        }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, marginBottom: '4px', color: 'var(--text-primary)' }}>
                        รหัสแบรนด์ (Slug อังกฤษ): *
                      </label>
                      <input
                        type="text"
                        placeholder="เช่น woodden"
                        value={newBrandSlug}
                        onChange={(e) => setNewBrandSlug(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
                        required
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          borderRadius: '6px',
                          border: '1px solid var(--border)',
                          background: 'var(--surface-muted)',
                          color: 'var(--text-primary)',
                          fontSize: '0.82rem',
                          outline: 'none',
                          fontFamily: 'monospace',
                        }}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, marginBottom: '4px', color: 'var(--text-primary)' }}>
                      Channel ID (ตัวเลขจาก LINE Developers):
                    </label>
                    <input
                      type="text"
                      placeholder="เช่น 201240xxxx"
                      value={newChannelId}
                      onChange={(e) => setNewChannelId(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: '6px',
                        border: '1px solid var(--border)',
                        background: 'var(--surface-muted)',
                        color: 'var(--text-primary)',
                        fontSize: '0.82rem',
                        outline: 'none',
                      }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, marginBottom: '4px', color: 'var(--text-primary)' }}>
                      ลิงก์รูปโลโก้แบรนด์ (Logo URL - ไม่บังคับ):
                    </label>
                    <input
                      type="url"
                      placeholder="https://... วางลิงก์รูปภาพโลโก้แบรนด์"
                      value={newBrandLogo}
                      onChange={(e) => setNewBrandLogo(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: '6px',
                        border: '1px solid var(--border)',
                        background: 'var(--surface-muted)',
                        color: 'var(--text-primary)',
                        fontSize: '0.82rem',
                        outline: 'none',
                      }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, marginBottom: '4px', color: 'var(--text-primary)' }}>
                      Channel Access Token (Long-lived จาก LINE Developers): *
                    </label>
                    <textarea
                      rows={2}
                      placeholder="วาง Channel access token ยาวๆ ตรงนี้..."
                      value={newChannelToken}
                      onChange={(e) => setNewChannelToken(e.target.value)}
                      required
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: '6px',
                        border: '1px solid var(--border)',
                        background: 'var(--surface-muted)',
                        color: 'var(--text-primary)',
                        fontSize: '0.78rem',
                        outline: 'none',
                        fontFamily: 'monospace',
                        resize: 'none',
                      }}
                    />
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
                    <button
                      type="submit"
                      disabled={channelSaving}
                      style={{
                        padding: '9px 18px',
                        borderRadius: '8px',
                        border: 'none',
                        background: '#10B981',
                        color: '#fff',
                        cursor: channelSaving ? 'not-allowed' : 'pointer',
                        fontWeight: 600,
                        fontSize: '0.85rem',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        opacity: channelSaving ? 0.7 : 1,
                      }}
                    >
                      <Plus size={16} />
                      <span>{channelSaving ? 'กำลังบันทึก...' : 'บันทึกและเชื่อมต่อ LINE นี้'}</span>
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= MODAL: มอบหมาย / เพิ่มคนดูแลลูกค้า (รองรับหลายคน) ================= */}
      {assignModalConv && (() => {
        const modalAgents = getConversationAgents(assignModalConv, users);
        const modalAgentIds = new Set(modalAgents.map((a) => a.id));
        const isMeAssigned = currentUser ? modalAgentIds.has(currentUser.id) : false;

        return (
          <div
            style={{
              position: 'fixed',
              inset: 0,
              backgroundColor: 'rgba(15, 23, 42, 0.55)',
              backdropFilter: 'blur(3px)',
              zIndex: 9999,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '16px',
            }}
            onClick={() => {
              setAssignModalConv(null);
              setAssignSearch('');
            }}
          >
            <div
              style={{
                background: 'var(--surface, #ffffff)',
                color: 'var(--text-primary, #0f172a)',
                borderRadius: '16px',
                width: '100%',
                maxWidth: '480px',
                maxHeight: '88vh',
                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
                border: '1px solid var(--border, #E2E8F0)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header */}
              <div
                style={{
                  padding: '14px 18px',
                  borderBottom: '1px solid var(--border, #E2E8F0)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  background: 'var(--surface, #ffffff)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '50%',
                      background: '#E2E8F0',
                      color: '#334155',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 700,
                      fontSize: '0.9rem',
                      overflow: 'hidden',
                      flexShrink: 0,
                    }}
                  >
                    {assignModalConv.customer_avatar ? (
                      <img
                        src={assignModalConv.customer_avatar}
                        alt=""
                        referrerPolicy="no-referrer"
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      />
                    ) : (
                      assignModalConv.customer_name.charAt(0).toUpperCase() || 'C'
                    )}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <h3 style={{ margin: 0, fontSize: '0.92rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {assignModalConv.customer_name}
                      </h3>
                      {(() => {
                        const bInfo = getBrandDisplay(assignModalConv.brand, channels);
                        return (
                          <span
                            style={{
                              fontSize: '0.65rem',
                              fontWeight: 700,
                              color: '#475569',
                              padding: '1px 6px',
                              borderRadius: '4px',
                              background: '#F1F5F9',
                              border: '1px solid #E2E8F0',
                              flexShrink: 0,
                            }}
                          >
                            {bInfo.shortLabel}
                          </span>
                        );
                      })()}
                    </div>
                    <p style={{ margin: 0, fontSize: '0.73rem', color: 'var(--text-secondary, #64748B)' }}>
                      ผู้ดูแลลูกค้า
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAssignModalConv(null);
                    setAssignSearch('');
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#94A3B8',
                    cursor: 'pointer',
                    padding: '5px',
                    borderRadius: '8px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <X size={17} />
                </button>
              </div>

              {/* Current Caretakers Pills Section */}
              <div
                style={{
                  padding: '10px 18px',
                  background: '#F8FAFC',
                  borderBottom: '1px solid var(--border, #E2E8F0)',
                }}
              >
                {modalAgents.length > 0 ? (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                      <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#334155' }}>
                        ผู้ดูแล ({modalAgents.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleClearAllAgents(assignModalConv)}
                        disabled={isAssigning}
                        style={{
                          padding: '2px 6px',
                          borderRadius: '5px',
                          fontSize: '0.7rem',
                          fontWeight: 600,
                          background: 'transparent',
                          color: '#64748B',
                          border: '1px solid #E2E8F0',
                          cursor: isAssigning ? 'not-allowed' : 'pointer',
                        }}
                        title="นำคนดูแลทั้งหมดออก"
                      >
                        ล้างทั้งหมด
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {modalAgents.map((ag) => (
                        <span
                          key={ag.id}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            padding: '2px 8px',
                            borderRadius: '999px',
                            background: '#FFFFFF',
                            color: '#0F172A',
                            fontSize: '0.74rem',
                            fontWeight: 600,
                            border: '1px solid #CBD5E1',
                          }}
                        >
                          {ag.avatar_url ? (
                            <img src={avatarUrl(ag.avatar_url)!} alt="" style={{ width: '14px', height: '14px', borderRadius: '50%', objectFit: 'cover' }} />
                          ) : (
                            <span style={{ fontSize: '10px', color: '#64748B' }}>•</span>
                          )}
                          <span>{ag.nickname || ag.first_name}</span>
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              await handleToggleAgent(assignModalConv, ag.id);
                            }}
                            disabled={isAssigning}
                            style={{
                              background: 'none',
                              border: 'none',
                              cursor: 'pointer',
                              padding: '1px',
                              color: '#94A3B8',
                              display: 'flex',
                              alignItems: 'center',
                              borderRadius: '50%',
                            }}
                            title="นำออก"
                          >
                            <X size={12} />
                          </button>
                        </span>
                      ))}
                    </div>
                  </>
                ) : (
                  <div style={{ fontSize: '0.76rem', color: '#64748B', fontWeight: 500 }}>
                    ยังไม่มีผู้ดูแล (เลือกเพิ่มด้านล่าง)
                  </div>
                )}
              </div>

              {(modalAgents.length > 1 || Boolean(resolveConvGroupName(assignModalConv))) && (
                <div
                  style={{
                    padding: '8px 18px',
                    background: '#FFFFFF',
                    borderBottom: '1px solid var(--border, #E2E8F0)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <span style={{ fontSize: '0.73rem', fontWeight: 600, color: '#64748B', whiteSpace: 'nowrap' }}>
                    ชื่อกลุ่ม
                  </span>
                  <input
                    type="text"
                    value={assignGroupNameInput}
                    onChange={(e) => setAssignGroupNameInput(e.target.value)}
                    placeholder="ตั้งชื่อกลุ่ม..."
                    style={{
                      flex: 1,
                      minWidth: 0,
                      padding: '5px 9px',
                      borderRadius: '7px',
                      border: '1px solid #CBD5E1',
                      fontSize: '0.76rem',
                      background: '#F8FAFC',
                      color: '#0F172A',
                      outline: 'none',
                    }}
                  />
                  <button
                    type="button"
                    disabled={isAssigning || !assignGroupNameInput.trim()}
                    onClick={() => void handleSaveInlineGroupName(assignModalConv, assignGroupNameInput)}
                    style={{
                      padding: '5px 11px',
                      borderRadius: '7px',
                      border: 'none',
                      background: assignGroupNameInput.trim() ? '#0F172A' : '#CBD5E1',
                      color: '#fff',
                      fontSize: '0.73rem',
                      fontWeight: 700,
                      cursor: isAssigning || !assignGroupNameInput.trim() ? 'not-allowed' : 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    บันทึก
                  </button>
                </div>
              )}

              {/* Quick Action Shortcuts */}
              <div style={{ padding: '10px 18px 6px', display: 'flex', gap: '8px' }}>
                {currentUser && (
                  <button
                    type="button"
                    onClick={async () => {
                      await handleToggleAgent(assignModalConv, currentUser.id);
                    }}
                    disabled={isAssigning}
                    style={{
                      flex: 1,
                      padding: '7px 10px',
                      borderRadius: '8px',
                      fontSize: '0.76rem',
                      fontWeight: 600,
                      border: isMeAssigned ? '1px solid #0F172A' : '1px solid #E2E8F0',
                      background: isMeAssigned ? '#0F172A' : '#FFFFFF',
                      color: isMeAssigned ? '#FFFFFF' : '#334155',
                      cursor: isAssigning ? 'not-allowed' : 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '5px',
                    }}
                  >
                    <UserCheck size={13} />
                    <span>{isMeAssigned ? 'ฉันดูแลอยู่' : '+ ฉันดูแล'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={async () => {
                    const authorized = users.filter((u) => hasChatAccess(u, accessUsers, routingGroups));
                    const remaining = authorized.filter((u) => !modalAgentIds.has(u.id));
                    if (remaining.length === 0) {
                      alert('ทีมงานที่ได้รับอนุญาตทุกคนกำลังดูแลลูกค้ารายนี้อยู่แล้วครับ');
                      return;
                    }
                    const pick = remaining[Math.floor(Math.random() * remaining.length)];
                    await handleToggleAgent(assignModalConv, pick.id);
                  }}
                  disabled={isAssigning}
                  style={{
                    flex: 1,
                    padding: '7px 10px',
                    borderRadius: '8px',
                    fontSize: '0.76rem',
                    fontWeight: 600,
                    border: '1px solid #E2E8F0',
                    background: '#FFFFFF',
                    color: '#334155',
                    cursor: isAssigning ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '5px',
                  }}
                >
                  <Shuffle size={13} />
                  <span>{isAssigning ? 'กำลังสุ่ม...' : 'สุ่มเพิ่ม 1 คน'}</span>
                </button>
              </div>

              {/* Saved Chat Care Groups Quick Assign */}
              {careGroups.filter((g) => g.agent_ids.length > 0).length > 0 && (
                <div style={{ padding: '4px 18px 4px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.71rem', fontWeight: 600, color: '#64748B', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <Users size={11} />
                    <span>กลุ่ม:</span>
                  </span>
                  {careGroups
                    .filter((g) => g.agent_ids.length > 0)
                    .map((grp) => {
                      const isGrpAssigned = assignModalConv.metadata?.assigned_group_id === grp.id;
                      return (
                        <button
                          key={grp.id}
                          type="button"
                          onClick={async () => {
                            await handleAssignConversationCareGroup(assignModalConv, grp);
                          }}
                          disabled={isAssigning}
                          style={{
                            padding: '2px 8px',
                            borderRadius: '999px',
                            fontSize: '0.72rem',
                            fontWeight: 600,
                            cursor: isAssigning ? 'not-allowed' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            background: isGrpAssigned ? '#0F172A' : '#F8FAFC',
                            color: isGrpAssigned ? '#ffffff' : '#334155',
                            border: isGrpAssigned ? '1px solid #0F172A' : '1px solid #E2E8F0',
                          }}
                        >
                          <span>{grp.name} ({grp.agent_ids.length})</span>
                          {isGrpAssigned && <Check size={11} />}
                        </button>
                      );
                    })}
                </div>
              )}

              {/* Active Routing Groups Section (if available) */}
              {routingGroups.filter((g) => g.is_active && g.agent_ids.length > 0).length > 0 && (
                <div style={{ padding: '2px 18px 4px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.71rem', fontWeight: 600, color: '#64748B', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <Users size={11} />
                    <span>ทีมแบรนด์:</span>
                  </span>
                  {routingGroups
                    .filter((g) => g.is_active && g.agent_ids.length > 0)
                    .map((grp) => {
                      const isAllGroupMembersAssigned = grp.agent_ids.every((id) => modalAgentIds.has(id));
                      return (
                        <button
                          key={grp.id}
                          type="button"
                          onClick={async () => {
                            await handleAssignConversationGroup(assignModalConv, grp);
                          }}
                          disabled={isAssigning}
                          style={{
                            padding: '2px 8px',
                            borderRadius: '999px',
                            fontSize: '0.72rem',
                            fontWeight: 600,
                            cursor: isAssigning ? 'not-allowed' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            background: isAllGroupMembersAssigned ? '#0F172A' : '#F8FAFC',
                            color: isAllGroupMembersAssigned ? '#ffffff' : '#334155',
                            border: isAllGroupMembersAssigned ? '1px solid #0F172A' : '1px solid #E2E8F0',
                          }}
                        >
                          <span>{grp.name} ({grp.agent_ids.length})</span>
                          {isAllGroupMembersAssigned && <Check size={11} />}
                        </button>
                      );
                    })}
                </div>
              )}

              {/* Search Input */}
              <div style={{ padding: '6px 18px 8px' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '7px',
                    background: '#F8FAFC',
                    border: '1px solid #E2E8F0',
                    borderRadius: '8px',
                    padding: '6px 10px',
                  }}
                >
                  <Search size={13} style={{ color: '#94A3B8' }} />
                  <input
                    type="text"
                    value={assignSearch}
                    onChange={(e) => setAssignSearch(e.target.value)}
                    placeholder="ค้นหาชื่อ / ชื่อเล่น / ตำแหน่ง..."
                    style={{
                      background: 'transparent',
                      border: 'none',
                      outline: 'none',
                      fontSize: '0.82rem',
                      color: 'var(--text-primary, #0f172a)',
                      width: '100%',
                    }}
                  />
                  {assignSearch && (
                    <button
                      type="button"
                      onClick={() => setAssignSearch('')}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: '#94A3B8' }}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>

              {/* Staff List (Only Authorized Users, Multi-select toggle) */}
              <div
                style={{
                  flex: 1,
                  overflowY: 'auto',
                  padding: '4px 16px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  maxHeight: '300px',
                }}
              >
                {(() => {
                  const q = assignSearch.trim().toLowerCase();
                  const authorizedUsers = sortSalesFirst(
                    users.filter((u) => {
                      const isAssigned = modalAgentIds.has(u.id);
                      const isPermitted = hasChatAccess(u, accessUsers, routingGroups);
                      return isAssigned || isPermitted;
                    })
                  );

                  const filtered = authorizedUsers.filter((u) => {
                    if (!q) return true;
                    const fullName = `${u.first_name || ''} ${u.last_name || ''}`.toLowerCase();
                    const nickname = (u.nickname || '').toLowerCase();
                    const position = (u.position || '').toLowerCase();
                    const department = (u.department || '').toLowerCase();
                    const role = (u.role || '').toLowerCase();
                    return (
                      fullName.includes(q) ||
                      nickname.includes(q) ||
                      position.includes(q) ||
                      department.includes(q) ||
                      role.includes(q)
                    );
                  });

                  if (authorizedUsers.length === 0) {
                    return (
                      <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--text-secondary, #64748B)', fontSize: '0.82rem' }}>
                        <div style={{ fontSize: '1.4rem', marginBottom: '6px' }}>🔒</div>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)', marginBottom: '4px' }}>
                          ยังไม่มีรายชื่อที่ได้รับอนุญาตใช้งานแชท
                        </div>
                        <p style={{ fontSize: '0.74rem', margin: '0 0 12px', color: 'var(--text-secondary)' }}>
                          กรุณากำหนดสิทธิ์ให้พนักงานในหน้าตั้งค่าช่องทางแชท &gt; สิทธิ์ใช้งาน
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setAssignModalConv(null);
                            navigate('/chat-settings/access');
                          }}
                          style={{
                            padding: '6px 14px',
                            borderRadius: '6px',
                            background: '#3B82F6',
                            color: '#fff',
                            border: 'none',
                            fontSize: '0.76rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          ⚙️ ไปหน้าตั้งค่าสิทธิ์ (Chat Access)
                        </button>
                      </div>
                    );
                  }

                  if (filtered.length === 0) {
                    return (
                      <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-secondary, #64748B)', fontSize: '0.82rem' }}>
                        ไม่พบรายชื่อผู้ได้รับอนุญาตที่ตรงกับ "{assignSearch}"
                      </div>
                    );
                  }

                  return (
                    <>
                      <div style={{ fontSize: '0.71rem', fontWeight: 700, color: '#64748B', padding: '2px 6px 4px' }}>
                        <span>ทีมงาน ({filtered.length})</span>
                      </div>
                      {filtered.map((u) => {
                        const isAssigned = modalAgentIds.has(u.id);
                        const uAvatar = u.avatar_url ? avatarUrl(u.avatar_url) : null;
                        const isAdmin = u.role === 'admin';
                        const isBrandMember = routingGroups.some(
                          (g) =>
                            g.is_active &&
                            g.brand.toLowerCase() === (assignModalConv.brand || '').toLowerCase() &&
                            (g.agent_ids || []).includes(u.id)
                        );
                        const displayLabel = u.nickname
                          ? `${u.nickname} (${u.first_name})`
                          : `${u.first_name} ${u.last_name}`.trim();
                        const subRoleText = u.position || u.department || '';

                        return (
                          <div
                            key={u.id}
                            onClick={async () => {
                              await handleToggleAgent(assignModalConv, u.id);
                            }}
                            style={{
                              padding: '7px 10px',
                              borderRadius: '9px',
                              fontSize: '0.8rem',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: '10px',
                              background: isAssigned ? '#F8FAFC' : 'transparent',
                              border: isAssigned ? '1px solid #CBD5E1' : '1px solid transparent',
                              transition: 'background 0.12s ease',
                            }}
                            onMouseEnter={(e) => {
                              if (!isAssigned) e.currentTarget.style.background = '#F8FAFC';
                            }}
                            onMouseLeave={(e) => {
                              if (!isAssigned) e.currentTarget.style.background = 'transparent';
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0, flex: 1 }}>
                              <div
                                style={{
                                  width: '30px',
                                  height: '30px',
                                  borderRadius: '50%',
                                  background: isAssigned ? '#0F172A' : '#CBD5E1',
                                  color: '#fff',
                                  fontSize: '11px',
                                  fontWeight: 700,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  flexShrink: 0,
                                  overflow: 'hidden',
                                }}
                              >
                                {uAvatar ? (
                                  <img src={uAvatar} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                ) : (
                                  (u.nickname || u.first_name).charAt(0).toUpperCase()
                                )}
                              </div>
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '5px', minWidth: 0 }}>
                                  <span style={{ fontWeight: 600, color: '#0F172A', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    {displayLabel}
                                  </span>
                                  {isAdmin && (
                                    <span style={{ fontSize: '9px', fontWeight: 700, padding: '1px 5px', borderRadius: '4px', background: '#F1F5F9', color: '#64748B', flexShrink: 0 }}>
                                      Admin
                                    </span>
                                  )}
                                  {isBrandMember && (
                                    <span style={{ fontSize: '9px', fontWeight: 700, padding: '1px 5px', borderRadius: '4px', background: '#F0FDF4', color: '#15803D', flexShrink: 0 }}>
                                      ตรงแบรนด์
                                    </span>
                                  )}
                                  {renderBrandLockTag(systemConfig.agent_weights?.[u.id]?.allowed_brands, assignModalConv.brand)}
                                </div>
                                {subRoleText && (
                                  <div style={{ fontSize: '0.7rem', color: '#94A3B8', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    {subRoleText}
                                  </div>
                                )}
                              </div>
                            </div>

                            <div style={{ flexShrink: 0 }}>
                              {isAssigned ? (
                                <span
                                  style={{
                                    padding: '3px 9px',
                                    borderRadius: '999px',
                                    background: '#0F172A',
                                    color: '#FFFFFF',
                                    fontSize: '0.71rem',
                                    fontWeight: 600,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  <Check size={11} strokeWidth={2.5} />
                                  <span>ดูแลอยู่</span>
                                </span>
                              ) : (
                                <span
                                  style={{
                                    padding: '3px 9px',
                                    borderRadius: '999px',
                                    background: '#FFFFFF',
                                    color: '#475569',
                                    fontSize: '0.71rem',
                                    fontWeight: 600,
                                    border: '1px solid #E2E8F0',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '3px',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  <Plus size={11} />
                                  <span>เพิ่ม</span>
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </>
                  );
                })()}
              </div>

              {/* Footer / Done Button */}
              <div
                style={{
                  padding: '10px 18px',
                  borderTop: '1px solid var(--border, #E2E8F0)',
                  background: '#FFFFFF',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setAssignModalConv(null);
                    navigate('/chat-settings/groups');
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    color: '#64748B',
                    fontSize: '0.74rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  <SettingsIcon size={12} />
                  <span>ตั้งค่ากลุ่ม & สิทธิ์</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAssignModalConv(null);
                    setAssignSearch('');
                  }}
                  style={{
                    padding: '6px 16px',
                    borderRadius: '8px',
                    fontSize: '0.78rem',
                    background: '#0F172A',
                    border: 'none',
                    color: '#ffffff',
                    cursor: 'pointer',
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '5px',
                  }}
                >
                  <Check size={13} strokeWidth={2.5} />
                  <span>เสร็จสิ้น ({modalAgents.length})</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Outcome Tagging & Manual QA Review Modal */}
      <ChatQAReviewModal
        isOpen={qaModalConfig.open}
        onClose={() => setQaModalConfig((prev) => ({ ...prev, open: false }))}
        conversation={selectedConv}
        agents={users.map((u) => ({
          id: u.id,
          first_name: u.first_name,
          last_name: u.last_name,
          nickname: u.nickname,
          avatar_url: u.avatar_url,
          role: u.role,
        }))}
        currentUserId={currentUser?.id || null}
        isAdmin={isAdminForBrand(selectedConv?.brand)}
        initialMessages={messages}
        initialFocus={qaModalConfig.focus}
        onSaved={(outcomeUpdate) => {
          if (!outcomeUpdate) return;
          const { conversationId, ...fields } = outcomeUpdate;
          setSelectedConv((prev) => (prev && prev.id === conversationId ? { ...prev, ...fields } : prev));
          setConversations((prev) =>
            prev.map((c) => (c.id === conversationId ? { ...c, ...fields } : c))
          );
        }}
      />

      {/* Lightbox Image Preview Modal */}
      {previewImage && (
        <div
          onClick={() => setPreviewImage(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.88)',
            backdropFilter: 'blur(5px)',
            zIndex: 99999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            cursor: 'zoom-out',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'relative',
              maxWidth: '92vw',
              maxHeight: '92vh',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
            }}
          >
            <button
              onClick={() => setPreviewImage(null)}
              title="ปิด (Esc)"
              style={{
                position: 'absolute',
                top: '-42px',
                right: '0',
                background: 'rgba(255,255,255,0.2)',
                color: '#fff',
                border: 'none',
                borderRadius: '50%',
                width: '36px',
                height: '36px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                transition: 'background 0.15s ease',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(255,255,255,0.4)')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'rgba(255,255,255,0.2)')}
            >
              <X size={20} />
            </button>
            <img
              src={previewImage}
              alt="ภาพขยายขนาดใหญ่"
              referrerPolicy="no-referrer"
              style={{
                maxWidth: '100%',
                maxHeight: '85vh',
                borderRadius: '12px',
                objectFit: 'contain',
                boxShadow: '0 10px 40px rgba(0,0,0,0.6)',
              }}
            />
          </div>
        </div>
      )}

      {/* Right-Click Context Menu for Customer Conversation Row */}
      {convContextMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: convContextMenu.y,
            left: convContextMenu.x,
            zIndex: 10001,
            width: '205px',
            background: '#FFFFFF',
            borderRadius: '12px',
            boxShadow: '0 12px 32px rgba(15, 23, 42, 0.18)',
            border: '1px solid #E2E8F0',
            padding: '6px',
            display: 'flex',
            flexDirection: 'column',
            gap: '2px',
          }}
        >
          <button
            type="button"
            onClick={() => {
              const target = convContextMenu.conv;
              setConvContextMenu(null);
              void handleTogglePin(target);
            }}
            style={{
              width: '100%',
              padding: '8px 10px',
              borderRadius: '8px',
              border: 'none',
              background: 'transparent',
              color: '#0F172A',
              fontSize: '0.82rem',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              textAlign: 'left',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = '#F8FAFC')}
            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
          >
            <Pin size={14} style={{ color: '#D97706' }} fill={convContextMenu.conv.metadata?.is_pinned ? '#F59E0B' : 'none'} />
            <span>{convContextMenu.conv.metadata?.is_pinned ? 'เลิกปักหมุดแชท' : 'ปักหมุดไว้บนสุด'}</span>
          </button>

          {(convContextMenu.conv.unread_count || 0) > 0 ? (
            <button
              type="button"
              onClick={() => {
                const target = convContextMenu.conv;
                setConvContextMenu(null);
                void handleSetUnreadCount(target, 0);
              }}
              style={{
                width: '100%',
                padding: '8px 10px',
                borderRadius: '8px',
                border: 'none',
                background: 'transparent',
                color: '#0F172A',
                fontSize: '0.82rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                textAlign: 'left',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = '#F8FAFC')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <Check size={14} style={{ color: '#10B981' }} />
              <span>ทำเป็นอ่านแล้ว</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                const target = convContextMenu.conv;
                setConvContextMenu(null);
                void handleSetUnreadCount(target, 1);
              }}
              style={{
                width: '100%',
                padding: '8px 10px',
                borderRadius: '8px',
                border: 'none',
                background: 'transparent',
                color: '#0F172A',
                fontSize: '0.82rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                textAlign: 'left',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = '#F8FAFC')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <Mail size={14} style={{ color: '#EF4444' }} />
              <span>ทำเป็นยังไม่ได้อ่าน</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              const target = convContextMenu.conv;
              setConvContextMenu(null);
              handleOpenNoteEditor(target);
            }}
            style={{
              width: '100%',
              padding: '8px 10px',
              borderRadius: '8px',
              border: 'none',
              background: 'transparent',
              color: '#0F172A',
              fontSize: '0.82rem',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              textAlign: 'left',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = '#F8FAFC')}
            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
          >
            <StickyNote size={14} style={{ color: '#CA8A04' }} />
            <span>{convContextMenu.conv.metadata?.internal_note ? 'แก้ไขโน้ตทีม' : 'จดโน้ตภายในทีม'}</span>
          </button>
        </div>
      )}

      {/* Center Modal for Outbound Send Error */}
      {sendErrorModal && (
        <div
          onClick={() => setSendErrorModal(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 10000,
            background: 'rgba(15, 23, 42, 0.48)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '440px',
              background: '#FFFFFF',
              borderRadius: '20px',
              padding: '24px',
              boxShadow: '0 24px 48px rgba(15, 23, 42, 0.22)',
              border: '1px solid #E2E8F0',
              textAlign: 'center',
            }}
          >
            <div
              style={{
                width: '52px',
                height: '52px',
                borderRadius: '50%',
                margin: '0 auto 14px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: sendErrorModal.is24hWindow ? '#FEF3C7' : '#FEE2E2',
                color: sendErrorModal.is24hWindow ? '#D97706' : '#DC2626',
              }}
            >
              {sendErrorModal.is24hWindow ? <Clock size={26} /> : <AlertCircle size={26} />}
            </div>

            <h3 style={{ margin: '0 0 8px', fontSize: '1.05rem', fontWeight: 700, color: '#0F172A' }}>
              {sendErrorModal.title}
            </h3>

            <p style={{ margin: '0 0 14px', fontSize: '0.86rem', lineHeight: 1.55, color: '#475569' }}>
              {sendErrorModal.message}
            </p>

            {sendErrorModal.is24hWindow ? (
              <div
                style={{
                  background: '#EFF6FF',
                  border: '1px solid #BFDBFE',
                  borderRadius: '12px',
                  padding: '12px 14px',
                  marginBottom: '18px',
                  fontSize: '0.8rem',
                  lineHeight: 1.55,
                  color: '#1E3A8A',
                  textAlign: 'left',
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: '4px' }}>💡 แนะนำวิธีส่งข้อความต่อ</div>
                <div>
                  กรุณาเข้าไปตอบกลับลูกค้าโดยตรงผ่าน <strong>Meta Business Suite</strong> (หลังบ้าน Facebook / IG) — เมื่อลูกค้าตอบกลับมา ระบบของเราจะสามารถส่งข้อความต่อจากหน้านี้ได้ตามปกติครับ
                </div>
              </div>
            ) : sendErrorModal.detail ? (
              <div
                style={{
                  background: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  borderRadius: '12px',
                  padding: '10px 12px',
                  marginBottom: '18px',
                  fontSize: '0.75rem',
                  color: '#64748B',
                  textAlign: 'left',
                  wordBreak: 'break-word',
                  maxHeight: '110px',
                  overflowY: 'auto',
                }}
              >
                {sendErrorModal.detail}
              </div>
            ) : null}

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'center' }}>
              {sendErrorModal.is24hWindow && (
                <a
                  href="https://business.facebook.com/latest/inbox/all"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setSendErrorModal(null)}
                  style={{
                    flex: 1,
                    padding: '10px 14px',
                    borderRadius: '12px',
                    border: '1px solid #2563EB',
                    background: '#EFF6FF',
                    color: '#1D4ED8',
                    fontSize: '0.84rem',
                    fontWeight: 600,
                    textDecoration: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                  }}
                >
                  <span>เปิด Meta Business</span>
                  <ExternalLink size={14} />
                </a>
              )}
              {sendErrorModal.retryMsg && (
                <button
                  type="button"
                  onClick={() => {
                    const msgToRetry = sendErrorModal.retryMsg!;
                    setSendErrorModal(null);
                    void handleRetryMessage(msgToRetry);
                  }}
                  style={{
                    flex: 1,
                    padding: '10px 16px',
                    borderRadius: '12px',
                    border: '1px solid #CBD5E1',
                    background: '#FFFFFF',
                    color: '#0F172A',
                    fontSize: '0.85rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  ลองส่งใหม่
                </button>
              )}
              <button
                type="button"
                onClick={() => setSendErrorModal(null)}
                style={{
                  flex: 1,
                  padding: '10px 16px',
                  borderRadius: '12px',
                  border: 'none',
                  background: '#0F172A',
                  color: '#FFFFFF',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                เข้าใจแล้ว
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
