import React, { useEffect, useState, lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { supabase } from './lib/supabase';
import AdminLayout from './components/AdminLayout';

const Login = lazy(() => import('./pages/Login'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Requests = lazy(() => import('./pages/Requests'));
const Employees = lazy(() => import('./pages/Employees'));
const Holidays = lazy(() => import('./pages/Holidays'));
const ShippingCalendar = lazy(() => import('./pages/ShippingCalendar'));
const History = lazy(() => import('./pages/History'));
const Tasks = lazy(() => import('./pages/Tasks'));
const TaskDetail = lazy(() => import('./pages/TaskDetail'));
const Notifications = lazy(() => import('./pages/Notifications'));
const TaskLogs = lazy(() => import('./pages/TaskLogs'));
const BackupCenter = lazy(() => import('./pages/BackupCenter'));
const Profile = lazy(() => import('./pages/Profile'));
const ContentCalendar = lazy(() => import('./pages/ContentCalendar'));
const BrandResponsibilities = lazy(() => import('./pages/BrandResponsibilities'));
const TeamManagement = lazy(() => import('./pages/TeamManagement'));
const AppDownload = lazy(() => import('./pages/AppDownload'));
const PIRecord = lazy(() => import('./pages/PIRecord'));
const ContactInquiries = lazy(() => import('./pages/ContactInquiries'));
const ChatInbox = lazy(() => import('./pages/ChatInbox'));
const ChatSettings = lazy(() => import('./pages/ChatSettings'));
const AppReleaseManagement = lazy(() => import('./pages/AppReleaseManagement'));

import { fetchMe } from './services/adminApi';
import { clearQueryCache } from './lib/queryCache';
import { queryClient } from './lib/queryClient';

import PrivacyPolicy from './pages/legal/PrivacyPolicy';
import TermsOfService from './pages/legal/TermsOfService';
import DataCollection from './pages/legal/DataCollection';
import DataDeletion from './pages/legal/DataDeletion';
import { useRef } from 'react';

function RequireAuth({ children }: { children: React.ReactNode }) {
  const [checking, setChecking] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [hasProfile, setHasProfile] = useState(false);
  const currentUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    async function checkUser(force = false) {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        setAuthenticated(false);
        setHasProfile(false);
        setChecking(false);
        currentUserIdRef.current = null;
        return;
      }
      setAuthenticated(true);

      if (!force && currentUserIdRef.current === session.user.id) {
        setChecking(false);
        return;
      }

      currentUserIdRef.current = session.user.id;

      try {
        await fetchMe();
        setHasProfile(true);
      } catch (err: any) {
        console.error('ไม่พบข้อมูลโปรไฟล์พนักงาน:', err);
        // หากเกิดข้อผิดพลาดจากเครือข่าย หรือ Server Offline (เช่น 502, Network Error)
        // เราจะไม่ดีดผู้ใช้ออกจากระบบ (เพื่อป้องกันไม่ให้ต้องล็อกอินใหม่ตอนรีสตาร์ท API)
        const isOfflineOrServerError =
          err.message?.includes('Network Error') ||
          err.message?.includes('status code 5') ||
          err.message?.includes('Request failed') ||
          (err.response && err.response.status >= 500);

        if (isOfflineOrServerError) {
          setHasProfile(true); // อนุญาตให้มีโปรไฟล์ไปก่อน ป้องกันการดีดไปหน้า Login
        } else {
          setHasProfile(false);
        }
      } finally {
        setChecking(false);
      }
    }

    void checkUser(true);

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        clearQueryCache();
        queryClient.clear();
        setAuthenticated(false);
        setHasProfile(false);
        setChecking(false);
        currentUserIdRef.current = null;
      } else if (event === 'SIGNED_IN') {
        if (session && session.user.id !== currentUserIdRef.current) {
          clearQueryCache();
          queryClient.clear();
          void checkUser(true);
        }
      } else if (!session) {
        setAuthenticated(false);
        setHasProfile(false);
        setChecking(false);
        currentUserIdRef.current = null;
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  if (checking) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: 'var(--text-gray)' }}>
        กำลังตรวจสอบสิทธิ์เข้าใช้งาน...
      </div>
    );
  }

  if (!authenticated || !hasProfile) {
    return <Navigate to="/login" replace />;
  }

  return children;
}

export default function App() {
  return (
    <Router>
      <Suspense
        fallback={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: 'var(--text-gray)' }}>
            กำลังโหลดข้อมูล...
          </div>
        }
      >
        <Routes>
          <Route path="/privacy-policy" element={<PrivacyPolicy />} />
          <Route path="/terms-of-service" element={<TermsOfService />} />
          <Route path="/data-collection" element={<DataCollection />} />
          <Route path="/data-deletion" element={<DataDeletion />} />
          <Route path="/login" element={<Login />} />
          {/* 🌟 จัดการซื้อ-ขาย (PI Record) เข้าถึงได้โดยไม่ต้องล็อกอิน (Public Access) */}
          <Route path="/pi-record" element={<PIRecord />} />

          {/* Standalone Omnichannel Chat Settings (without HR Studio Sidebar/Topbar) */}
          <Route
            path="/chat-settings"
            element={
              <RequireAuth>
                <ChatSettings />
              </RequireAuth>
            }
          />
          <Route
            path="/chat-settings/:tab"
            element={
              <RequireAuth>
                <ChatSettings />
              </RequireAuth>
            }
          />

          <Route
            path="/"
            element={
              <RequireAuth>
                <AdminLayout />
              </RequireAuth>
            }
          >
            <Route index element={<Navigate to="/dashboard" replace />} />
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="requests" element={<Requests />} />
            <Route path="employees" element={<Employees />} />
            <Route path="holidays" element={<Holidays />} />
            <Route path="shipping" element={<ShippingCalendar />} />
            <Route path="backups" element={<BackupCenter />} />
            <Route path="profile" element={<Profile />} />
            <Route path="daily-record" element={<Navigate to="/history" replace />} />
            <Route path="history" element={<History />} />
            <Route path="tasks" element={<Tasks />} />
			<Route path="sales-tasks" element={<Tasks workspace="sales" />} />
			<Route path="sales-tasks/:taskId" element={<TaskDetail workspace="sales" />} />
            <Route path="content-calendar" element={<ContentCalendar />} />
            <Route path="brand-responsibilities" element={<BrandResponsibilities />} />
            <Route path="teams" element={<TeamManagement />} />
            <Route path="tasks/:taskId" element={<TaskDetail />} />
            <Route path="task-logs" element={<TaskLogs />} />
            <Route path="notifications" element={<Notifications />} />
            <Route path="download-app" element={<AppDownload />} />
            <Route path="inquiries" element={<ContactInquiries />} />
            <Route path="chat-inbox" element={<ChatInbox />} />
            <Route path="app-release" element={<AppReleaseManagement />} />
          </Route>
        </Routes>
      </Suspense>
    </Router>
  );
}
