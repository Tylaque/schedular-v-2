"use client";

import { useState, useMemo, useRef } from "react";
import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Search, User, Users, CalendarClock, Trash2 } from "lucide-react";
import type { ProjectWithAdmins } from "@/lib/data/projects";
import {
  designTokens,
  dtScreenVars,
  pageTitleStyle,
  pageSubtitleStyle,
  cardTitleStyle,
  bodyTextStyle,
  metaTextStyle,
  primaryButton,
  primaryButtonHover,
  statusChip,
  statusDot,
} from "@/lib/design-tokens";
import DeleteProjectDialog from "@/components/DeleteProjectDialog";
import ProjectBadge from "@/components/ProjectBadge";
import { PlatformChip } from "@/components/shared/PlatformChip";
import type { PlatformKey } from "@/components/shared/PlatformChip";

type OwnerStatus = { connected: boolean; reason?: string | null } | null;

const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  active: "Active",
  paused: "Paused",
  closed: "Closed",
  archived: "Archived",
};

function StatusBadge({ status }: { status: string }) {
  return (
    <span style={statusChip(status)}>
      <span style={statusDot(status)} />
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

function MetaRow({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span
      className="dt-text-secondary"
      style={{ display: "inline-flex", alignItems: "center", gap: 6, ...metaTextStyle, color: undefined }}
    >
      {icon}
      {children}
    </span>
  );
}

function NewProjectButton() {
  const [hover, setHover] = useState(false);
  return (
    <Link
      href="/admin/projects/new"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={hover ? { ...primaryButton, ...primaryButtonHover } : primaryButton}
      className="shrink-0"
    >
      New project
    </Link>
  );
}

function platformStates(
  p: ProjectWithAdmins,
  ownerStatus: OwnerStatus,
  zoomPoolConfigured: boolean,
): { label: string; connected: boolean; platform: PlatformKey }[] {
  const teamsConnected = ownerStatus?.connected === true;
  const zoomConnected = zoomPoolConfigured;
  if (p.meetingPlatformPreference === "teams") {
    return [{ label: "Teams", connected: teamsConnected, platform: "teams" }];
  }
  if (p.meetingPlatformPreference === "zoom") {
    return [{ label: "Zoom", connected: zoomConnected, platform: "zoom" }];
  }
  return [
    { label: "Zoom", connected: zoomConnected, platform: "zoom" },
    { label: "Teams", connected: teamsConnected, platform: "teams" },
  ];
}

function ProjectCard({
  project,
  canEdit,
  onDelete,
  ownerStatus,
  zoomPoolConfigured,
}: {
  project: ProjectWithAdmins;
  canEdit: boolean;
  onDelete?: () => void;
  ownerStatus: OwnerStatus;
  zoomPoolConfigured: boolean;
}) {
  const chips = platformStates(project, ownerStatus, zoomPoolConfigured);
  const titleId = `project-${project.id}-name`;
  const editHref = `/admin/projects/${project.slug}/edit`;
  const lockDate = project.availabilityLockDate.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  return (
    <article className="project-card relative flex items-start gap-4">
      <ProjectBadge initials={project.branding.logoInitial} color={project.branding.primaryColor} />

      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 id={titleId} className="truncate dt-text-primary" style={{ ...cardTitleStyle, color: undefined }}>
            {canEdit ? (
              // The ::after layer stretches this one link over the whole card,
              // so tap, keyboard and "open in new tab" all work natively.
              <Link href={editHref} className="after:absolute after:inset-0 after:content-['']">
                {project.name}
              </Link>
            ) : (
              project.name
            )}
          </h3>
          <StatusBadge status={project.status} />
        </div>
        <p className="mt-0.5 truncate dt-text-secondary" style={{ ...bodyTextStyle, color: undefined }}>
          {project.company}
        </p>

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: `${designTokens.spacing.section}px ${designTokens.spacing.section + 4}px`,
            marginTop: designTokens.spacing.cardGap,
          }}
        >
          <MetaRow icon={<User style={{ width: 14, height: 14 }} />}>
            {project.ownerName ?? "—"}
          </MetaRow>
          <MetaRow icon={<Users style={{ width: 14, height: 14 }} />}>
            {project.admins.length} admin{project.admins.length === 1 ? "" : "s"}
          </MetaRow>
          <MetaRow icon={<CalendarClock style={{ width: 14, height: 14 }} />}>
            {lockDate}
          </MetaRow>
        </div>

        {chips.length > 0 && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: designTokens.spacing.chipGap,
              marginTop: designTokens.spacing.section,
            }}
          >
            {chips.map((c) => (
              <PlatformChip key={c.platform} {...c} />
            ))}
          </div>
        )}
      </div>

      {onDelete && (
        // z-10 keeps the button above the link layer that covers the card. The
        // rounded shape is on the inner span so clicks on the button's corners
        // don't fall through and open the project.
        <button
          type="button"
          onClick={onDelete}
          title="Delete project"
          aria-label="Delete project"
          aria-describedby={titleId}
          className="group relative z-10 -mt-3 -mr-2 h-11 w-11 shrink-0"
        >
          <span className="flex h-full w-full items-center justify-center rounded-lg text-gray-500 group-hover:bg-red-50 group-hover:text-red-700 group-focus-visible:text-red-700 dark:text-gray-300 dark:group-hover:bg-red-900/40 dark:group-hover:text-red-300 dark:group-focus-visible:text-red-300">
            <Trash2 className="h-5 w-5" aria-hidden="true" />
          </span>
        </button>
      )}
    </article>
  );
}

export default function ProjectsClient({
  projects,
  editableProjectIds,
  canDelete,
  ownerStatusMap,
  zoomPoolConfigured,
}: {
  projects: ProjectWithAdmins[];
  editableProjectIds: string[];
  canDelete: boolean;
  ownerStatusMap: Map<string, OwnerStatus>;
  zoomPoolConfigured: boolean;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);
  const [deletedName, setDeletedName] = useState<string | null>(null);
  const messageRef = useRef<HTMLParagraphElement>(null);

  function handleDeleted() {
    if (!deleting) return;
    setDeletedName(deleting.name);
    setDeleting(null);
    router.refresh();
    // The deleted card is about to disappear, so move focus to the result.
    requestAnimationFrame(() => messageRef.current?.focus());
  }

  const filtered = useMemo(
    () => projects.filter((p) => p.name.toLowerCase().includes(search.toLowerCase())),
    [projects, search],
  );

  return (
    <div className="max-w-5xl mx-auto p-6" style={dtScreenVars()}>
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="flex items-center gap-2 dt-text-primary" style={{ ...pageTitleStyle, color: undefined }}>
            Projects
            {projects.length > 0 && (
              <span
                className="dt-pill"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  minWidth: 24,
                  height: 24,
                  padding: "0 8px",
                  borderRadius: 999,
                  fontSize: designTokens.type.caption.size,
                  fontWeight: designTokens.type.caption.weight,
                }}
              >
                {projects.length}
              </span>
            )}
          </h1>
          <p className="mt-1 dt-text-secondary" style={{ ...pageSubtitleStyle, color: undefined }}>
            Manage your scheduling projects.
          </p>
          {canDelete && (
            <Link
              href="/admin/projects/deleted"
              className="inline-flex min-h-[44px] items-center text-sm font-medium text-brand-600 underline underline-offset-2 hover:text-brand-700 dark:text-gray-200 dark:hover:text-white"
            >
              Deleted projects
            </Link>
          )}
        </div>
        <NewProjectButton />
      </div>

      <p
        ref={messageRef}
        tabIndex={-1}
        role="status"
        className={
          deletedName
            ? "mb-4 break-words rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
            : "sr-only"
        }
      >
        {deletedName && `“${deletedName}” was deleted. You can bring it back from Deleted projects.`}
      </p>

      {deleting && (
        <DeleteProjectDialog project={deleting} onClose={() => setDeleting(null)} onDeleted={handleDeleted} />
      )}

      {projects.length === 0 && (
        <div className="text-center py-16">
          <p className="mb-4 dt-text-secondary" style={{ ...bodyTextStyle, color: undefined }}>
            No projects yet.
          </p>
          <NewProjectButton />
        </div>
      )}

      {projects.length > 0 && (
        <div>
          {projects.length > 5 && (
            <div style={{ position: "relative", marginBottom: designTokens.spacing.section }}>
              <Search
                className="dt-text-muted"
                style={{
                  position: "absolute",
                  left: 10,
                  top: "50%",
                  transform: "translateY(-50%)",
                  width: 16,
                  height: 16,
                }}
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search projects by name..."
                className="dt-search dt-text-primary"
                style={{
                  width: "100%",
                  padding: "9px 12px 9px 34px",
                  fontSize: designTokens.type.body.size,
                  borderRadius: designTokens.radius.control,
                }}
              />
            </div>
          )}

          {filtered.length === 0 && search && (
            <div className="text-center py-8">
              <p className="dt-text-muted" style={{ ...metaTextStyle, color: undefined }}>
                No projects match &quot;{search}&quot;.
              </p>
            </div>
          )}

          {filtered.length > 0 && (
            <div className="grid-cols-1" style={{ display: "grid", gap: designTokens.spacing.cardGap }}>
              {filtered.map((p) => (
                <ProjectCard
                  key={p.slug}
                  project={p}
                  canEdit={editableProjectIds.includes(p.id)}
                  onDelete={canDelete ? () => setDeleting({ id: p.id, name: p.name }) : undefined}
                  ownerStatus={p.ownerId ? ownerStatusMap.get(p.ownerId) ?? null : null}
                  zoomPoolConfigured={zoomPoolConfigured}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
