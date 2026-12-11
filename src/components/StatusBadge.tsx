import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Ban,
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  Hourglass,
  PlayCircle,
  Send,
  ShieldCheck,
  Sparkles,
  XCircle,
  type LucideIcon,
} from 'lucide-react';

export type AnyStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'ARCHIVED'
  | 'REJECTED'
  | 'UNPAID'
  | 'CHECKOUT_CREATED'
  | 'PROCESSING'
  | 'PAID'
  | 'FAILED'
  | 'EXPIRED'
  | 'GENERATED'
  | 'DISPATCHED_SIMULATED'
  | 'RESOLVED';

export type StatusKind = 'deal' | 'approval' | 'payment' | 'recovery';

export interface StatusBadgeProps {
  status: AnyStatus | (string & {});
  kind?: StatusKind;
  className?: string;
}

interface BadgeVisualConfig {
  label: string;
  Icon: LucideIcon;
  toneClasses: string;
}

const BASE_BADGE_MAP: Record<AnyStatus, BadgeVisualConfig> = {
  DRAFT: {
    label: 'Draft',
    Icon: FileText,
    toneClasses: 'bg-slate-100 text-slate-800 ring-slate-300',
  },
  PENDING_APPROVAL: {
    label: 'Pending Approval',
    Icon: Clock,
    toneClasses: 'bg-amber-50 text-amber-900 ring-amber-300',
  },
  APPROVED: {
    label: 'Approved',
    Icon: ShieldCheck,
    toneClasses: 'bg-green-50 text-green-800 ring-green-300',
  },
  IN_PROGRESS: {
    label: 'In Progress',
    Icon: PlayCircle,
    toneClasses: 'bg-blue-50 text-blue-800 ring-blue-300',
  },
  COMPLETED: {
    label: 'Completed',
    Icon: CheckCircle2,
    toneClasses: 'bg-green-50 text-green-800 ring-green-300',
  },
  ARCHIVED: {
    label: 'Archived',
    Icon: Archive,
    toneClasses: 'bg-slate-100 text-slate-700 ring-slate-300',
  },
  REJECTED: {
    label: 'Rejected',
    Icon: Ban,
    toneClasses: 'bg-red-50 text-red-800 ring-red-300',
  },
  UNPAID: {
    label: 'Unpaid',
    Icon: Clock,
    toneClasses: 'bg-slate-100 text-slate-800 ring-slate-300',
  },
  CHECKOUT_CREATED: {
    label: 'Checkout Created',
    Icon: CreditCard,
    toneClasses: 'bg-blue-50 text-blue-800 ring-blue-300',
  },
  PROCESSING: {
    label: 'Processing',
    Icon: Hourglass,
    toneClasses: 'bg-blue-50 text-blue-800 ring-blue-300',
  },
  PAID: {
    label: 'Paid',
    Icon: CheckCircle2,
    toneClasses: 'bg-green-50 text-green-800 ring-green-300',
  },
  FAILED: {
    label: 'Failed',
    Icon: XCircle,
    toneClasses: 'bg-red-50 text-red-800 ring-red-300',
  },
  EXPIRED: {
    label: 'Expired',
    Icon: AlertTriangle,
    toneClasses: 'bg-amber-50 text-amber-900 ring-amber-300',
  },
  GENERATED: {
    label: 'Recovery Drafted',
    Icon: Sparkles,
    toneClasses: 'bg-amber-50 text-amber-900 ring-amber-300',
  },
  DISPATCHED_SIMULATED: {
    label: 'Recovery Logged (Simulated)',
    Icon: Send,
    toneClasses: 'bg-blue-50 text-blue-800 ring-blue-300',
  },
  RESOLVED: {
    label: 'Recovered',
    Icon: CheckCircle2,
    toneClasses: 'bg-green-50 text-green-800 ring-green-300',
  },
};

function resolveBadgeConfig(
  status: string,
  kind?: StatusKind
): BadgeVisualConfig {
  const mapped = BASE_BADGE_MAP[status as AnyStatus];
  if (mapped) {
    if (status === 'FAILED' && kind === 'payment') {
      return {
        ...mapped,
        label: 'Payment Failed',
      };
    }
    return mapped;
  }

  return {
    label: status.replace(/_/g, ' '),
    Icon: AlertCircle,
    toneClasses: 'bg-slate-100 text-slate-800 ring-slate-300',
  };
}

export function StatusBadge({ status, kind, className }: StatusBadgeProps) {
  const { label, Icon, toneClasses } = resolveBadgeConfig(status, kind);

  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${toneClasses}${className ? ` ${className}` : ''}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
