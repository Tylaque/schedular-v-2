import { fitLogo, type LogoInfo } from "@/lib/logo";

/** A project's logo at its own shape, no bigger than the space given or the box it is in. */
export default function CompanyLogo({ logo, company, maxWidth = 180, maxHeight = 48, className = "" }: {
  logo: LogoInfo | null | undefined; company: string; maxWidth?: number; maxHeight?: number; className?: string;
}) {
  if (!logo) return null;
  const size = fitLogo(logo, maxWidth, maxHeight);
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={logo.src} alt={company} width={size.width} height={size.height} style={{ width: size.width, maxWidth: "100%", height: "auto" }} className={`block shrink-0 rounded-md ${className}`} />;
}
