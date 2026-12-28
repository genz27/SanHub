'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSession } from 'next-auth/react';
import {
  LayoutDashboard,
  Users,
  ArrowLeft,
  Menu,
  X,
  Megaphone,
  Globe,
  Image,
  ScanText,
  Video,
  BarChart3,
  History,
  Ticket,
  UserPlus,
} from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Brand } from '@/components/ui/brand';
import { cn } from '@/lib/utils';
import { useSiteConfig } from '@/components/providers/site-config-provider';
import type { UserRole } from '@/types';

interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  exact?: boolean;
  roles: UserRole[]; // 哪些角色可以看到这个菜单
}

const navGroups: Array<{ label: string; items: NavItem[] }> = [
  {
    label: '总览',
    items: [
      { href: '/admin', label: '概览', icon: LayoutDashboard, exact: true, roles: ['admin', 'moderator'] },
      { href: '/admin/stats', label: '数据统计', icon: BarChart3, roles: ['admin', 'moderator'] },
    ],
  },
  {
    label: '运营',
    items: [
      { href: '/admin/users', label: '用户管理', icon: Users, roles: ['admin', 'moderator'] },
      { href: '/admin/generations', label: '生成记录', icon: History, roles: ['admin'] },
    ],
  },
  {
    label: '渠道',
    items: [
      { href: '/admin/image-channels', label: '图像渠道', icon: Image, roles: ['admin'] },
      { href: '/admin/video-channels', label: '视频渠道', icon: Video, roles: ['admin'] },
      { href: '/admin/language-channels', label: '语言模型渠道', icon: ScanText, roles: ['admin'] },
    ],
  },
  {
    label: '积分',
    items: [
      { href: '/admin/redemption', label: '卡密管理', icon: Ticket, roles: ['admin', 'moderator'] },
      { href: '/admin/invites', label: '邀请码', icon: UserPlus, roles: ['admin'] },
    ],
  },
  {
    label: '站点',
    items: [
      { href: '/admin/site', label: '网站配置', icon: Globe, roles: ['admin'] },
      { href: '/admin/announcement', label: '公告管理', icon: Megaphone, roles: ['admin'] },
    ],
  },
];

export function AdminSidebar() {
  const pathname = usePathname();
  const { data: session } = useSession();
  const drawer = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    drawer.current?.close();
  }, [pathname]);
  useEffect(() => {
    const media = matchMedia('(min-width: 1024px)');
    const close = () => { if (media.matches) drawer.current?.close(); };
    media.addEventListener('change', close);
    return () => media.removeEventListener('change', close);
  }, []);
  const siteConfig = useSiteConfig();
  
  const userRole = session?.user?.role || 'user';
  const filteredNavGroups = navGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => item.roles.includes(userRole)),
    }))
    .filter((group) => group.items.length > 0);

  const isActive = (href: string, exact?: boolean) => {
    if (exact) return pathname === href;
    return pathname.startsWith(href);
  };

  const content = (
    <>
      <div className="flex items-center justify-between gap-2 px-5 py-5">
        <Brand name={siteConfig.siteName} />
        <button className="app-icon lg:!hidden" aria-label="关闭菜单" onClick={() => drawer.current?.close()}><X size={18} /></button>
      </div>
      <nav aria-label="后台导航" className="flex-1 space-y-4 overflow-y-auto px-3 pb-5 pt-2">
        {filteredNavGroups.map((group) => (
          <div key={group.label} className="space-y-1">
            <p className="px-3 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {group.label}
            </p>
            {group.items.map((item) => {
              const active = isActive(item.href, item.exact);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => drawer.current?.close()}
                  className={cn(
                    'flex items-center gap-3 rounded-xl px-3 py-2 transition-colors',
                    active
                      ? 'bg-foreground text-background'
                      : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground'
                  )}
                >
                  <item.icon className="h-4 w-4" />
                  <span className="text-sm font-medium">{item.label}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="border-t border-white/10 p-3">
        <Link href="/create" className="app-secondary w-full"><ArrowLeft size={16} />返回创作</Link>
      </div>
    </>
  );

  return (
    <>
      <header className="fixed inset-x-0 top-0 z-40 flex h-16 items-center justify-between gap-4 border-b bg-[#0c0c0c] px-4 lg:hidden">
        <Brand name={siteConfig.siteName} />
        <button className="app-icon" aria-label="打开后台菜单" onClick={() => drawer.current?.showModal()}>
          <Menu size={18} />
        </button>
      </header>
      <dialog ref={drawer} aria-label="管理后台" className="m-0 h-dvh max-h-none w-72 max-w-[90vw] border-r bg-[#101010] p-0 text-foreground backdrop:bg-black/70"
        onClick={event => { if (event.target === event.currentTarget) drawer.current?.close(); }}>
        <div className="flex h-full flex-col">{content}</div>
      </dialog>
      <aside className="app-panel sticky top-4 ml-4 mt-4 hidden h-[calc(100dvh-2rem)] w-[228px] flex-none flex-col lg:flex">
        {content}
      </aside>
    </>
  );
}
