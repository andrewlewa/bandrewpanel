import {
  Activity,
  Archive,
  Boxes,
  Clock3,
  Database,
  FileText,
  FolderOpen,
  Gauge,
  Globe2,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  Mail,
  MailOpen,
  Network,
  Package,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  Terminal,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { Role } from '@bpanel/shared';

export interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  end?: boolean;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export type PageArchetype = 'overview' | 'index' | 'detail' | 'workbench' | 'monitor' | 'settings';

export const pageArchetypes: Record<string, PageArchetype> = {
  dashboard: 'overview',
  accounts: 'index',
  'account-detail': 'detail',
  nodes: 'index',
  packages: 'index',
  resellers: 'index',
  files: 'workbench',
  domains: 'index',
  dns: 'workbench',
  mail: 'index',
  webmail: 'workbench',
  databases: 'index',
  ssl: 'index',
  cron: 'index',
  apps: 'index',
  wordpress: 'index',
  developer: 'workbench',
  backups: 'index',
  ftp: 'index',
  security: 'monitor',
  monitoring: 'monitor',
  services: 'monitor',
  audit: 'monitor',
  settings: 'settings',
  profile: 'settings',
};

export function navigationFor(role: Role): NavGroup[] {
  if (role === 'admin') {
    return [
      {
        label: 'Overview',
        items: [{ label: 'Dashboard', to: '/dashboard', icon: LayoutDashboard }],
      },
      {
        label: 'Fleet',
        items: [
          { label: 'Nodes', to: '/nodes', icon: Server },
          { label: 'Monitoring', to: '/monitoring', icon: Activity },
          { label: 'Services', to: '/services', icon: Gauge },
        ],
      },
      {
        label: 'Customers',
        items: [
          { label: 'Accounts', to: '/accounts', icon: Users },
          { label: 'Packages', to: '/packages', icon: Package },
          { label: 'Resellers', to: '/resellers', icon: Boxes },
        ],
      },
      {
        label: 'Hosting',
        items: [
          { label: 'DNS', to: '/dns', icon: Globe2 },
          { label: 'Email', to: '/mail', icon: Mail },
          { label: 'Webmail', to: '/webmail', icon: MailOpen },
          { label: 'Databases', to: '/databases', icon: Database },
          { label: 'WordPress', to: '/wordpress', icon: Globe2 },
          { label: 'Backups', to: '/backups', icon: Archive },
        ],
      },
      {
        label: 'Security',
        items: [
          { label: 'Security Center', to: '/security', icon: ShieldCheck },
          { label: 'Audit Log', to: '/audit', icon: ScrollText },
        ],
      },
      {
        label: 'Settings',
        items: [
          { label: 'Settings', to: '/settings', icon: Settings },
          { label: 'Developer', to: '/developer', icon: Terminal },
          { label: 'API & Tokens', to: '/profile', icon: KeyRound },
        ],
      },
    ];
  }

  if (role === 'reseller') {
    return [
      { label: 'Overview', items: [{ label: 'Dashboard', to: '/dashboard', icon: LayoutDashboard }] },
      {
        label: 'Customers',
        items: [
          { label: 'Accounts', to: '/accounts', icon: Users },
          { label: 'Packages', to: '/packages', icon: Package },
        ],
      },
      {
        label: 'Hosting',
        items: [
          { label: 'DNS', to: '/dns', icon: Globe2 },
          { label: 'Backups', to: '/backups', icon: Archive },
        ],
      },
      { label: 'Account', items: [{ label: 'Profile', to: '/profile', icon: KeyRound }] },
    ];
  }

  return [
    { label: 'Overview', items: [{ label: 'Dashboard', to: '/dashboard', icon: LayoutDashboard }] },
    {
      label: 'Hosting',
      items: [
        { label: 'File Manager', to: '/files', icon: FolderOpen },
        { label: 'Domains', to: '/domains', icon: Globe2 },
        { label: 'DNS Zone', to: '/dns', icon: Network },
        { label: 'Email', to: '/mail', icon: Mail },
        { label: 'Webmail', to: '/webmail', icon: MailOpen },
        { label: 'Databases', to: '/databases', icon: Database },
        { label: 'SSL / TLS', to: '/ssl', icon: ShieldCheck },
        { label: 'Cron Jobs', to: '/cron', icon: Clock3 },
        { label: 'Applications', to: '/apps', icon: HardDrive },
        { label: 'WordPress', to: '/wordpress', icon: Globe2 },
        { label: 'Developer', to: '/developer', icon: Terminal },
        { label: 'Backups', to: '/backups', icon: Archive },
        { label: 'FTP / SFTP', to: '/ftp', icon: FileText },
        { label: 'Monitoring', to: '/monitoring', icon: Activity },
      ],
    },
    {
      label: 'Security',
      items: [{ label: 'Security', to: '/security', icon: ShieldCheck }],
    },
    { label: 'Account', items: [{ label: 'Profile & Security', to: '/profile', icon: KeyRound }] },
  ];
}

export const pageTitles: Record<string, string> = {
  dashboard: 'Dashboard',
  accounts: 'Accounts',
  nodes: 'Nodes',
  packages: 'Packages',
  resellers: 'Resellers',
  files: 'File Manager',
  domains: 'Domains',
  dns: 'DNS',
  mail: 'Email',
  webmail: 'Webmail',
  databases: 'Databases',
  ssl: 'SSL / TLS',
  cron: 'Cron Jobs',
  apps: 'Applications',
  backups: 'Backups',
  ftp: 'FTP / SFTP',
  security: 'Security Center',
  monitoring: 'Monitoring',
  audit: 'Audit Log',
  settings: 'Settings',
  profile: 'Profile',
  services: 'Services',
  wordpress: 'WordPress',
  developer: 'Developer tools',
};
