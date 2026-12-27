import { avatarTile } from "@/lib/design-tokens";
import { layoutLogoInitials } from "@/lib/logo-initials";

/** Coloured square with a project's logo initials. Decorative: the project name is always shown beside it. */
export default function ProjectBadge({ initials, color }: { initials: string; color: string }) {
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
