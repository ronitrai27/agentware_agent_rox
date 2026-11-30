import Link from "next/link";

/** The Rox mark (same as public/brand/rox-logo.svg): three stacked bars and a status dot. */
export function RoxMark({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 36 48"
      role="img"
      aria-label="Rox"
      width="21"
      height="28"
      fill="#14532D"
    >
      <path d="M0 7.5H30L36 13.5V16.5H5Q0 16.5 0 11.5V7.5Z" />
      <path d="M0 28.5H30L36 22.5V19.5H5Q0 19.5 0 24.5V28.5Z" />
      <path d="M12 31.5H22L28 37.5V40.5H17Q12 40.5 12 35.5V31.5Z" />
      <rect x="30.5" y="34.5" width="5.5" height="6" rx="1.5" />
    </svg>
  );
}

const LINKS = [
  { label: "Product", href: "#product" },
  { label: "Integrations", href: "#integrations" },
  { label: "Contact", href: "#contact" },
];

export function SiteHeader() {
  return (
    <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
      <Link href="/web" className="flex items-center gap-2 text-ink">
        <RoxMark />
        <span className="font-serif text-xl font-semibold tracking-tight">
          rox
        </span>
      </Link>

      <nav aria-label="Primary" className="hidden items-center gap-8 sm:flex">
        {LINKS.map((link) => (
          <a
            key={link.label}
            href={link.href}
            className="text-sm text-ink transition-colors hover:text-ink-soft"
          >
            {link.label}
          </a>
        ))}
      </nav>

      <div className="flex items-center gap-2">
        <Link
          href="/auth"
          className="border border-ink/40 px-4 py-2 text-sm text-ink transition-colors hover:bg-ink/5"
        >
          Sign in
        </Link>
        <Link
          href="/auth"
          className="hidden border border-ink bg-ink px-4 py-2 text-sm text-paper transition-opacity hover:opacity-90 sm:inline-block"
        >
          Judge mode
        </Link>
      </div>
    </header>
  );
}
