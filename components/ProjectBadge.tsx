import { avatarTile } from "@/lib/design-tokens";
import { layoutLogoInitials } from "@/lib/logo-initials";
import CompanyLogo from "@/components/CompanyLogo";
import type { LogoInfo } from "@/lib/logo";

/** A project's logo, or a coloured square with its initials. Decorative: the project name is always shown beside it. */
export default function ProjectBadge({ initials, color, logo }: { initials: string; color: string; logo?: LogoInfo | null }) {
  if (logo) {
    return (
      // On phones no wider than the initials, so the project name keeps its room.
      <div data-testid="project-badge" aria-hidden="true" className="flex min-h-[56px] w-14 shrink-0 items-center justify-center sm:w-auto sm:min-w-[56px]">
        <CompanyLogo logo={logo} company="" maxWidth={88} maxHeight={56} />
      </div>
    );
  }
  const { lines, fontSize } = layoutLogoInitials(initials);
  return (
    <div
      data-testid="project-badge"
      aria-hidden="true"
      style={{
        ...avatarTile,
        flexDirection: "column",
        backgroundColor: color,
        fontSize,
        lineHeight: 1.2,
        whiteSpace: "nowrap",
        overflow: "hidden",
      }}
    >
      {lines.map((line, i) => (
        <span key={i}>{line}</span>
      ))}
    </div>
  );
}
