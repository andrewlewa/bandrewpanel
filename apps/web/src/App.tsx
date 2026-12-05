import { useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from './lib/auth';
import { usePublicBranding } from './lib/use-branding';
import { applyBrandingFavicon } from './lib/favicon';
import { Shell } from './components/shell';
import { LoginPage } from './pages/login';
import { DashboardPage } from './pages/dashboard';
import { AccountsPage } from './pages/accounts';
import { AccountDetailPage } from './pages/account-detail';
import { NodesPage } from './pages/nodes';
import { PackagesPage } from './pages/packages';
import { FilesPage } from './pages/files';
import { DomainsPage } from './pages/domains';
import { DnsPage } from './pages/dns';
import { MailPage } from './pages/mail';
import { WebmailPage } from './pages/webmail';
import { DatabasesPage } from './pages/databases';
import { SslPage } from './pages/ssl';
import { CronPage } from './pages/cron';
import { AppsPage } from './pages/apps';
import { BackupsPage } from './pages/backups';
import { FtpPage } from './pages/ftp';
import { SecurityPage } from './pages/security';
import { MonitoringPage } from './pages/monitoring';
import { AuditPage } from './pages/audit';
import { SettingsPage } from './pages/settings';
import { ProfilePage } from './pages/profile';
import { ResellersPage } from './pages/resellers';
import { ServicesPage } from './pages/services';
import { WordpressPage } from './pages/wordpress';
import { DeveloperPage } from './pages/developer';
import { NotFoundPage } from './pages/not-found';

function Splash() {
  return (
    <div className="grid min-h-screen place-items-center bg-background">
      <div className="flex flex-col items-center gap-3">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
        <p className="text-xs text-muted">Loading your panel…</p>
      </div>
    </div>
  );
}

function Protected() {
  const { session, loading } = useAuth();
  if (loading) return <Splash />;
  if (!session) return <Navigate to="/login" replace />;
  return <Shell />;
}

function BrandingFavicon() {
  const { data, isSuccess } = usePublicBranding();
  useEffect(() => {
    if (isSuccess) applyBrandingFavicon(data?.logo_url);
  }, [data?.logo_url, isSuccess]);
  return null;
}

export function App() {
  return (
    <>
      <BrandingFavicon />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<Protected />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/accounts" element={<AccountsPage />} />
          <Route path="/accounts/:id" element={<AccountDetailPage />} />
          <Route path="/nodes" element={<NodesPage />} />
          <Route path="/packages" element={<PackagesPage />} />
          <Route path="/resellers" element={<ResellersPage />} />
          <Route path="/files" element={<FilesPage />} />
          <Route path="/domains" element={<DomainsPage />} />
          <Route path="/dns" element={<DnsPage />} />
          <Route path="/mail" element={<MailPage />} />
          <Route path="/webmail" element={<WebmailPage />} />
          <Route path="/databases" element={<DatabasesPage />} />
          <Route path="/ssl" element={<SslPage />} />
          <Route path="/cron" element={<CronPage />} />
          <Route path="/apps" element={<AppsPage />} />
          <Route path="/wordpress" element={<WordpressPage />} />
          <Route path="/developer" element={<DeveloperPage />} />
          <Route path="/backups" element={<BackupsPage />} />
          <Route path="/ftp" element={<FtpPage />} />
          <Route path="/security" element={<SecurityPage />} />
          <Route path="/monitoring" element={<MonitoringPage />} />
          <Route path="/services" element={<ServicesPage />} />
          <Route path="/audit" element={<AuditPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </>
  );
}
