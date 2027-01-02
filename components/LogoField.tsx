"use client";

import { useRef, useState } from "react";
import { Loader2, Trash2, Upload } from "lucide-react";
import CompanyLogo from "@/components/CompanyLogo";
import { LOGO_MAX_BYTES, LOGO_TOO_BIG, LOGO_WRONG_TYPE, type LogoInfo } from "@/lib/logo";

const BUTTON = "inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800";

/** Choosing a company logo. `logo` is the saved one, or one chosen but not saved yet. */
export default function LogoField({ logo, changed, company, onChange }: {
  logo: LogoInfo | null; changed: boolean; company: string; onChange: (logo: LogoInfo | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function choose(file: File | undefined) {
    if (!file) return;
    setError("");
    if (file.type !== "image/png" && file.type !== "image/jpeg") return setError(LOGO_WRONG_TYPE);
    if (file.size > LOGO_MAX_BYTES) return setError(LOGO_TOO_BIG);
    setBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch("/api/project-logo", { method: "POST", body });
      const result = await res.json();
      if (res.ok) onChange(result);
      else setError(result.error);
    } catch {
      setError("That didn't upload. Please check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="group" aria-labelledby="logo-label">
      <p id="logo-label" className="text-xs font-medium text-gray-500 dark:text-gray-400">Company logo <span className="font-normal">(optional)</span></p>
      {logo && (
        <div className="mt-2 flex flex-wrap gap-2" data-testid="logo-preview">
          {(["light", "dark"] as const).map((mode) => (
            <div key={mode} className={`rounded-lg border p-3 ${mode === "light" ? "border-gray-200 bg-white" : "border-gray-700 bg-gray-900"}`}>
              <div className="flex h-12 min-w-[120px] items-center"><CompanyLogo logo={logo} company={company || "Company logo"} /></div>
              <p className={`mt-2 text-xs ${mode === "light" ? "text-gray-500" : "text-gray-400"}`}>{mode === "light" ? "Light mode" : "Dark mode"}</p>
            </div>
          ))}
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input ref={input} type="file" accept="image/png,image/jpeg" tabIndex={-1} aria-hidden="true" className="sr-only" data-testid="logo-file"
          onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }} />
        <button ref={button} type="button" disabled={busy} aria-describedby="logo-hint" onClick={() => input.current?.click()} className={BUTTON}>
          {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Upload aria-hidden="true" className="h-4 w-4" />}
          {busy ? "Checking…" : logo ? "Replace logo" : "Upload logo"}
        </button>
        {logo && (
          <button type="button" disabled={busy} className={BUTTON} onClick={() => { setError(""); onChange(null); button.current?.focus(); }}>
            <Trash2 aria-hidden="true" className="h-4 w-4" /> Remove logo
          </button>
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-300">{error}</p>}
      <p role="status" className={changed && !error ? "mt-2 text-xs font-medium text-amber-700 dark:text-amber-300" : "sr-only"}>
        {changed && !error ? (logo ? "Looks good? Save the project to start using it." : "Save the project to remove the logo.") : ""}
      </p>
      <p id="logo-hint" className="mt-2 text-xs text-gray-500 dark:text-gray-400">
        PNG or JPG, up to 2 MB. We resize it for you. It shows on booking pages and in emails.
      </p>
    </div>
  );
}
