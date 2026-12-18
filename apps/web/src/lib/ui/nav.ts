import type { UserRole } from '@clt/shared';
import { hasCapability, hasCenterCapability } from '$lib/capabilities';
import { messages } from '../i18n/messages';

/**
 * One list of center destinations, shared by the Sidebar and the command palette.
 *
 * Both surfaces used to keep their own idea of who may see what — the palette a role array
 * per command, the sidebar a role block around five links — so a capability change could
 * leave one of them stale and no test would notice. Now the capability is named once per
 * destination, next to the route, and both render whatever `visibleNav` returns.
 *
 * `canUse` is written per item with a literal capability because `gate-parity.test.ts`
 * reads gates from source and refuses a capability it cannot resolve.
 */
export interface NavItem {
  id: string;
  route: string;
  /** Sidebar label, from the message catalog so it stays i18n-ready. */
  label: string;
  /** Command-palette title. */
  title: string;
  shortcut?: string;
  /** Distinguishes the primary action and the trailing settings section. */
  emphasis?: 'primary' | 'section';
  /** Whether the palette offers this destination; the sidebar shows every item. */
  inPalette: boolean;
  canUse: (callerRole: UserRole) => boolean;
}

export const CENTER_NAV: NavItem[] = [
  {
    id: 'new-entry',
    route: '/entries/new',
    label: messages.menu.newEntry,
    title: 'New Payment Entry',
    shortcut: 'N',
    emphasis: 'primary',
    inPalette: true,
    canUse: (callerRole) => hasCenterCapability(callerRole, 'entry.create'),
  },
  {
    id: 'dashboard',
    route: '/dashboard',
    label: messages.menu.dashboard,
    title: 'Dashboard',
    inPalette: true,
    canUse: (callerRole) => hasCenterCapability(callerRole, 'entry.read_own'),
  },
  {
    id: 'pending',
    route: '/pending',
    label: messages.menu.pending,
    title: 'Pending Dues',
    shortcut: 'P',
    inPalette: true,
    canUse: (callerRole) => hasCenterCapability(callerRole, 'entry.create'),
  },
  {
    id: 'expenses',
    route: '/expenses',
    label: messages.menu.expenses,
    title: 'Expenses',
    shortcut: 'E',
    inPalette: true,
    canUse: (callerRole) => hasCenterCapability(callerRole, 'entry.create'),
  },
  {
    id: 'ledger',
    route: '/ledger',
    label: messages.menu.ledger,
    title: 'Ledger',
    shortcut: 'L',
    inPalette: true,
    canUse: (callerRole) => hasCenterCapability(callerRole, 'entry.read_own'),
  },
  {
    id: 'students',
    route: '/students',
    label: messages.menu.students,
    title: 'Students',
    shortcut: 'U',
    inPalette: true,
    canUse: (callerRole) => hasCenterCapability(callerRole, 'entry.create'),
  },
  {
    id: 'reports',
    route: '/reports',
    label: messages.menu.reports,
    title: 'Monthly Reports',
    shortcut: 'R',
    inPalette: true,
    canUse: (callerRole) => hasCenterCapability(callerRole, 'report.read'),
  },
  {
    id: 'settlements',
    route: '/settlements',
    label: messages.menu.settlements,
    title: 'Settlements & Payables',
    shortcut: 'S',
    inPalette: true,
    canUse: (callerRole) => hasCenterCapability(callerRole, 'settlement.read'),
  },
  {
    id: 'reconcile',
    route: '/reconcile',
    label: messages.menu.reconcile,
    title: 'Reconciliation',
    inPalette: true,
    canUse: (callerRole) => hasCenterCapability(callerRole, 'reconcile.read'),
  },
  {
    id: 'admin',
    route: '/admin',
    label: messages.menu.admin,
    title: 'Admin',
    inPalette: false,
    canUse: (callerRole) => hasCenterCapability(callerRole, 'settings.manage'),
  },
  {
    id: 'admin-settings',
    route: '/admin/settings',
    label: messages.menu.settings,
    title: 'Admin Settings',
    emphasis: 'section',
    inPalette: true,
    canUse: (callerRole) => hasCenterCapability(callerRole, 'settings.manage'),
  },
  // Head-office (franchisor) read-only destinations. The capability is held only by
  // the franchisor role, so no center role or the seat sees these links (Plan 027 §5).
  {
    id: 'franchisor-overview',
    route: '/franchisor',
    label: messages.menu.franchisorOverview,
    title: messages.menu.franchisorOverview,
    inPalette: true,
    canUse: (callerRole) => hasCapability(callerRole, 'franchisor.view'),
  },
  {
    id: 'franchisor-students',
    route: '/franchisor/students',
    label: messages.menu.franchisorStudents,
    title: messages.menu.franchisorStudents,
    inPalette: true,
    canUse: (callerRole) => hasCapability(callerRole, 'franchisor.view'),
  },
  {
    id: 'franchisor-commission',
    route: '/franchisor/commission',
    label: messages.menu.franchisorCommission,
    title: messages.menu.franchisorCommission,
    inPalette: true,
    canUse: (callerRole) => hasCapability(callerRole, 'franchisor.view'),
  },
  {
    id: 'franchisor-access-log',
    route: '/franchisor/access-log',
    label: messages.menu.franchisorAccessLog,
    title: messages.menu.franchisorAccessLog,
    inPalette: true,
    canUse: (callerRole) => hasCapability(callerRole, 'franchisor.view'),
  },
];

/** The center destinations this role may reach, in sidebar order. */
export function visibleNav(role: UserRole): NavItem[] {
  return CENTER_NAV.filter((item) => item.canUse(role));
}
