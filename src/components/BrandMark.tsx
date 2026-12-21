interface BrandMarkProps {
  className?: string;
}

export function BrandMark({ className = 'w-7 h-7' }: BrandMarkProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect width="32" height="32" rx="10" fill="#E05314" />
      <path
        d="M8.5 18.5C8.5 14.358 11.858 11 16 11C20.142 11 23.5 14.358 23.5 18.5H8.5Z"
        fill="#FAF7F2"
      />
      <rect x="7" y="20" width="18" height="2.4" rx="1.2" fill="#FAF7F2" />
      <circle cx="16" cy="8.5" r="1.7" fill="#FAF7F2" />
    </svg>
  );
}
