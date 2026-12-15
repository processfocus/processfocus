export function SidebarCountBadge({
  count,
  label,
}: {
  count: number
  label: string
}) {
  if (count === 0) return null

  return (
    <span
      aria-live="polite"
      aria-atomic="true"
      className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-blue-600 px-1.5 text-xs font-semibold text-white"
    >
      <span className="sr-only">{label}</span>
      <span aria-hidden="true">{count}</span>
    </span>
  )
}
