import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Bell,
  ChevronRight,
  Command,
  LogOut,
  Menu,
  Moon,
  Search,
  Server,
  ShieldAlert,
  Sun,
  UserRound,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';
import { cn, initials, relativeTime, statusTone } from '../lib/utils';
import { navigationFor, pageArchetypes, pageTitles } from './nav';
import { BrandLogo } from './brand';
import { Badge, Button, Dot, Modal, Tooltip } from './ui';

interface Notification {
  id: string;
  severity: string;
  title: string;
  body: string | null;
  read_at: string | null;
  created_at: string;
}

interface NodeLite {
  id: string;
  name: string;
  status: string;
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { session } = useAuth();
  const role = session?.user.role ?? 'client';
  const groups = useMemo(() => navigationFor(role), [role]);
  const { data: nodes } = useQuery({
    queryKey: ['nodes', 'sidebar'],
    queryFn: () => api<{ items: NodeLite[] }>('/nodes'),
    enabled: Boolean(session) && role === 'admin',
    refetchInterval: 60_000,
  });
  const online = nodes?.items.filter((n) => n.status === 'online').length ?? 0;
  const total = nodes?.items.length ?? 0;

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center gap-2.5 border-b border-border px-5">
        <BrandLogo src={session?.branding.logo_url} name={session?.branding.panel_name} size={32} showWordmark={session?.branding.show_wordmark !== false} />
      </div>
      <nav className="flex-1 overflow-y-auto px-3 py-4">
        {groups.map((group) => (
          <div key={group.label} className="mb-5">
            <p className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-soft">{group.label}</p>
            <div className="space-y-0.5">
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cn(
                      'group flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[13px] font-medium transition-colors',
                      isActive ? 'bg-[var(--sidebar-active)] text-primary' : 'text-muted hover:bg-surface-2 hover:text-foreground',
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <item.icon className={cn('h-[17px] w-[17px] shrink-0', isActive ? 'text-primary' : 'text-muted-soft group-hover:text-foreground')} strokeWidth={1.8} />
                      <span className="truncate">{item.label}</span>
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>
      <div className="border-t border-border p-3">
        {role === 'admin' && (
          <div className="mb-2 rounded-xl border border-border bg-surface-2/60 px-3 py-2.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
                <Server className="h-3.5 w-3.5" /> Fleet
              </span>
              <Badge tone={online === total && total > 0 ? 'success' : total === 0 ? 'neutral' : 'warning'} dot>
                {online}/{total} online
              </Badge>
            </div>
          </div>
        )}
        <div className="flex items-center gap-2.5 rounded-xl px-2 py-1.5">
          <div className="grid h-8 w-8 place-items-center rounded-lg bg-primary-soft text-[11px] font-semibold text-primary">
            {initials(session?.user.full_name ?? session?.user.username)}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12px] font-medium">{session?.user.full_name ?? session?.user.username}</p>
            <p className="truncate text-[10px] capitalize text-muted">{session?.user.role}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { session } = useAuth();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const items = useMemo(() => {
    const nav = navigationFor(session?.user.role ?? 'client').flatMap((g) => g.items);
    const q = query.toLowerCase();
    return nav.filter((i) => i.label.toLowerCase().includes(q) || i.to.includes(q));
  }, [session?.user.role, query]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActive(0);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive((a) => Math.min(items.length - 1, a + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive((a) => Math.max(0, a - 1));
      } else if (e.key === 'Enter' && items[active]) {
        e.preventDefault();
        navigate(items[active]!.to);
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, items, active, navigate, onOpenChange]);

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Jump to" description="Search pages and tools" size="md">
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            placeholder="Type a page name…"
            className="h-11 w-full rounded-xl border border-border bg-surface-2 pl-10 pr-3 text-sm outline-none focus:border-primary/60 focus:ring-4 focus:ring-primary/10"
          />
        </div>
        <div className="max-h-72 space-y-0.5 overflow-y-auto">
          {items.map((item, i) => (
            <button
              key={item.to}
              onMouseEnter={() => setActive(i)}
              onClick={() => {
                navigate(item.to);
                onOpenChange(false);
              }}
              className={cn(
                'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition',
                i === active ? 'bg-primary-soft text-primary' : 'text-foreground hover:bg-surface-2',
              )}
            >
              <item.icon className="h-4 w-4" />
              <span className="flex-1">{item.label}</span>
              <ChevronRight className="h-3.5 w-3.5 opacity-40" />
            </button>
          ))}
          {!items.length && <p className="px-3 py-6 text-center text-sm text-muted">No pages match “{query}”.</p>}
        </div>
      </div>
    </Modal>
  );
}

export function Shell() {
  const { session, logout, impersonatedBy } = useAuth();
  const { resolved, toggle } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);

  const segments = location.pathname.split('/').filter(Boolean);
  const pageKey = segments[0] ?? 'dashboard';
  const pageTitle = pageTitles[pageKey] ?? 'Dashboard';
  const archetype = pageKey === 'accounts' && segments[1] ? 'detail' : pageArchetypes[pageKey] ?? 'index';

  const { data: notifications, refetch: refetchNotifications } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ items: Notification[]; unread: number }>('/me/notifications'),
    refetchInterval: 45_000,
  });

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  const markAllRead = async () => {
    await api('/me/notifications/read', { method: 'POST' });
    await refetchNotifications();
  };

  const returnToAdmin = async () => {
    await api('/auth/impersonation/stop', { method: 'POST' });
    window.location.href = '/dashboard';
  };

  return (
    <div className="min-h-full bg-background">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[248px] border-r border-border bg-[var(--sidebar)] lg:block">
        <SidebarContent />
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[270px] border-r border-border bg-[var(--sidebar)] shadow-2xl">
            <button className="absolute right-3 top-4 rounded-lg p-1.5 text-muted hover:bg-surface-2" onClick={() => setMobileOpen(false)} aria-label="Close menu">
              <X className="h-4 w-4" />
            </button>
            <SidebarContent onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      )}

      <div className="lg:pl-[248px]">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-border bg-[var(--background)]/85 px-4 backdrop-blur-xl lg:px-7">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </Button>
          <div className="hidden items-center gap-1.5 text-[13px] text-muted sm:flex">
            <span>{session?.branding.panel_name ?? 'BPanel'}</span>
            <ChevronRight className="h-3 w-3 opacity-50" />
            <span className="font-medium text-foreground">{pageTitle}</span>
          </div>
          <div className="flex-1" />
          <button
            onClick={() => setPaletteOpen(true)}
            className="group hidden h-9 items-center gap-2 rounded-lg border border-border bg-surface/60 px-3 text-[12px] text-muted transition hover:border-border-strong hover:text-foreground md:flex"
          >
            <Search className="h-3.5 w-3.5" />
            <span>Search…</span>
            <kbd className="ml-6 flex items-center gap-0.5 rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted-soft">
              <Command className="h-2.5 w-2.5" />K
            </kbd>
          </button>
          <Tooltip content={resolved === 'dark' ? 'Switch to light' : 'Switch to dark'}>
            <Button variant="ghost" size="icon" onClick={toggle} aria-label="Toggle theme">
              {resolved === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
          </Tooltip>
          <div className="relative">
            <Button variant="ghost" size="icon" onClick={() => setNotificationsOpen(true)} aria-label="Notifications">
              <Bell className="h-4 w-4" />
              {(notifications?.unread ?? 0) > 0 && (
                <span className="absolute right-1.5 top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-[9px] font-bold text-white">
                  {notifications!.unread > 9 ? '9+' : notifications!.unread}
                </span>
              )}
            </Button>
          </div>
          <div className="h-6 w-px bg-border" />
          <div className="flex items-center gap-2.5">
            <div className="hidden text-right sm:block">
              <p className="max-w-[140px] truncate text-[12px] font-medium">{session?.user.full_name ?? session?.user.username}</p>
              <p className="text-[10px] capitalize text-muted">{session?.user.role}</p>
            </div>
            <div className="grid h-8 w-8 place-items-center rounded-full bg-primary-soft text-[11px] font-semibold text-primary ring-1 ring-primary/20">
              {initials(session?.user.full_name ?? session?.user.username)}
            </div>
            <Button
              variant="ghost"
              size="icon"
              onClick={async () => {
                await logout();
                navigate('/login');
              }}
              aria-label="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </header>

        {session?.impersonating && (
          <div className="flex items-center justify-center gap-3 border-b border-warning/25 bg-warning-soft px-4 py-2 text-[12px] text-warning">
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>You are viewing this panel as a customer.</span>
            <button onClick={() => void returnToAdmin()} className="font-semibold underline underline-offset-2 hover:text-foreground">
              Return to admin
            </button>
          </div>
        )}

        <main data-page={pageKey} data-archetype={archetype} className="mx-auto w-full max-w-[1560px] px-4 py-6 lg:px-8 lg:py-8">
          <Outlet />
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <Modal
        open={notificationsOpen}
        onOpenChange={setNotificationsOpen}
        title="Notifications"
        description="System and account activity"
        footer={
          <Button variant="secondary" size="sm" onClick={() => void markAllRead()} disabled={!notifications?.unread}>
            Mark all as read
          </Button>
        }
      >
        <div className="space-y-2">
          {notifications?.items.length ? (
            notifications.items.map((n) => (
              <div key={n.id} className="rounded-xl border border-border bg-surface-2/50 p-3">
                <div className="flex items-start gap-2.5">
                  <Dot tone={statusTone(n.severity)} className="mt-1.5" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium">{n.title}</p>
                    {n.body && <p className="mt-0.5 text-xs text-muted">{n.body}</p>}
                    <p className="mt-1 text-[10px] text-muted-soft">{relativeTime(n.created_at)}</p>
                  </div>
                  {!n.read_at && <span className="h-2 w-2 rounded-full bg-primary" />}
                </div>
              </div>
            ))
          ) : (
            <div className="py-10 text-center text-sm text-muted">
              <UserRound className="mx-auto mb-2 h-6 w-6 opacity-40" />
              No notifications yet.
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
