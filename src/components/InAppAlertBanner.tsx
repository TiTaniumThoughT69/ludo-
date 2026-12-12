import React from 'react';
import { motion } from 'motion/react';
import { Bell, MessageCircle, Wifi, X } from 'lucide-react';

export interface InAppAlertPayload {
  id: string;
  kind: 'typing' | 'online' | 'message';
  title: string;
  body: string;
}

interface InAppAlertBannerProps {
  alert: InAppAlertPayload | null;
  onDismiss: () => void;
  onPress?: () => void;
}

export const InAppAlertBanner: React.FC<InAppAlertBannerProps> = ({
  alert,
  onDismiss,
  onPress,
}) => {
  if (!alert) return null;

  const badgeClass =
    alert.kind === 'online'
      ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
      : alert.kind === 'typing'
      ? 'bg-indigo-500/20 border-indigo-400/40 text-indigo-300'
      : 'bg-amber-400/20 border-amber-300/40 text-amber-300';

  return (
    <motion.div
      key={alert.id}
      initial={{ opacity: 0, y: -14, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.2 }}
      className="fixed top-[max(0.75rem,env(safe-area-inset-top))] inset-x-3 mx-auto max-w-[400px] z-[80] pointer-events-auto"
    >
      <div
        onClick={() => {
          onPress?.();
        }}
        className={`flex items-center gap-3 px-3.5 py-2.5 rounded-2xl bg-[#141726]/95 backdrop-blur-xl border border-white/20 shadow-[0_12px_36px_rgba(0,0,0,0.65)] ${
          onPress ? 'cursor-pointer active:scale-[0.99] transition' : ''
        }`}
      >
        <div
          className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${badgeClass}`}
        >
          {alert.kind === 'online' ? (
            <Wifi className="w-4 h-4" />
          ) : alert.kind === 'typing' ? (
            <MessageCircle className="w-4 h-4 animate-pulse" />
          ) : (
            <Bell className="w-4 h-4" />
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="text-xs font-display font-bold text-white truncate">
            {alert.title}
          </div>
          <div className="text-[11px] text-slate-300 truncate">{alert.body}</div>
        </div>

        <button
          type="button"
          aria-label="Dismiss notification"
          onClick={(e) => {
            e.stopPropagation();
            onDismiss();
          }}
          className="w-7 h-7 rounded-full bg-white/10 hover:bg-white/20 text-slate-300 flex items-center justify-center shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </motion.div>
  );
};
