'use client';

import {
  TASK_STATUS_LIST,
  TASK_STATUS_META,
  type TaskStatus,
} from '../lib/api';

export function StatusBadgeDropdown({
  value,
  disabled,
  onChange,
}: {
  value: TaskStatus;
  disabled?: boolean;
  onChange: (nextStatus: TaskStatus) => void;
}) {
  const meta = TASK_STATUS_META[value];

  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as TaskStatus)}
      aria-label="Task status"
      className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium capitalize outline-none transition disabled:cursor-not-allowed disabled:opacity-60 ${meta.badgeClass}`}
    >
      {TASK_STATUS_LIST.map((status) => (
        <option
          key={status}
          value={status}
          className="bg-slate-900 text-slate-100"
        >
          {TASK_STATUS_META[status].label}
        </option>
      ))}
    </select>
  );
}
