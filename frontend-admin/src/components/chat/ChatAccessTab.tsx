import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Trash2,
  Check,
  RefreshCw,
  X,
  UserPlus,
  Lock,
  Search,
  Crown,
  Pencil,
} from 'lucide-react';
import { fetchUsers } from '../../services/adminApi';
import { supabase } from '../../lib/supabase';
import {
  fetchChatAccessUsers,
  saveChatAccessUsers,
  fetchChatSystemConfig,
  getChannelBrandOptions,
  normalizeBrandSlug,
} from '../../services/chatRoutingService';
import type { ChatAccessUser, ChatChannel, ChatSystemConfig, User } from '../../types';
import { avatarUrl } from '../tasks/taskUtils';

function AvatarImg({ url, name, size = 36 }: { url?: string | null; name: string; size?: number }) {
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
        background: '#E2E8F0',
        color: '#475569',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontWeight: 600,
        fontSize: size <= 24 ? '0.68rem' : size <= 32 ? '0.75rem' : '0.85rem',
        flexShrink: 0,
      }}
    >
      {(name || 'U').charAt(0).toUpperCase()}
    </div>
  );
}

interface DisplayAccessItem {
  id: string;
  userObj: User;
  isSuperAdmin: boolean;
  addedAt?: string;
  isEnabled: boolean;
  adminBrands: string[];
}

interface ChatAccessTabProps {
  selectedBrandSlug?: string;
}

export default function ChatAccessTab({ selectedBrandSlug = 'all' }: ChatAccessTabProps) {
  const [accessUsers, setAccessUsers] = useState<ChatAccessUser[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [channels, setChannels] = useState<ChatChannel[]>([]);
  const [systemConfig, setSystemConfig] = useState<ChatSystemConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [tableSearch, setTableSearch] = useState('');
  const [filterRole, setFilterRole] = useState<'all' | 'admin' | 'brand_admin' | 'custom'>('all');
  const [modalSearch, setModalSearch] = useState('');
  const [modalDeptFilter, setModalDeptFilter] = useState<string>('all');
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [addAsBrandAdmin, setAddAsBrandAdmin] = useState(false);
  const [addAdminBrands, setAddAdminBrands] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [editingUser, setEditingUser] = useState<DisplayAccessItem | null>(null);
  const [editEnabled, setEditEnabled] = useState(true);
  const [editAdminBrands, setEditAdminBrands] = useState<string[]>([]);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [accessList, userList, channelsRes, sysCfg] = await Promise.all([
        fetchChatAccessUsers(),
        fetchUsers().catch(() => []),
        supabase.from('chat_channels').select('*').order('created_at', { ascending: true }),
        fetchChatSystemConfig().catch(() => null),
      ]);
      setAccessUsers(accessList);
      setUsers(userList);
      setSystemConfig(sysCfg);
      if (!channelsRes.error && channelsRes.data) {
        setChannels(channelsRes.data as ChatChannel[]);
      }
    } catch (err: any) {
      console.error('Failed to load access users:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const showNotification = (msg: string) => {
    setSuccessToast(msg);
    setTimeout(() => setSuccessToast(null), 3000);
  };

  // Toggle enable/disable
  const handleToggleEnable = async (userId: string) => {
    const updated = accessUsers.map((u) =>
      u.user_id === userId ? { ...u, is_enabled: !u.is_enabled } : u
    );
    const ok = await saveChatAccessUsers(updated);
    if (ok) {
      setAccessUsers(updated);
      showNotification('อัปเดตสถานะสิทธิ์เรียบร้อย');
    }
  };

  // Toggle Brand Admin for a specific brand slug
  const handleToggleAdminBrand = async (userId: string, brandSlug: string) => {
    const normSlug = normalizeBrandSlug(brandSlug);
    const updated = accessUsers.map((u) => {
      if (u.user_id !== userId) return u;
      const current = Array.isArray(u.admin_brands) ? u.admin_brands.map(normalizeBrandSlug) : [];
      const next = current.includes(normSlug)
        ? current.filter((s) => s !== normSlug)
        : [...current, normSlug];
      return { ...u, admin_brands: next };
    });
    const ok = await saveChatAccessUsers(updated);
    if (ok) {
      setAccessUsers(updated);
      showNotification('บันทึกสิทธิ์แอดมินประจำแบรนด์เรียบร้อย');
    }
  };

  // Revoke permission (or remove from current brand when scoped to a brand)
  const openEditModal = (item: DisplayAccessItem) => {
    if (item.isSuperAdmin) return;
    setEditingUser(item);
    setEditEnabled(item.isEnabled);
    setEditAdminBrands(item.adminBrands);
  };

  const handleSaveEditUser = async () => {
    if (!editingUser) return;
    try {
      setSaving(true);
      const updated = accessUsers.map((u) => {
        if (u.user_id !== editingUser.id) return u;
        const next: ChatAccessUser = {
          ...u,
          is_enabled: editEnabled,
        };
        if (editAdminBrands.length > 0) {
          next.admin_brands = editAdminBrands;
        } else {
          delete next.admin_brands;
        }
        return next;
      });
      const ok = await saveChatAccessUsers(updated);
      if (!ok) throw new Error('บันทึกสิทธิ์ไม่สำเร็จ');
      setAccessUsers(updated);
      setEditingUser(null);
      showNotification('บันทึกการแก้ไขสิทธิ์เรียบร้อยแล้ว');
    } catch (err: any) {
      alert('เกิดข้อผิดพลาด: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async (userId: string) => {
    const user = users.find((u) => u.id === userId);
    const name = user ? `${user.first_name} ${user.last_name}` : 'พนักงาน';
    if (selectedBrandSlug !== 'all') {
      if (!window.confirm(`ยืนยันการถอด "${name}" ออกจากแอดมินแบรนด์นี้ใช่หรือไม่?`)) return;
      const updated = accessUsers.map((u) => {
        if (u.user_id !== userId) return u;
        const nextBrands = (u.admin_brands || []).map(normalizeBrandSlug).filter((b) => b !== selectedBrandSlug);
        return { ...u, admin_brands: nextBrands };
      });
      const ok = await saveChatAccessUsers(updated);
      if (ok) {
        setAccessUsers(updated);
        showNotification(`ถอด ${name} ออกจากแบรนด์นี้แล้ว`);
      }
      return;
    }

    if (!window.confirm(`ยืนยันการลบสิทธิ์เข้าใช้งานหน้ารวมแชทของ "${name}" ใช่หรือไม่?`)) return;

    const updated = accessUsers.filter((u) => u.user_id !== userId);
    const ok = await saveChatAccessUsers(updated);
    if (ok) {
      setAccessUsers(updated);
      showNotification(`ลบสิทธิ์ของ ${name} เรียบร้อยแล้ว`);
    }
  };

  // Open Add Modal
  const handleOpenAddModal = () => {
    setSelectedUserIds([]);
    setModalSearch('');
    setModalDeptFilter('all');
    if (selectedBrandSlug !== 'all') {
      setAddAsBrandAdmin(true);
      setAddAdminBrands([selectedBrandSlug]);
    } else {
      setAddAsBrandAdmin(false);
      setAddAdminBrands([]);
    }
    setShowAddModal(true);
  };

  const toggleSelectUser = (id: string) => {
    setSelectedUserIds((prev) =>
      prev.includes(id) ? prev.filter((uId) => uId !== id) : [...prev, id]
    );
  };

  const selectAllAvailable = () => {
    if (selectedUserIds.length === availableToAdd.length) {
      setSelectedUserIds([]);
    } else {
      setSelectedUserIds(availableToAdd.map((u) => u.id));
    }
  };

  // Save Added Users
  const handleSaveAddUsers = async () => {
    if (selectedUserIds.length === 0) return;
    if (addAsBrandAdmin && addAdminBrands.length === 0) {
      alert('กรุณาเลือกอย่างน้อย 1 แบรนด์สำหรับแอดมินประจำแบรนด์');
      return;
    }

    try {
      setSaving(true);
      const selectedSet = new Set(selectedUserIds);
      const updatedExisting = accessUsers.map((entry) => {
        if (!selectedSet.has(entry.user_id)) return entry;
        const existingBrands = Array.isArray(entry.admin_brands)
          ? entry.admin_brands.map(normalizeBrandSlug)
          : [];
        const mergedBrands = addAsBrandAdmin
          ? Array.from(new Set([...existingBrands, ...addAdminBrands.map(normalizeBrandSlug)]))
          : existingBrands;
        return {
          ...entry,
          is_enabled: true,
          ...(mergedBrands.length > 0 ? { admin_brands: mergedBrands } : {}),
        };
      });

      const existingIds = new Set(accessUsers.map((u) => u.user_id));
      const newEntries: ChatAccessUser[] = selectedUserIds
        .filter((id) => !existingIds.has(id))
        .map((id) => ({
          user_id: id,
          added_at: new Date().toISOString(),
          is_enabled: true,
          ...(addAsBrandAdmin ? { admin_brands: addAdminBrands } : {}),
        }));

      const updated = [...updatedExisting, ...newEntries];
      const ok = await saveChatAccessUsers(updated);
      if (!ok) throw new Error('บันทึกสิทธิ์ไม่สำเร็จ');

      setAccessUsers(updated);
      setShowAddModal(false);
      showNotification(`เพิ่มสิทธิ์พนักงาน ${selectedUserIds.length} คน เรียบร้อยแล้ว!`);
    } catch (err: any) {
      alert('เกิดข้อผิดพลาด: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  // Custom Whitelisted Users (also used to exclude users already in the current brand)
  const customAccessItems = useMemo<DisplayAccessItem[]>(() => {
    return accessUsers
      .map((item) => {
        const u = users.find((usr) => usr.id === item.user_id);
        if (!u) return null;
        if (u.role === 'admin') return null;
        const adminBrands = Array.isArray(item.admin_brands)
          ? item.admin_brands.map(normalizeBrandSlug)
          : [];
        if (selectedBrandSlug !== 'all') {
          const isBrandAdmin = adminBrands.includes(selectedBrandSlug);
          const brandCfg = systemConfig?.brand_configs?.[selectedBrandSlug];
          const isInBrandConfig = brandCfg
            ? Boolean(brandCfg.agent_configs?.[u.id])
            : (systemConfig?.agent_weights?.[u.id]?.allowed_brands || [])
                .map(normalizeBrandSlug)
                .includes(selectedBrandSlug);
          if (!isBrandAdmin && !isInBrandConfig) {
            return null;
          }
        }
        return {
          id: u.id,
          userObj: u,
          isSuperAdmin: false,
          addedAt: item.added_at,
          isEnabled: item.is_enabled,
          adminBrands,
        };
      })
      .filter(Boolean) as DisplayAccessItem[];
  }, [accessUsers, users, selectedBrandSlug, systemConfig]);

  // Available users not yet in whitelist (or not yet in the selected brand)
  const alreadyAddedIds = useMemo(() => new Set(accessUsers.map((u) => u.user_id)), [accessUsers]);
  const alreadyInCurrentBrandIds = useMemo(() => {
    if (selectedBrandSlug === 'all') return new Set<string>();
    return new Set(customAccessItems.map((item) => item.id));
  }, [customAccessItems, selectedBrandSlug]);

  const unaddedActiveUsers = useMemo(() => {
    return users.filter((u) => {
      if (u.role === 'admin') return false;
      if (u.status === 'disabled') return false;
      if (selectedBrandSlug !== 'all') {
        return !alreadyInCurrentBrandIds.has(u.id);
      }
      return !alreadyAddedIds.has(u.id);
    });
  }, [users, alreadyAddedIds, alreadyInCurrentBrandIds, selectedBrandSlug]);

  const modalDepartments = useMemo(() => {
    const depts = new Set<string>();
    unaddedActiveUsers.forEach((u) => {
      const d = (u.department || '').trim();
      if (d) depts.add(d);
    });
    return Array.from(depts).sort((a, b) => a.localeCompare(b));
  }, [unaddedActiveUsers]);

  const availableToAdd = useMemo(() => {
    return unaddedActiveUsers.filter((u) => {
      if (modalDeptFilter !== 'all' && (u.department || '').trim() !== modalDeptFilter) {
        return false;
      }
      const query = modalSearch.toLowerCase().trim();
      if (!query) return true;
      const name = `${u.first_name} ${u.last_name} ${u.nickname || ''}`.toLowerCase();
      const email = (u.email || '').toLowerCase();
      const dept = (u.department || '').toLowerCase();
      return name.includes(query) || email.includes(query) || dept.includes(query);
    });
  }, [unaddedActiveUsers, modalDeptFilter, modalSearch]);

  // Super Admin items
  const superAdmins = useMemo(() => users.filter((u) => u.role === 'admin'), [users]);

  const brandOptions = useMemo(() => getChannelBrandOptions(channels), [channels]);

  const superAdminItems = useMemo<DisplayAccessItem[]>(() => {
    return superAdmins.map((u) => ({
      id: u.id,
      userObj: u,
      isSuperAdmin: true,
      addedAt: u.created_at,
      isEnabled: true,
      adminBrands: [],
    }));
  }, [superAdmins]);

  const totalAllowedCount = superAdminItems.length + customAccessItems.length;

  const brandAdminItems = useMemo(
    () => customAccessItems.filter((item) => item.adminBrands.length > 0),
    [customAccessItems]
  );
  const staffOnlyItems = useMemo(
    () => customAccessItems.filter((item) => item.adminBrands.length === 0),
    [customAccessItems]
  );

  // Filtered & Searched items
  const filteredDisplayItems = useMemo(() => {
    let list: DisplayAccessItem[] = [];
    if (filterRole === 'all') {
      list = [...superAdminItems, ...customAccessItems];
    } else if (filterRole === 'admin') {
      list = [...superAdminItems];
    } else if (filterRole === 'brand_admin') {
      list = [...brandAdminItems];
    } else {
      list = [...staffOnlyItems];
    }

    const q = tableSearch.toLowerCase().trim();
    if (!q) return list;

    return list.filter((item) => {
      const u = item.userObj;
      const name = `${u.first_name || ''} ${u.last_name || ''} ${u.nickname || ''}`.toLowerCase();
      const email = (u.email || '').toLowerCase();
      const dept = (u.department || '').toLowerCase();
      const pos = (u.position || '').toLowerCase();
      const roleKeyword = item.isSuperAdmin ? 'admin super admin ผู้ดูแลระบบ แอดมิน' : '';
      return (
        name.includes(q) ||
        email.includes(q) ||
        dept.includes(q) ||
        pos.includes(q) ||
        roleKeyword.includes(q)
      );
    });
  }, [filterRole, superAdminItems, customAccessItems, tableSearch]);

  return (
    <div className="space-y-3">
      {/* Toast Notification */}
      {successToast && (
        <div className="fixed top-5 right-5 z-[9999] bg-emerald-600 text-white px-4 py-2.5 rounded-xl shadow-lg flex items-center gap-2 text-xs font-bold animate-fadeIn">
          <Check size={16} />
          <span>{successToast}</span>
        </div>
      )}

      {loading ? (
        <div className="py-16 text-center text-slate-400">
          <RefreshCw size={22} className="animate-spin mx-auto mb-2 text-blue-500" />
          <p className="text-xs">กำลังโหลดรายชื่อผู้มีสิทธิ์...</p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Whitelisted & Admin Users Card */}
          <div className="bg-white dark:bg-zinc-900 border border-slate-200/90 dark:border-zinc-800 rounded-xl overflow-hidden">
            {/* Single Clean Toolbar Header */}
            <div className="px-4 py-2.5 border-b border-slate-100 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 flex-1 flex-wrap">
                <div className="relative flex-1 min-w-[200px] max-w-xs">
                  <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="ค้นหาชื่อ, อีเมล, แผนก..."
                    value={tableSearch}
                    onChange={(e) => setTableSearch(e.target.value)}
                    className="w-full pl-8 pr-7 py-1.5 bg-slate-50/70 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 rounded-lg text-xs text-slate-800 dark:text-zinc-100 placeholder-slate-400 focus:outline-none focus:border-blue-500"
                  />
                  {tableSearch && (
                    <button
                      type="button"
                      onClick={() => setTableSearch('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                <select
                  value={filterRole}
                  onChange={(e) => setFilterRole(e.target.value as 'all' | 'admin' | 'brand_admin' | 'custom')}
                  className="px-2.5 py-1.5 bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 rounded-lg text-xs text-slate-700 dark:text-zinc-200 focus:outline-none focus:border-blue-500 cursor-pointer"
                >
                  <option value="all">ทั้งหมด ({totalAllowedCount})</option>
                  <option value="admin">Super Admin ({superAdminItems.length})</option>
                  <option value="brand_admin">แอดมินแบรนด์ ({brandAdminItems.length})</option>
                  <option value="custom">พนักงานทั่วไป ({staffOnlyItems.length})</option>
                </select>
              </div>

              <button
                type="button"
                onClick={handleOpenAddModal}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-medium transition-colors shrink-0 cursor-pointer"
              >
                <UserPlus size={14} />
                <span>{selectedBrandSlug !== 'all' ? 'เพิ่มผู้ดูแลแบรนด์นี้' : 'เพิ่มผู้มีสิทธิ์เข้าใช้งาน'}</span>
              </button>
            </div>

            {filteredDisplayItems.length === 0 ? (
              <div className="py-16 px-4 text-center">
                <div className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-blue-900/20 text-blue-600 flex items-center justify-center mx-auto mb-3">
                  <Lock size={22} />
                </div>
                <h4 className="text-sm font-bold text-slate-800 dark:text-zinc-200">
                  {tableSearch
                    ? 'ไม่พบพนักงานตามคำค้นหา'
                    : filterRole === 'admin'
                    ? 'ไม่พบข้อมูล Super Admin'
                    : filterRole === 'custom'
                    ? 'ยังไม่มีพนักงานในรายการสิทธิ์เฉพาะ'
                    : 'ยังไม่มีรายชื่อผู้มีสิทธิ์'}
                </h4>
                <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                  {tableSearch
                    ? 'ลองพิมพ์ค้นหาด้วยคำอื่น หรือคลิกปุ่มเพื่อล้างการค้นหา'
                    : 'คลิกปุ่ม "เพิ่มผู้มีสิทธิ์เข้าใช้งาน" ด้านบนเพื่อเลือกพนักงานที่ต้องการให้อนุญาตเข้าดูแชท'}
                </p>
                {!tableSearch && filterRole !== 'admin' && (
                  <button
                    onClick={handleOpenAddModal}
                    className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/30 dark:hover:bg-blue-900/50 text-blue-600 dark:text-blue-400 text-xs font-bold transition-all cursor-pointer"
                  >
                    <UserPlus size={14} />
                    <span>เพิ่มพนักงานคนแรก</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 dark:border-zinc-800 text-[11px] font-bold text-slate-400 uppercase tracking-wider bg-slate-50/40 dark:bg-zinc-850/20">
                      <th className="py-2.5 px-3 whitespace-nowrap">พนักงาน</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">แผนก / ตำแหน่ง</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">วันที่เพิ่ม</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">สถานะ</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">แอดมินประจำแบรนด์</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">การจัดการ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                    {filteredDisplayItems.map((item) => {
                      const userObj = item.userObj;

                      return (
                        <tr
                          key={item.id}
                          onClick={() => openEditModal(item)}
                          className={`hover:bg-slate-50/60 dark:hover:bg-zinc-850/40 transition-colors ${
                            item.isSuperAdmin ? 'bg-purple-50/20 dark:bg-purple-950/10' : 'cursor-pointer'
                          }`}
                        >
                          {/* User Info */}
                          <td className="py-2 px-3.5">
                            <div className="flex items-center gap-3">
                              <AvatarImg
                                url={userObj.avatar_url}
                                name={userObj.nickname || userObj.first_name}
                                size={30}
                              />
                              <div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-xs font-bold text-slate-900 dark:text-zinc-100">
                                    {userObj.first_name} {userObj.last_name}
                                  </span>
                                  {userObj.nickname && (
                                    <span className="px-1.5 py-0.2 rounded-md bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300 text-[10px] font-bold">
                                      {userObj.nickname}
                                    </span>
                                  )}
                                  {item.isSuperAdmin && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 text-[10px] font-semibold border border-purple-200/70 dark:border-purple-800">
                                      <Crown size={10} className="text-purple-600 dark:text-purple-400" />
                                      <span>Super Admin</span>
                                    </span>
                                  )}
                                </div>
                                <span className="text-[11px] text-slate-400 block mt-0.5">
                                  {userObj.email}
                                </span>
                              </div>
                            </div>
                          </td>

                          {/* Position / Department */}
                          <td className="py-2 px-3.5">
                            <div className="flex flex-col gap-0.5 items-start">
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300">
                                {userObj.position || userObj.department || (item.isSuperAdmin ? 'ผู้ดูแลระบบสูงสุด' : 'พนักงาน')}
                              </span>
                              {userObj.department && userObj.position && (
                                <span className="text-[10px] text-slate-400 pl-0.5">
                                  {userObj.department}
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Date Added */}
                          <td className="py-2.5 px-3 text-xs text-slate-400 whitespace-nowrap">
                            {item.isSuperAdmin ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-purple-600 dark:text-purple-400 bg-purple-50 dark:bg-purple-950/40 px-2 py-0.5 rounded-md border border-purple-200/50 dark:border-purple-800/40 whitespace-nowrap">
                                <Crown size={11} className="text-purple-500" />
                                <span>สิทธิ์ระบบอัตโนมัติ</span>
                              </span>
                            ) : item.addedAt ? (
                              new Date(item.addedAt).toLocaleDateString('th-TH', {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                              })
                            ) : (
                              '-'
                            )}
                          </td>

                          {/* Status Toggle / Badge */}
                          <td className="py-2 px-3.5">
                            {item.isSuperAdmin ? (
                              <span
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 border border-purple-200/60 dark:border-purple-800/50 select-none whitespace-nowrap"
                                title="Super Admin มีสิทธิ์ใช้งานตลอดเวลาตามบทบาทระบบ"
                              >
                                <span className="w-1.5 h-1.5 rounded-full bg-purple-500 animate-pulse" />
                                <span>อนุญาตตลอดเวลา (Super Admin)</span>
                              </span>
                            ) : (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleToggleEnable(item.id);
                                }}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap transition-all cursor-pointer ${
                                  !item.isEnabled
                                    ? 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400 hover:bg-slate-200'
                                    : item.adminBrands.length > 0
                                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 hover:bg-blue-100 border border-blue-200/70 dark:border-blue-800/50'
                                    : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 hover:bg-emerald-100'
                                }`}
                                title="คลิกเพื่อสลับสถานะ"
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    !item.isEnabled
                                      ? 'bg-slate-400'
                                      : item.adminBrands.length > 0
                                      ? 'bg-blue-500 animate-pulse'
                                      : 'bg-emerald-500 animate-pulse'
                                  }`}
                                />
                                <span>
                                  {!item.isEnabled
                                    ? 'ระงับสิทธิ์ชั่วคราว'
                                    : item.adminBrands.length > 0
                                    ? `แอดมินแบรนด์ (${item.adminBrands.length} แบรนด์)`
                                    : 'พนักงานทั่วไป (เปิดใช้งาน)'}
                                </span>
                              </button>
                            )}
                          </td>

                          {/* Brand Admin Selection */}
                          <td className="py-2 px-3.5">
                            {item.isSuperAdmin ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 border border-purple-200/60 dark:border-purple-800/50">
                                ทุกแบรนด์
                              </span>
                            ) : (
                              <div className="flex items-center gap-1 flex-wrap">
                                {brandOptions
                                  .filter((b) => selectedBrandSlug === 'all' || b.slug === selectedBrandSlug)
                                  .map((b) => {
                                  const isBrandAdmin = item.adminBrands.includes(b.slug);
                                  return (
                                    <button
                                      key={b.slug}
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleToggleAdminBrand(item.id, b.slug);
                                      }}
                                      title={
                                        isBrandAdmin
                                          ? `เป็นแอดมินแบรนด์ ${b.label} (คลิกเพื่อถอด)`
                                          : `ตั้งเป็นแอดมินแบรนด์ ${b.label}`
                                      }
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold whitespace-nowrap transition-all cursor-pointer border"
                                      style={{
                                        background: isBrandAdmin ? b.bg : 'transparent',
                                        color: isBrandAdmin ? '#fff' : '#64748B',
                                        borderColor: isBrandAdmin ? b.bg : '#CBD5E1',
                                      }}
                                    >
                                      {isBrandAdmin && <Check size={10} />}
                                      <span>
                                        {selectedBrandSlug !== 'all'
                                          ? isBrandAdmin
                                            ? `แอดมิน ${b.shortLabel}`
                                            : `ตั้งเป็นแอดมิน ${b.shortLabel}`
                                          : b.shortLabel}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </td>

                          {/* Actions */}
                          <td className="py-2 px-3.5 text-right">
                            {item.isSuperAdmin ? (
                              <span
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-slate-400 dark:text-zinc-500 bg-slate-100/80 dark:bg-zinc-800/60 text-xs font-medium cursor-not-allowed select-none whitespace-nowrap"
                                title="Super Admin มีสิทธิ์ถาวรตามบทบาท ไม่สามารถลบสิทธิ์ได้จากหน้านี้"
                              >
                                <Lock size={12} className="text-slate-400" />
                                <span>สิทธิ์ระบบ</span>
                              </span>
                            ) : (
                              <div className="inline-flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openEditModal(item);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/30 text-xs font-medium transition-all cursor-pointer whitespace-nowrap"
                                  title="แก้ไขสิทธิ์"
                                >
                                  <Pencil size={12} />
                                  <span>แก้ไข</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleRevoke(item.id);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-xs font-medium transition-all cursor-pointer whitespace-nowrap"
                                  title="ลบสิทธิ์"
                                >
                                  <Trash2 size={13} />
                                  <span>{selectedBrandSlug !== 'all' ? 'ถอดจากแบรนด์' : 'ลบสิทธิ์'}</span>
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Super Admin Informational Notice */}
          <div className="flex items-start sm:items-center gap-2.5 px-3 py-2 rounded-xl bg-purple-50/70 dark:bg-purple-950/20 border border-purple-200/70 dark:border-purple-800/50 text-xs text-purple-900 dark:text-purple-200">
            <div className="w-8 h-8 rounded-lg bg-purple-100 dark:bg-purple-900/40 text-purple-600 dark:text-purple-300 flex items-center justify-center shrink-0">
              <Crown size={16} />
            </div>
            <div className="flex-1 text-[11px] sm:text-xs leading-relaxed">
              <strong className="font-bold text-purple-950 dark:text-purple-100">
                สิทธิ์ผู้ดูแลระบบ (Super Admin):
              </strong>{' '}
              ผู้ที่มี Role Admin ({superAdmins.map((a) => a.nickname || a.first_name).join(', ') || 'Admin'})
              จะมีสิทธิ์เข้าใช้งานหน้ารวมแชทและหน้าตั้งค่าระบบแชททั้งหมดโดยอัตโนมัติอยู่แล้ว
              ระบบจึงแสดงรายชื่อในตารางด้านบนและล็อคสิทธิ์ไว้เพื่อความปลอดภัย
            </div>
          </div>
        </div>
      )}

      {/* ================= MODAL: ADD ACCESS USERS ================= */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-[9999] bg-black/40 flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddModal(false);
          }}
        >
          <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl w-full max-w-lg shadow-xl overflow-hidden flex flex-col max-h-[85vh]">
            {/* Modal Header */}
            <div className="px-4 py-3 border-b border-slate-200/80 dark:border-zinc-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                {selectedBrandSlug !== 'all' ? 'เพิ่มผู้ดูแล / พนักงานเข้าแบรนด์' : 'เพิ่มพนักงานเข้าใช้งานหน้ารวมแชท'}
              </h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 rounded-md hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {/* Search, Dept & Role Controls */}
            <div className="px-4 py-3 border-b border-slate-200/80 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-900 space-y-2.5">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="ค้นหาชื่อ, อีเมล..."
                    value={modalSearch}
                    onChange={(e) => setModalSearch(e.target.value)}
                    className="w-full pl-8 pr-3 py-1.5 bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 rounded-lg text-xs text-slate-800 dark:text-zinc-100 focus:outline-none focus:border-blue-500"
                    autoFocus
                  />
                </div>

                {modalDepartments.length > 0 && (
                  <select
                    value={modalDeptFilter}
                    onChange={(e) => setModalDeptFilter(e.target.value)}
                    className="px-2.5 py-1.5 bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-700 rounded-lg text-xs text-slate-700 dark:text-zinc-200 focus:outline-none focus:border-blue-500 cursor-pointer"
                  >
                    <option value="all">ทุกแผนก ({unaddedActiveUsers.length})</option>
                    {modalDepartments.map((dept) => {
                      const count = unaddedActiveUsers.filter((u) => (u.department || '').trim() === dept).length;
                      return (
                        <option key={dept} value={dept}>
                          {dept} ({count})
                        </option>
                      );
                    })}
                  </select>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="inline-flex p-0.5 rounded-lg bg-slate-200/70 dark:bg-zinc-800">
                  <button
                    type="button"
                    onClick={() => setAddAsBrandAdmin(false)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                      !addAsBrandAdmin
                        ? 'bg-white dark:bg-zinc-900 text-slate-900 dark:text-white shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                    }`}
                  >
                    พนักงานทั่วไป
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddAsBrandAdmin(true)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                      addAsBrandAdmin
                        ? 'bg-white dark:bg-zinc-900 text-blue-600 dark:text-blue-400 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:text-zinc-400'
                    }`}
                  >
                    แอดมินประจำแบรนด์
                  </button>
                </div>

                {availableToAdd.length > 0 && (
                  <button
                    type="button"
                    onClick={selectAllAvailable}
                    className="text-[11px] text-blue-600 font-medium hover:underline cursor-pointer"
                  >
                    {selectedUserIds.length === availableToAdd.length ? 'ยกเลิกทั้งหมด' : `เลือกทั้งหมด (${availableToAdd.length})`}
                  </button>
                )}
              </div>

              {addAsBrandAdmin && (
                <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                  <span className="text-[11px] text-slate-500 mr-1">แบรนด์ที่ดูแล:</span>
                  {brandOptions.map((b) => {
                    const active = addAdminBrands.includes(b.slug);
                    return (
                      <button
                        key={b.slug}
                        type="button"
                        onClick={() =>
                          setAddAdminBrands((prev) =>
                            prev.includes(b.slug) ? prev.filter((s) => s !== b.slug) : [...prev, b.slug]
                          )
                        }
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border cursor-pointer transition-colors ${
                          active
                            ? 'bg-blue-50 border-blue-400 text-blue-700 dark:bg-blue-950/40 dark:border-blue-700 dark:text-blue-300'
                            : 'bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-700 text-slate-600 dark:text-zinc-300'
                        }`}
                      >
                        {active && <Check size={10} />}
                        <span>{b.shortLabel}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Modal Users List (Flat & Crisp) */}
            <div className="overflow-y-auto flex-1 divide-y divide-slate-100 dark:divide-zinc-800">
              {availableToAdd.length === 0 ? (
                <div className="py-12 text-center text-slate-400 text-xs">
                  {modalSearch ? 'ไม่พบพนักงานตามคำค้นหา' : 'พนักงานทุกคนได้รับสิทธิ์แล้ว'}
                </div>
              ) : (
                availableToAdd.map((u) => {
                  const isSelected = selectedUserIds.includes(u.id);
                  return (
                    <div
                      key={u.id}
                      onClick={() => toggleSelectUser(u.id)}
                      className={`flex items-center justify-between px-4 py-2.5 cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-blue-50/60 dark:bg-blue-950/20'
                          : 'hover:bg-slate-50 dark:hover:bg-zinc-800/40'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <AvatarImg
                          url={u.avatar_url}
                          name={u.nickname || u.first_name}
                          size={30}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-900 dark:text-zinc-100 truncate">
                            {u.first_name} {u.last_name}
                            {u.nickname && (
                              <span className="text-slate-400 font-normal ml-1">({u.nickname})</span>
                            )}
                          </div>
                          <span className="text-[11px] text-slate-400 block truncate">
                            {[u.department, u.email].filter(Boolean).join(' · ')}
                          </span>
                        </div>
                      </div>

                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {}}
                        className="w-4 h-4 rounded accent-blue-600 cursor-pointer shrink-0"
                      />
                    </div>
                  );
                })
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-4 py-3 bg-slate-50/70 dark:bg-zinc-900 border-t border-slate-200/80 dark:border-zinc-800 flex items-center justify-between">
              <span className="text-xs text-slate-500">
                เลือกแล้ว <strong className="text-slate-800 dark:text-zinc-100 font-semibold">{selectedUserIds.length}</strong> คน
              </span>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-xs font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-50 cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  onClick={handleSaveAddUsers}
                  disabled={saving || selectedUserIds.length === 0}
                  className="px-4 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs hover:shadow-sm disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-all"
                >
                  {saving ? 'กำลังเพิ่ม...' : `เพิ่มผู้มีสิทธิ์ (${selectedUserIds.length})`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* ✏️ EDIT USER ACCESS MODAL */}
      {/* ===================================================================== */}
      {editingUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingUser(null);
          }}
        >
          <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl w-full max-w-md shadow-xl overflow-hidden">
            {/* Header */}
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <AvatarImg
                  url={editingUser.userObj.avatar_url}
                  name={editingUser.userObj.nickname || editingUser.userObj.first_name}
                  size={34}
                />
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-zinc-100 truncate">
                    {editingUser.userObj.first_name} {editingUser.userObj.last_name}{' '}
                    {editingUser.userObj.nickname ? `(${editingUser.userObj.nickname})` : ''}
                  </h3>
                  <p className="text-[11px] text-slate-400 truncate">
                    {editingUser.userObj.email}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {/* Body */}
            <div className="p-4 space-y-4">
              {/* Status */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-zinc-200">
                  สถานะการใช้งานแชท
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setEditEnabled(true)}
                    className={`px-3 py-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                      editEnabled
                        ? 'bg-emerald-50 border-emerald-500 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'border-slate-200 dark:border-zinc-700 text-slate-500 hover:bg-slate-50'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${editEnabled ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                    <span>เปิดใช้งาน</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditEnabled(false)}
                    className={`px-3 py-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                      !editEnabled
                        ? 'bg-rose-50 border-rose-500 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                        : 'border-slate-200 dark:border-zinc-700 text-slate-500 hover:bg-slate-50'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${!editEnabled ? 'bg-rose-500' : 'bg-slate-300'}`} />
                    <span>ระงับสิทธิ์ชั่วคราว</span>
                  </button>
                </div>
              </div>

              {/* Brand Admin */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
                    แอดมินประจำแบรนด์ (เลือกได้หลายแบรนด์)
                  </label>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setEditAdminBrands(brandOptions.map((b) => b.slug))}
                      className="text-blue-600 hover:underline cursor-pointer"
                    >
                      เลือกทั้งหมด
                    </button>
                    <span className="text-slate-300">|</span>
                    <button
                      type="button"
                      onClick={() => setEditAdminBrands([])}
                      className="text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      ล้างทั้งหมด
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {brandOptions.map((b) => {
                    const checked = editAdminBrands.includes(b.slug);
                    return (
                      <button
                        key={b.slug}
                        type="button"
                        onClick={() =>
                          setEditAdminBrands((prev) =>
                            prev.includes(b.slug)
                              ? prev.filter((x) => x !== b.slug)
                              : [...prev, b.slug]
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer transition-all"
                        style={{
                          background: checked ? b.bg : 'transparent',
                          color: checked ? '#fff' : '#64748B',
                          borderColor: checked ? b.bg : '#CBD5E1',
                        }}
                      >
                        {checked && <Check size={12} />}
                        <span>{b.label}</span>
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-slate-400">
                  {editAdminBrands.length > 0
                    ? `เป็นแอดมินประจำแบรนด์ (${editAdminBrands.length} แบรนด์) — เห็นแชทและจัดการสิทธิ์ในแบรนด์ที่เลือกได้`
                    : 'หากไม่เลือกแบรนด์ใด จะเป็นสิทธิ์พนักงานทั่วไป'}
                </p>
              </div>
            </div>

            {/* Footer */}
            <div className="px-4 py-3 bg-slate-50/70 dark:bg-zinc-950/40 border-t border-slate-100 dark:border-zinc-800 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={async () => {
                  const id = editingUser.id;
                  setEditingUser(null);
                  await handleRevoke(id);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
              >
                <Trash2 size={13} />
                <span>{selectedBrandSlug !== 'all' ? 'ถอดจากแบรนด์' : 'ลบสิทธิ์'}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-xs font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-50 cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  onClick={handleSaveEditUser}
                  disabled={saving}
                  className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'กำลังบันทึก...' : 'บันทึกการแก้ไข'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
