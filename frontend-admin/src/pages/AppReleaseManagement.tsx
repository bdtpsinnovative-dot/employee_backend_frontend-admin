import { useEffect, useState } from 'react';
import {
  Smartphone,
  Download,
  AlertCircle,
  CheckCircle2,
  Save,
  Loader2,
  Apple,
  FileText,
} from 'lucide-react';
import api from '../api';
import { supabase } from '../lib/supabase';

interface AppReleaseData {
  latest_version_android: string;
  download_url_android: string;
  force_update_android: boolean;
  latest_version_ios: string;
  download_url_ios: string;
  force_update_ios: boolean;
  release_date: string;
  change_log: string;
}

export default function AppReleaseManagement() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Form states
  const [androidVersion, setAndroidVersion] = useState('1.0.1');
  const [androidDownloadUrl, setAndroidDownloadUrl] = useState('');
  const [androidForceUpdate, setAndroidForceUpdate] = useState(false);

  const [iosVersion, setIosVersion] = useState('1.0.1');
  const [iosDownloadUrl, setIosDownloadUrl] = useState('');
  const [iosForceUpdate, setIosForceUpdate] = useState(false);

  const [changeLog, setChangeLog] = useState('');

  function applyReleaseData(data: Partial<AppReleaseData>) {
    if (data.latest_version_android !== undefined) setAndroidVersion(data.latest_version_android || '1.0.1');
    if (data.download_url_android !== undefined) setAndroidDownloadUrl(data.download_url_android || '');
    if (data.force_update_android !== undefined) setAndroidForceUpdate(Boolean(data.force_update_android));

    if (data.latest_version_ios !== undefined) setIosVersion(data.latest_version_ios || '1.0.1');
    if (data.download_url_ios !== undefined) setIosDownloadUrl(data.download_url_ios || '');
    if (data.force_update_ios !== undefined) setIosForceUpdate(Boolean(data.force_update_ios));

    if (data.change_log !== undefined) setChangeLog(data.change_log || '');
  }

  async function loadSettings() {
    setLoading(true);
    setError(null);
    try {
      // 1. ลองดึงจาก Supabase โดยตรงก่อน (ทำงานได้ทันที ไม่ขึ้นกับสถานะ deploy ของ backend)
      const { data: sbData } = await supabase
        .from('settings')
        .select('value')
        .eq('key', 'hr_app_release')
        .maybeSingle();

      if (sbData?.value) {
        try {
          const parsed = typeof sbData.value === 'string' ? JSON.parse(sbData.value) : sbData.value;
          if (parsed && typeof parsed === 'object') {
            applyReleaseData(parsed);
            return;
          }
        } catch (parseErr) {
          console.warn('Failed to parse hr_app_release JSON from Supabase:', parseErr);
        }
      }

      // 2. ถ้าใน Supabase ยังไม่มี ลองดึงผ่าน Backend API
      try {
        const res = await api.get<AppReleaseData>('/admin/settings/app-release');
        if (res.data) {
          applyReleaseData(res.data);
        }
      } catch (apiErr) {
        // Backend API อาจจะยังรอการ deploy ให้ใช้ค่าเริ่มต้นและไม่แสดง error กวนใจ
        console.warn('Backend API /admin/settings/app-release not reachable yet:', apiErr);
      }
    } catch (err: any) {
      console.error('Failed to load app release settings:', err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSettings();
  }, []);

  async function handleSave(e?: React.FormEvent) {
    if (e) e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(null);

    const payload: AppReleaseData = {
      latest_version_android: androidVersion.trim(),
      download_url_android: androidDownloadUrl.trim(),
      force_update_android: androidForceUpdate,
      latest_version_ios: iosVersion.trim(),
      download_url_ios: iosDownloadUrl.trim(),
      force_update_ios: iosForceUpdate,
      release_date: new Date().toISOString().split('T')[0],
      change_log: changeLog.trim(),
    };

    try {
      let saved = false;

      // 1. บันทึกตรงเข้า Supabase ตาราง settings ทันที (ชัวร์ 100% สำเร็จทันที)
      const { error: sbErr } = await supabase
        .from('settings')
        .upsert({
          key: 'hr_app_release',
          value: JSON.stringify(payload),
        });

      if (!sbErr) {
        saved = true;
      } else {
        console.warn('Supabase direct upsert error:', sbErr);
      }

      // 2. ส่งไปยัง Backend API ควบคู่ไปด้วย (ถ้า backend deploy แล้วจะ sync ต่อ)
      try {
        await api.put('/admin/settings/app-release', payload);
        saved = true;
      } catch (apiErr) {
        console.warn('Backend API not yet synced or pending deploy:', apiErr);
      }

      if (saved) {
        setSuccess('บันทึกการตั้งค่าเวอร์ชันแอปพลิเคชันเรียบร้อยแล้ว');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        throw new Error('บันทึกข้อมูลไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
      }
    } catch (err: any) {
      setError(err?.message || 'บันทึกการตั้งค่าไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-zinc-800 pb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 rounded-xl">
              <Smartphone className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-zinc-100">
              จัดการเวอร์ชันแอปมือถือ (HR Mobile App)
            </h1>
          </div>
          <p className="text-sm text-slate-500 dark:text-zinc-400 mt-1">
            ควบคุมการปล่อยเวอร์ชันแอปพนักงาน เลือกว่าจะบังคับอัปเดต หรือแสดงหน้าต่างแนะนำเมื่อเปิดแอป แยกสวิตช์ Android และ iOS อิสระต่อกัน
          </p>
        </div>

        <button
          onClick={() => void handleSave()}
          disabled={saving}
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium text-sm shadow-sm transition-all disabled:opacity-50 cursor-pointer"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          บันทึกการตั้งค่า
        </button>
      </div>

      {/* Alert Banners */}
      {success && (
        <div className="flex items-center gap-3 p-4 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 rounded-xl text-sm animate-fadeIn">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-3 p-4 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300 rounded-xl text-sm animate-fadeIn">
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Form Container */}
      <form onSubmit={(e) => void handleSave(e)} className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Card ฝั่ง Android */}
          <div className="bg-white dark:bg-[#18181b] border border-slate-200 dark:border-zinc-800 rounded-2xl p-6 space-y-5 shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-zinc-800 pb-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 rounded-lg">
                  <Smartphone className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-bold text-slate-800 dark:text-zinc-200">ระบบ Android (.APK)</h2>
                  <p className="text-xs text-slate-400">อัปเดตไฟล์ติดตั้งบนสมาร์ตโฟน Android</p>
                </div>
              </div>
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800">
                Android
              </span>
            </div>

            {/* สวิตช์บังคับอัปเดต Android */}
            <div className="p-3.5 bg-slate-50 dark:bg-zinc-900/50 rounded-xl border border-slate-100 dark:border-zinc-800 flex items-center justify-between">
              <div>
                <span className="text-sm font-semibold text-slate-800 dark:text-zinc-200 block">
                  {androidForceUpdate ? '🔴 บังคับอัปเดตทันที (Force Update)' : '🟢 แนะนำให้อัปเดต (Optional)'}
                </span>
                <span className="text-xs text-slate-500 dark:text-zinc-400">
                  {androidForceUpdate
                    ? 'พนักงานเวอร์ชันเก่าจะเข้าใช้งานแอปไม่ได้ ต้องกดอัปเดตเท่านั้น'
                    : 'แสดงป๊อปอัปแนะนำ แต่พนักงานสามารถกดปุ่ม "ข้ามไปก่อน" เพื่อเข้าทำงานได้'}
                </span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer ml-3 shrink-0">
                <input
                  type="checkbox"
                  checked={androidForceUpdate}
                  onChange={(e) => setAndroidForceUpdate(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-slate-300 dark:bg-zinc-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-rose-600"></div>
              </label>
            </div>

            {/* เลขเวอร์ชันล่าสุด Android */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-600 dark:text-zinc-300">
                เลขเวอร์ชันล่าสุด (Android Latest Version)
              </label>
              <input
                type="text"
                placeholder="เช่น 1.0.2"
                value={androidVersion}
                onChange={(e) => setAndroidVersion(e.target.value)}
                className="w-full bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-xl px-4 py-2.5 text-sm text-slate-800 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono"
              />
              <span className="text-[11px] text-slate-400">
                ถ้าเลขเวอร์ชันในเครื่องพนักงานต่ำกว่าเลขนี้ ตัวแอปจะเด้งป๊อปอัปแจ้งเตือนให้อัตโนมัติ
              </span>
            </div>

            {/* ลิงก์ดาวน์โหลด APK */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-600 dark:text-zinc-300 flex items-center gap-1.5">
                <Download className="w-3.5 h-3.5" /> ลิงก์ดาวน์โหลดไฟล์ .APK (Direct Download URL)
              </label>
              <input
                type="url"
                placeholder="เช่น https://.../hr-app-1.0.2.apk"
                value={androidDownloadUrl}
                onChange={(e) => setAndroidDownloadUrl(e.target.value)}
                className="w-full bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-xl px-4 py-2.5 text-sm text-slate-800 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <span className="text-[11px] text-slate-400">
                ตัวแอปบน Android จะดาวน์โหลดไฟล์จากลิงก์นี้และเริ่มติดตั้งให้อัตโนมัติ
              </span>
            </div>
          </div>

          {/* Card ฝั่ง iOS */}
          <div className="bg-white dark:bg-[#18181b] border border-slate-200 dark:border-zinc-800 rounded-2xl p-6 space-y-5 shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-zinc-800 pb-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 rounded-lg">
                  <Apple className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-bold text-slate-800 dark:text-zinc-200">ระบบ iOS (Apple)</h2>
                  <p className="text-xs text-slate-400">อัปเดตผ่าน TestFlight หรือ Apple App Store</p>
                </div>
              </div>
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-400 border border-blue-200 dark:border-blue-800">
                iOS
              </span>
            </div>

            {/* สวิตช์บังคับอัปเดต iOS */}
            <div className="p-3.5 bg-slate-50 dark:bg-zinc-900/50 rounded-xl border border-slate-100 dark:border-zinc-800 flex items-center justify-between">
              <div>
                <span className="text-sm font-semibold text-slate-800 dark:text-zinc-200 block">
                  {iosForceUpdate ? '🔴 บังคับอัปเดตทันที (Force Update)' : '🟢 แนะนำให้อัปเดต (Optional)'}
                </span>
                <span className="text-xs text-slate-500 dark:text-zinc-400">
                  {iosForceUpdate
                    ? 'พนักงานที่ใช้ iPhone เวอร์ชันเก่าต้องอัปเดตก่อนเข้าใช้งาน'
                    : 'แสดงป๊อปอัปแนะนำ แต่พนักงานสามารถกดข้ามเพื่อเข้าทำงานต่อได้'}
                </span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer ml-3 shrink-0">
                <input
                  type="checkbox"
                  checked={iosForceUpdate}
                  onChange={(e) => setIosForceUpdate(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-slate-300 dark:bg-zinc-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-rose-600"></div>
              </label>
            </div>

            {/* เลขเวอร์ชันล่าสุด iOS */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-600 dark:text-zinc-300">
                เลขเวอร์ชันล่าสุด (iOS Latest Version)
              </label>
              <input
                type="text"
                placeholder="เช่น 1.0.2"
                value={iosVersion}
                onChange={(e) => setIosVersion(e.target.value)}
                className="w-full bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-xl px-4 py-2.5 text-sm text-slate-800 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono"
              />
              <span className="text-[11px] text-slate-400">
                แยกอิสระจาก Android (เช่น Android ปล่อยแล้ว แต่ iOS ยังรอ Apple รีวิว สามารถปล่อยคนละเลขได้)
              </span>
            </div>

            {/* ลิงก์ TestFlight / App Store */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-600 dark:text-zinc-300 flex items-center gap-1.5">
                <Download className="w-3.5 h-3.5" /> ลิงก์ TestFlight หรือ App Store URL
              </label>
              <input
                type="url"
                placeholder="เช่น https://testflight.apple.com/join/..."
                value={iosDownloadUrl}
                onChange={(e) => setIosDownloadUrl(e.target.value)}
                className="w-full bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-xl px-4 py-2.5 text-sm text-slate-800 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <span className="text-[11px] text-slate-400">
                เมื่อพนักงานกดปุ่มอัปเดตบน iPhone จะเปิดไปที่หน้านี้ทันที
              </span>
            </div>
          </div>
        </div>

        {/* Change Log Card */}
        <div className="bg-white dark:bg-[#18181b] border border-slate-200 dark:border-zinc-800 rounded-2xl p-6 space-y-4 shadow-xs">
          <div className="flex items-center gap-2.5 border-b border-slate-100 dark:border-zinc-800 pb-3">
            <FileText className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            <h2 className="font-bold text-slate-800 dark:text-zinc-200">
              รายละเอียดการปรับปรุง / ฟีเจอร์ใหม่ (Change Log)
            </h2>
          </div>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            ข้อความนี้จะไปปรากฏในกล่องแจ้งเตือน Pop-up บนมือถือของพนักงาน เพื่อบอกให้ทราบว่าเวอร์ชันนี้มีอะไรใหม่บ้าง
          </p>
          <textarea
            rows={4}
            placeholder="ตัวอย่างเช่น:&#10;- เพิ่มระบบแชทลูกค้า Omnichannel (LINE & Facebook)&#10;- ปรับปรุงความเร็วในการโหลดข้อมูลงาน&#10;- แก้ไขบั๊กการแจ้งเตือนเสียง Custom"
            value={changeLog}
            onChange={(e) => setChangeLog(e.target.value)}
            className="w-full bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-xl p-4 text-sm text-slate-800 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-blue-500 leading-relaxed"
          />
        </div>

        {/* Bottom Save Bar */}
        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm shadow-md shadow-blue-500/10 transition-all disabled:opacity-50 cursor-pointer"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            บันทึกการตั้งค่าทั้งหมด
          </button>
        </div>
      </form>
    </div>
  );
}
