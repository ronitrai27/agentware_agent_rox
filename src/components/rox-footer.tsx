import { RoxMark } from "./site-header";
import { ViaductScene } from "./viaduct-scene";

const NAV = [
  { label: "Product", href: "#product" },
  { label: "Guardrails", href: "#" },
  { label: "Integrations", href: "#integrations" },
  { label: "Audit trail", href: "#" },
  { label: "Trap pack", href: "#" },
  { label: "Docs", href: "#" },
  { label: "Judge mode", href: "/auth" },
  { label: "GitHub", href: "#" },
];

export function RoxFooter() {
  return (
    <footer className="footer" id="contact">
      <ViaductScene />

      <div className="footer__content">
        <RoxMark className="footer__mark" />

        <p className="footer__brand">
          <a href="/web" aria-label="Rox home">
            rox
          </a>
        </p>

        <p className="footer__tagline">
          Built to run overnight. Reproduces real failures, audits every change,
          and closes the loop across your stack.
        </p>

        <nav className="footer__nav" aria-label="Footer">
          <ul>
            {NAV.map((item) => (
              <li key={item.label}>
                <a href={item.href}>{item.label}</a>
              </li>
            ))}
          </ul>
        </nav>

        <p className="footer__copy">
          © <span suppressHydrationWarning>{new Date().getFullYear()}</span> Rox
        </p>
      </div>
    </footer>
  );
}
